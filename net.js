// Connection to the Ludo Fair online game server (Cloudflare).
// The server is the referee: it rolls every die and checks every move,
// and keeps the game running even if any phone (including the creator's) closes.
const Q = new URLSearchParams(location.search);
export const SERVER = Q.get('server') || 'wss://ludo-fair.rjlalage.workers.dev';
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function makeCode() {
  const b = new Uint8Array(5); crypto.getRandomValues(b);
  return [...b].map(x => ALPH[x % ALPH.length]).join('');
}

// Keeps one live connection to a room, reconnecting automatically.
export function connectRoom({ code, pid, name, create, onState, onDirect, onStatus }) {
  let ws = null, closed = false, tries = 0, pingT = null, everOpen = false, isCreate = create;
  const queue = [];
  function open() {
    const u = new URL(SERVER.replace(/\/$/, '') + '/room/' + code);
    u.searchParams.set('pid', pid); u.searchParams.set('name', name);
    if (isCreate) u.searchParams.set('create', '1');
    if (Q.get('turnms')) u.searchParams.set('turnms', Q.get('turnms'));
    ws = new WebSocket(u.toString());
    ws.onopen = () => {
      tries = 0; everOpen = true; isCreate = false; // reconnects are plain joins
      onStatus && onStatus('online');
      while (queue.length) ws.send(queue.shift());
      clearInterval(pingT); pingT = setInterval(() => ws && ws.readyState === 1 && ws.send('ping'), 25000);
    };
    ws.onmessage = e => {
      if (e.data === 'pong') return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'state') onState(m.room);
      else if (m.t === 'direct') { if (m.type === 'reject' || m.type === 'exists') closed = true; onDirect(m); }
    };
    ws.onclose = () => {
      clearInterval(pingT);
      if (closed) return;
      onStatus && onStatus(everOpen ? 'offline' : 'connecting');
      const delay = Math.min(5000, 600 * 2 ** tries++);
      setTimeout(() => !closed && open(), delay);
    };
    ws.onerror = () => { try { ws.close(); } catch { } };
  }
  open();
  // when the phone wakes up / app comes back, reconnect immediately
  const vis = () => { if (document.visibilityState === 'visible' && ws && ws.readyState > 1 && !closed) { tries = 0; open(); } };
  document.addEventListener('visibilitychange', vis);
  return {
    send(msg) { const s = JSON.stringify(msg); if (ws && ws.readyState === 1) ws.send(s); else queue.push(s); },
    close() { closed = true; document.removeEventListener('visibilitychange', vis); clearInterval(pingT); try { ws.close(); } catch { } },
  };
}
