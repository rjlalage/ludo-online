// The game referee. Runs on the Cloudflare server for online games,
// and inside the phone for offline (pass & play / vs computer) games.
// It is the ONLY place dice are rolled.
import { fairDie, newGame, legalMoves, applyRoll, applyMove, botChoose } from './engine.js';

export const STEP_MS = 190; // token hop time per square (client animation + server waits for it)
export const TURN_MS = 60000; // 1 minute per turn, then dice rolls and the move is made automatically

// io = { emit(room), direct(pid, msg), setTimer(atMs or 0), now() }
export class HostCore {
  constructor(mode, io, data) {
    this.mode = mode; // 'online' | 'local'
    this.io = io;
    const d = data || {};
    this.room = d.room || { code: '', mode, phase: 'lobby', players: [], game: null, seq: 0, hostPid: '', chat: [], chatNo: 0 };
    this.animUntil = d.animUntil || 0;
    this.autoRollNo = d.autoRollNo || 0;
    this.deadline = d.deadline || 0;
    this.turnTotal = d.turnTotal || 0;
    this.timerAt = d.timerAt || 0;
    this.timerKind = d.timerKind || '';
    this.timerKey = d.timerKey || '';
    this.lastChat = {};
    this.turnMs = d.turnMs || TURN_MS;
  }
  toJSON() {
    const { room, animUntil, autoRollNo, deadline, turnTotal, timerAt, timerKind, timerKey, turnMs } = this;
    return { room, animUntil, autoRollNo, deadline, turnTotal, timerAt, timerKind, timerKey, turnMs };
  }
  now() { return this.io.now ? this.io.now() : Date.now(); }
  seatOf(pid) { return this.room.game ? this.room.game.seats.findIndex(s => s.pid === pid) : -1; }
  setOnline(pid, on) {
    const p = this.room.players.find(p => p.pid === pid);
    if (p) p.online = on;
    const si = this.seatOf(pid);
    if (si >= 0) this.room.game.seats[si].online = on;
  }
  anyHumanOnline() { return this.room.players.some(p => !p.bot && p.online); }

