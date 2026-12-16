// Ludo Fair online game server (Cloudflare Worker + Durable Objects).
// Each room is one Durable Object: it holds the game, rolls the dice and runs the
// 1-minute timers, so the game keeps running no matter which phone closes.
import { DurableObject } from 'cloudflare:workers';
import { HostCore } from '../www/hostcore.js';

const CODE_RE = /^[A-Z0-9]{5}$/;
const IDLE_DELETE_MS = 6 * 3600e3; // forget empty rooms after 6 hours

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = { 'Access-Control-Allow-Origin': '*' };
    const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{5})$/);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426, headers: cors });
      const code = m[1].toUpperCase();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(req);
    }
    if (url.pathname === '/health') return new Response('ok', { headers: cors });
    return new Response('Ludo Fair game server is running. Play at https://rjlalage.github.io/ludo-online/', { headers: cors });
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.core = null;
    this.ctx.blockConcurrencyWhile(async () => {
      const data = await this.ctx.storage.get('core');
      this.makeCore(data);
    });
  }
  makeCore(data) {
    this.core = new HostCore('online', {
      now: () => Date.now(),
      emit: room => this.broadcast({ t: 'state', room }),
      direct: (pid, msg) => this.sendTo(pid, { t: 'direct', ...msg }),
      setTimer: at => { this.wantAlarm = at || 0; },
    }, data);
    if (data && data.turnMs) this.core.turnMs = data.turnMs;
  }
  async save() {
    await this.ctx.storage.put('core', this.core.toJSON());
    await this.ctx.storage.put('touched', Date.now());
    const at = this.wantAlarm || (Date.now() + IDLE_DELETE_MS);
    await this.ctx.storage.setAlarm(at);
  }
  sockets() { return this.ctx.getWebSockets(); }
  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.sockets()) { try { ws.send(s); } catch { } }
  }
  sendTo(pid, msg) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets(pid)) { try { ws.send(s); } catch { } }
  }

  async fetch(req) {
    const url = new URL(req.url);
    const pid = (url.searchParams.get('pid') || '').slice(0, 40);
    const name = url.searchParams.get('name') || '';
    const create = url.searchParams.get('create') === '1';
    const code = url.pathname.split('/').pop().toUpperCase();
    if (!pid || !CODE_RE.test(code)) return new Response('bad request', { status: 400 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [pid]);
    server.serializeAttachment({ pid });

    const r = this.core.room;
    const exists = r.players.length > 0;
    const isMember = r.players.some(p => p.pid === pid);
    this.wantAlarm = this.core.timerAt;
    if (create && exists && !isMember) {
      server.send(JSON.stringify({ t: 'direct', type: 'exists' }));
      server.close(1000, 'exists');
    } else if (!create && !exists) {
      server.send(JSON.stringify({ t: 'direct', type: 'reject', reason: 'Room not found — check the code' }));
      server.close(1000, 'not found');
    } else {
      if (url.searchParams.get('turnms')) this.core.turnMs = Math.max(2000, +url.searchParams.get('turnms')); // testing only
      if (!exists) this.core.handle({ type: 'create', pid, name, code });
      else this.core.handle({ type: 'join', pid, name });
      // make sure the newcomer gets the state even if nothing changed
      server.send(JSON.stringify({ t: 'state', room: this.core.room }));
      await this.save();
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let a; try { a = JSON.parse(raw); } catch { return; }
    const { pid } = ws.deserializeAttachment() || {};
    if (!pid || !a || typeof a.type !== 'string') return;
    if (['create', 'offline'].includes(a.type)) return; // server-only actions
    this.wantAlarm = this.core.timerAt;
    this.core.handle({ ...a, pid, auto: false });
    await this.save();
  }

  async webSocketClose(ws) { await this.dropped(ws); }
  async webSocketError(ws) { await this.dropped(ws); }
  async dropped(ws) {
    const { pid } = ws.deserializeAttachment() || {};
    if (!pid) return;
    // still connected on another socket (e.g. reconnect raced)? then they're online
    const others = this.ctx.getWebSockets(pid).filter(w => w !== ws && w.readyState === 1);
    if (others.length) return;
    this.wantAlarm = this.core.timerAt;
    this.core.handle({ type: 'offline', pid });
    await this.save();
  }

  async alarm() {
    const touched = (await this.ctx.storage.get('touched')) || 0;
    if (!this.sockets().length && Date.now() - touched > IDLE_DELETE_MS - 60000) {
      await this.ctx.storage.deleteAll(); // empty for hours → delete room
      this.makeCore(null);
      return;
    }
    this.wantAlarm = this.core.timerAt;
    this.core.runTimer();
    this.wantAlarm = this.core.timerAt;
    await this.save();
  }
}