  handle(a) {
    const r = this.room, g = r.game;
    switch (a.type) {
      case 'create': { // first player opens the room
        if (r.players.length) return;
        r.code = a.code; r.hostPid = a.pid;
        r.players.push({ pid: a.pid, name: clean(a.name) || 'Player', bot: false, online: true });
        return this.publish(false);
      }
      case 'join': {
        let p = r.players.find(p => p.pid === a.pid);
        if (p) { p.online = true; if (r.phase === 'lobby' && a.name) p.name = clean(a.name); this.setOnline(a.pid, true); }
        else {
          if (r.phase !== 'lobby') return this.io.direct(a.pid, { type: 'reject', reason: 'Game already started in this room' });
          if (r.players.length >= 4) return this.io.direct(a.pid, { type: 'reject', reason: 'Room is full (4 players)' });
          r.players.push({ pid: a.pid, name: clean(a.name) || 'Player', bot: false, online: true });
          if (!r.hostPid || !r.players.some(x => x.pid === r.hostPid)) r.hostPid = a.pid;
        }
        // game was paused because everyone was away → restart the clock
        return this.publish(r.phase === 'playing' && !this.timerAt);
      }
      case 'offline': { // connection dropped (phone locked, network lost) — keep their seat
        this.setOnline(a.pid, false);
        return this.publish(r.phase === 'playing' && !this.anyHumanOnline());
      }
      case 'leave': { // pressed Leave
        const i = r.players.findIndex(p => p.pid === a.pid);
        if (i < 0) return;
        if (r.phase === 'lobby') {
          r.players.splice(i, 1);
          if (r.hostPid === a.pid) { const h = r.players.find(p => !p.bot); r.hostPid = h ? h.pid : ''; }
        } else this.setOnline(a.pid, false);
        return this.publish(false);
      }
      case 'addBot': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby' || r.players.length >= 4) return;
        const n = r.players.filter(p => p.bot).length + 1;
        r.players.push({ pid: 'bot' + this.now() + n, name: 'Computer ' + n, bot: true, online: true });
        return this.publish(false);
      }
      case 'kick': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby') return;
        const i = r.players.findIndex(p => p.pid === a.target);
        if (i >= 0 && a.target !== r.hostPid) { const [p] = r.players.splice(i, 1); this.io.direct(p.pid, { type: 'reject', reason: 'Removed by host' }); }
        return this.publish(false);
      }
      case 'start': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby' || r.players.length < 2) return;
        r.game = newGame(r.players.map(p => ({ pid: p.pid, name: p.name, bot: p.bot, online: p.online })));
        r.phase = 'playing';
        this.animUntil = 0; this.autoRollNo = 0;
        return this.publish(true);
      }
      case 'again': {
        if (a.pid !== r.hostPid || r.phase !== 'over') return;
        r.phase = 'lobby'; r.game = null;
        r.players = r.players.filter(p => p.bot || p.online);
        return this.publish(true);
      }
      case 'chat': {
        const p = r.players.find(p => p.pid === a.pid) || (this.mode === 'local' ? r.players[0] : null);
        if (!p) return;
        const text = String(a.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!text) return;
        const now = this.now();
        if (now - (this.lastChat[a.pid] || 0) < 700) return; // anti-spam
        this.lastChat[a.pid] = now;
        r.chat = r.chat || []; r.chatNo = (r.chatNo || 0) + 1;
        r.chat.push({ n: r.chatNo, pid: a.pid, name: p.name, text, t: now });
        if (r.chat.length > 50) r.chat.shift();
        return this.publish(false);
      }
      case 'roll': {
        if (!g || r.phase !== 'playing' || g.rolled) return;
        if (!this.canAct(a.pid)) return;
        if (a.auto) g.log.push(`⏰ ${g.seats[g.turn].name}'s time ran out — auto dice`);
        applyRoll(g, fairDie());
        if (a.auto) this.autoRollNo = g.rollNo;
        this.animUntil = this.now() + 650;
        return this.publish(true);
      }
      case 'move': {
        if (!g || r.phase !== 'playing' || !g.rolled) return;
        if (!this.canAct(a.pid)) return;
        if (!legalMoves(g).includes(a.token)) return;
        applyMove(g, a.token);
        const lm = g.lastMove;
        const steps = lm.from < 0 ? 1 : lm.to - lm.from;
        this.animUntil = this.now() + steps * STEP_MS + (lm.captured.length ? 450 : 150);
        if (g.phase === 'over') r.phase = 'over';
        return this.publish(true);
      }
    }
  }
  canAct(pid) {
    const s = this.room.game.seats[this.room.game.turn];
    if (pid === '__host__') return true;
    if (this.mode === 'local') return !s.bot;
    return s.pid === pid;
  }
  turnKey() { const g = this.room.game; return g ? `${g.turn}:${g.rollNo || 0}:${g.rolled}:${g.moveNo}` : ''; }

  publish(reschedule) {
    const r = this.room;
    r.seq++;
    if (r.game && r.game.log.length > 30) r.game.log = r.game.log.slice(-30);
    if (reschedule) this.schedule();
    r.turnMsLeft = this.deadline ? Math.max(0, this.deadline - this.now()) : 0;
    r.turnMsTotal = this.deadline ? this.turnTotal : 0;
    this.io.emit(r);
  }

  // Decide the next automatic action (bots, forced moves, 1-minute timeout)
  schedule() {
    this.deadline = 0; this.turnTotal = 0; this.timerAt = 0; this.timerKind = '';
    const r = this.room, g = r.game;
    const set = (kind, at) => { this.timerKind = kind; this.timerAt = at; this.timerKey = this.turnKey(); };
    if (g && r.phase === 'playing' && (this.mode === 'local' || this.anyHumanOnline())) {
      const seat = g.seats[g.turn];
      const base = Math.max(this.now(), this.animUntil);
      const moves = g.rolled ? legalMoves(g) : [];
      const spots = new Set(moves.map(ti => seat.tokens[ti]));
      if (seat.bot) set('bot', base + (g.rolled ? 450 : 700));
      else if (g.rolled && spots.size === 1) set('forced', base + 450); // only one real choice
      else if (g.rolled && this.autoRollNo === g.rollNo) set('bot', base + 900); // timed out → finish move too
      else if (this.mode === 'online') {
        this.turnTotal = this.turnMs;
        this.deadline = base + this.turnMs;
        set('timeout', this.deadline);
      }
    }
    this.io.setTimer(this.timerAt);
  }

  // Called when the timer fires. Safe to call early/late: checks it is still the same turn.
  runTimer() {
    const r = this.room, g = r.game;
    if (!this.timerAt || !g || r.phase !== 'playing') return;
    if (this.now() < this.timerAt - 30) { this.io.setTimer(this.timerAt); return; }
    if (this.turnKey() !== this.timerKey) { this.schedule(); return; }
    const kind = this.timerKind;
    this.timerAt = 0; this.timerKind = '';
    const seat = g.seats[g.turn];
    if (kind === 'forced') {
      const m = legalMoves(g); return this.handle({ type: 'move', pid: '__host__', token: m[0] });
    }
    if (!g.rolled) return this.handle({ type: 'roll', pid: '__host__', auto: kind === 'timeout' });
    if (kind === 'timeout') g.log.push(`⏰ ${seat.name}'s time ran out — auto move`);
    return this.handle({ type: 'move', pid: '__host__', token: botChoose(g) });
  }
}

function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 14); }
