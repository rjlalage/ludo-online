import { COLORS, COLOR_HEX, TRACK, HOME_COL, SAFE, START, HOME, tokenCell, fairDie, newGame, legalMoves, applyRoll, applyMove, botChoose } from './engine.js';
import { connectHost, connectClient } from './net.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const WEB_URL = 'https://rjlalage.github.io/ludo-online/';
const STEP_MS = 140;
const TURN_MS = +(new URLSearchParams(location.search).get('turnms')) || 60000; // 1 minute per turn, then the dice rolls automatically

// ---------- identity ----------
let myPid = localStorage.getItem('ludo_pid');
if (!myPid) { myPid = 'p' + Math.random().toString(36).slice(2, 10); localStorage.setItem('ludo_pid', myPid); }
$('#nameInput').value = localStorage.getItem('ludo_name') || '';
const myName = () => {
  const n = $('#nameInput').value.trim().slice(0, 14) || 'Player';
  localStorage.setItem('ludo_name', n);
  return n;
};

// ---------- small helpers ----------
function show(id) { $$('.screen').forEach(s => s.classList.toggle('active', s.id === id)); if (id === 'game') resize(); }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2500); }
function modal(html) { $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden'); }
$('#modalClose').onclick = () => $('#modal').classList.add('hidden');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- sound ----------
let actx;
function beep(f = 440, d = 0.06, type = 'sine', v = 0.15) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.value = f; g.gain.value = v;
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + d);
    o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + d);
  } catch { /* no audio */ }
}

// =====================================================================
// HOST: the referee. Runs on the room creator's phone (or locally offline).
// =====================================================================
class Host {
  constructor(mode, emit) {
    this.mode = mode; // 'online' | 'local'
    this.emit = emit;
    this.room = { code: '', mode, phase: 'lobby', players: [], game: null, seq: 0, hostPid: myPid };
    this.timer = null; this.deadline = 0; this.animUntil = 0;
    this.lastSeen = {}; this.lastChat = {};
    if (mode === 'online') this.presence = setInterval(() => this.checkPresence(), 5000);
  }
  checkPresence() {
    let changed = false;
    for (const p of this.room.players) {
      if (p.bot || p.pid === myPid) continue;
      const on = Date.now() - (this.lastSeen[p.pid] || 0) < 25000;
      if (p.online !== on) {
        p.online = on; changed = true;
        const si = this.seatOf(p.pid); if (si >= 0) this.room.game.seats[si].online = on;
      }
    }
    if (changed) this.publish(false);
  }
  seatOf(pid) { return this.room.game ? this.room.game.seats.findIndex(s => s.pid === pid) : -1; }
  handle(a) {
    const r = this.room, g = r.game;
    if (a.pid) this.lastSeen[a.pid] = Date.now();
    switch (a.type) {
      case 'ping': {
        const p = r.players.find(p => p.pid === a.pid);
        if (p && !p.online) { p.online = true; this.publish(false); }
        return;
      }
      case 'join': {
        let p = r.players.find(p => p.pid === a.pid);
        if (p) { p.online = true; if (r.phase === 'lobby' && a.name) p.name = a.name; }
        else {
          if (r.phase !== 'lobby') return this.direct(a.pid, { type: 'reject', reason: 'Game already started' });
          if (r.players.length >= 4) return this.direct(a.pid, { type: 'reject', reason: 'Room is full (4 players)' });
          r.players.push({ pid: a.pid, name: (a.name || 'Player').slice(0, 14), bot: false, online: true });
        }
        if (g) { const si = this.seatOf(a.pid); if (si >= 0) g.seats[si].online = true; }
        return this.publish(false);
      }
      case 'leave': {
        const i = r.players.findIndex(p => p.pid === a.pid);
        if (i < 0) return;
        if (r.phase === 'lobby') r.players.splice(i, 1); else r.players[i].online = false;
        if (g) { const si = this.seatOf(a.pid); if (si >= 0) g.seats[si].online = false; }
        return this.publish(false);
      }
      case 'addBot': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby' || r.players.length >= 4) return;
        const n = r.players.filter(p => p.bot).length + 1;
        r.players.push({ pid: 'bot' + Date.now() + n, name: 'Computer ' + n, bot: true, online: true });
        return this.publish(false);
      }
      case 'kick': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby') return;
        const i = r.players.findIndex(p => p.pid === a.target);
        if (i > 0) { const [p] = r.players.splice(i, 1); this.direct(p.pid, { type: 'reject', reason: 'Removed by host' }); }
        return this.publish(false);
      }
      case 'start': {
        if (a.pid !== r.hostPid || r.phase !== 'lobby' || r.players.length < 2) return;
        r.game = newGame(r.players.map(p => ({ pid: p.pid, name: p.name, bot: p.bot, online: p.online })));
        r.phase = 'playing';
        return this.publish(true);
      }
      case 'again': {
        if (a.pid !== r.hostPid) return;
        r.phase = 'lobby'; r.game = null;
        r.players = r.players.filter(p => p.bot || p.online || p.pid === myPid);
        return this.publish(false);
      }
      case 'chat': {
        const p = r.players.find(p => p.pid === a.pid) || (this.mode === 'local' ? r.players[0] : null);
        if (!p) return;
        const text = String(a.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!text) return;
        const now = Date.now();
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
        if (Date.now() < this.animUntil - 50) { // previous move still animating: roll right after it
          clearTimeout(this.pendingRoll);
          this.pendingRoll = setTimeout(() => this.handle(a), this.animUntil - Date.now() + 20);
          return;
        }
        if (a.auto) g.log.push(`⏰ ${g.seats[g.turn].name}'s time ran out — auto dice`);
        applyRoll(g, fairDie());
        if (a.auto) this.autoRollNo = g.rollNo;
        this.animUntil = Date.now() + 650;
        return this.publish(true);
      }
      case 'move': {
        if (!g || r.phase !== 'playing' || !g.rolled) return;
        if (!this.canAct(a.pid)) return;
        if (!legalMoves(g).includes(a.token)) return;
        applyMove(g, a.token);
        const lm = g.lastMove;
        const steps = lm.from < 0 ? 1 : lm.to - lm.from;
        this.animUntil = Date.now() + steps * STEP_MS + (lm.captured.length ? 450 : 150);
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
  direct(pid, msg) { if (this.net) this.net.direct(pid, msg); }
  publish(newTurnState) {
    const r = this.room;
    r.seq++;
    if (newTurnState) this.schedule();
    r.turnMsLeft = this.deadline ? Math.max(0, this.deadline - Date.now()) : 0;
    r.turnMsTotal = this.turnTotal || 0;
    if (this.mode === 'online') {
      try { localStorage.setItem('ludo_host', JSON.stringify({ t: Date.now(), room: r })); } catch { /* full */ }
    }
    this.emit(JSON.parse(JSON.stringify(r)));
  }
  schedule() {
    clearTimeout(this.timer); this.deadline = 0; this.turnTotal = 0;
    const r = this.room, g = r.game;
    if (!g || r.phase !== 'playing') return;
    const seat = g.seats[g.turn];
    const wait = Math.max(0, this.animUntil - Date.now());
    const act = () => {
      if (!g.rolled) this.handle({ type: 'roll', pid: '__host__' });
      else this.handle({ type: 'move', pid: '__host__', token: botChoose(g) });
    };
    if (seat.bot) { this.timer = setTimeout(act, wait + (g.rolled ? 450 : 700)); return; }
    const moves = g.rolled ? legalMoves(g) : [];
    const uniqueSpots = new Set(moves.map(ti => seat.tokens[ti]));
    if (g.rolled && uniqueSpots.size === 1) { // only one real choice → move it automatically
      this.timer = setTimeout(() => this.handle({ type: 'move', pid: '__host__', token: moves[0] }), wait + 450);
      return;
    }
    if (g.rolled && this.autoRollNo === g.rollNo) { // timed out on the dice → finish the move too
      this.timer = setTimeout(() => this.handle({ type: 'move', pid: '__host__', token: botChoose(g) }), wait + 900);
      return;
    }
    if (this.mode === 'online') {
      const offline = seat.online === false; // player has left/closed app → don't make everyone wait
      this.turnTotal = offline ? 8000 : TURN_MS;
      this.deadline = Date.now() + wait + this.turnTotal;
      this.timer = setTimeout(() => {
        if (!g.rolled) this.handle({ type: 'roll', pid: '__host__', auto: true });
        else { g.log.push(`⏰ ${seat.name}'s time ran out — auto move`); this.handle({ type: 'move', pid: '__host__', token: botChoose(g) }); }
      }, wait + this.turnTotal);
    }
  }
}

// =====================================================================
// SESSION (what this device is doing)
// =====================================================================
let S = null; // { role:'host'|'client'|'local', host?, net?, room }
let room = null;
let lastHb = 0, hbGone = false;

async function startHost(resume) {
  show('lobby'); $('#roomCode').textContent = '·····'; $('#lobbyStatus').textContent = 'Connecting to game server…';
  const host = new Host('online', st => onState(st));
  S = { role: 'host', host };
  if (resume) { host.room = resume; host.lastSeen = {}; }
  else host.room.players.push({ pid: myPid, name: myName(), bot: false, online: true });
  try {
    host.net = await connectHost(resume ? resume.code : null, a => host.handle(a), st => setNetStatus(st));
  } catch (e) {
    $('#lobbyStatus').textContent = 'Could not reach any game server. Check internet and try again.';
    return;
  }
  host.room.code = host.net.code;
  host.emit = st => { onState(st); host.net.publishState(st); };
  $('#lobbyStatus').textContent = '';
  if (resume) host.schedule();
  host.publish(false);
}

async function startClient(code) {
  code = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 5) return toast('Enter the 5-letter room code');
  show('lobby'); $('#roomCode').textContent = code; $('#lobbyStatus').textContent = 'Connecting…';
  $('#hostControls').classList.add('hidden'); $('#waitMsg').classList.add('hidden'); $('#playerList').innerHTML = '';
  S = { role: 'client', code };
  localStorage.setItem('ludo_last', JSON.stringify({ code, t: Date.now() }));
  try {
    S.net = await connectClient(code, myPid, st => onState(st), m => {
      if (m.type === 'reject') { toast(m.reason); leave(); }
    }, hb => { if (hb === 'gone') hbGone = true; else { hbGone = false; lastHb = Date.now(); } }, st => setNetStatus(st));
  } catch {
    $('#lobbyStatus').textContent = 'Could not connect. Check internet and the code.';
    return;
  }
  lastHb = Date.now();
  S.net.send({ type: 'join', name: myName() });
  S.ping = setInterval(() => S && S.net && S.net.send({ type: 'ping' }), 10000);
  setTimeout(() => { if (S && S.code === code && !room) $('#lobbyStatus').textContent = 'Room not found yet — check the code, or ask the host to keep the app open.'; }, 7000);
}

function startLocal(humans, bots) {
  const host = new Host('local', st => onState(st));
  S = { role: 'local', host };
  const ps = [];
  for (let i = 0; i < humans; i++) ps.push({ pid: 'local' + i, name: humans === 1 ? myName() : 'Player ' + (i + 1), bot: false, online: true });
  for (let i = 0; i < bots; i++) ps.push({ pid: 'bot' + i, name: 'Computer ' + (i + 1), bot: true, online: true });
  host.room.players = ps; host.room.hostPid = 'local0'; host.room.code = 'LOCAL';
  host.handle({ type: 'start', pid: 'local0' });
}

function send(a) {
  if (!S) return;
  if (S.role === 'client') S.net.send(a);
  else S.host.handle({ ...a, pid: S.role === 'local' ? 'local0' : myPid });
}

function leave() {
  if (S) {
    if (S.role === 'client') { try { S.net.send({ type: 'leave' }); S.net.close(); } catch { } clearInterval(S.ping); localStorage.removeItem('ludo_last'); }
    if (S.role === 'host') { clearTimeout(S.host.timer); clearInterval(S.host.presence); try { S.host.net && S.host.net.close(); } catch { } localStorage.removeItem('ludo_host'); }
    if (S.role === 'local') clearTimeout(S.host.timer);
  }
  S = null; room = null; anim = null; shownMove = 0; shownRoll = 0;
  seenChat = 0; unread = 0; updateBadges(); $('#chat').classList.add('hidden'); $('#chatList').innerHTML = '';
  $('#banner').classList.add('hidden');
  refreshResume();
  show('home');
}

let netOffline = false;
function setNetStatus(st) { netOffline = st === 'offline'; updateBanner(); }
function updateBanner() {
  const b = $('#banner');
  let msg = '';
  if (netOffline) msg = 'Connection lost — reconnecting…';
  else if (S && S.role === 'client' && room && room.phase !== 'lobby' && (hbGone || Date.now() - lastHb > 13000)) msg = 'Host is offline — waiting for host to come back…';
  b.textContent = msg; b.classList.toggle('hidden', !msg);
}
setInterval(updateBanner, 2000);

// =====================================================================
// STATE → UI
// =====================================================================
let shownMove = 0, shownRoll = 0, anim = null, deadlineLocal = 0, totalLocal = 0, lastTurnKey = '';

function onState(st) {
  if (st === null) { if (S && S.role === 'client' && room) { toast('The host closed the room'); leave(); } return; }
  if (!st || (room && st.code === room.code && st.seq < room.seq)) return;
  const first = !room || room.code !== st.code;
  room = st;
  renderChat(first);
  if (st.phase === 'lobby') { renderLobby(); show('lobby'); return; }
  const g = st.game;
  if (first || !$('#game').classList.contains('active')) {
    shownMove = g.lastMove ? g.lastMove.n : 0; shownRoll = g.rollNo || 0; anim = null;
    show('game');
  }
  if (g.lastMove && g.lastMove.n > shownMove) {
    shownMove = g.lastMove.n;
    anim = { lm: g.lastMove, t0: performance.now() };
  }
  let rolledNow = false;
  if ((g.rollNo || 0) > shownRoll) { shownRoll = g.rollNo; rolledNow = true; }
  deadlineLocal = st.turnMsLeft ? Date.now() + st.turnMsLeft : 0; totalLocal = st.turnMsTotal || 0;
  renderPanels(rolledNow);
  renderLog();
  const key = g.turn + ':' + (g.rollNo || 0) + ':' + g.rolled;
  if (key !== lastTurnKey) {
    lastTurnKey = key;
    if (isMyTurn() && !g.rolled && navigator.vibrate) navigator.vibrate(60);
  }
  if (st.phase === 'over') setTimeout(showResults, 1200);
}

function isMyTurn() {
  if (!room || !room.game || room.phase !== 'playing') return false;
  const s = room.game.seats[room.game.turn];
  if (S && S.role === 'local') return !s.bot;
  return s.pid === myPid;
}

function renderLobby() {
  $('#roomCode').textContent = room.code;
  $('#pCount').textContent = room.players.length;
  const amHost = S && S.role === 'host';
  const order = room.players.length === 2 ? [0, 2] : [0, 1, 2, 3];
  $('#playerList').innerHTML = room.players.map((p, i) => `
    <li><span class="chip" style="background:${COLOR_HEX[COLORS[order[i]] ?? 'green']}"></span>
    <span class="nm">${esc(p.name)}${p.pid === myPid ? ' (you)' : ''}${i === 0 ? ' 👑' : ''}${p.bot ? ' 🤖' : ''}</span>
    ${p.bot ? '' : `<span class="dot ${p.online ? '' : 'off'}"></span>`}
    ${amHost && i > 0 ? `<button class="x" data-kick="${p.pid}">✕</button>` : ''}</li>`).join('');
  $$('[data-kick]').forEach(b => b.onclick = () => send({ type: 'kick', target: b.dataset.kick }));
  $('#hostControls').classList.toggle('hidden', !amHost);
  $('#waitMsg').classList.toggle('hidden', amHost);
  $('#btnStart').disabled = room.players.length < 2;
  $('#btnAddBot').disabled = room.players.length >= 4;
  $('#lobbyStatus').textContent = amHost ? 'Keep this app open — your phone is the game referee.' : '';
}

const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function dieHTML(v) { return Array.from({ length: 9 }, (_, i) => `<i class="${v && PIPS[v].includes(i) ? 'on' : ''}"></i>`).join(''); }

function renderPanels(rolledNow) {
  const g = room.game;
  $$('.panel').forEach(el => {
    const ci = +el.dataset.color;
    const si = g.seats.findIndex(s => s.color === ci);
    if (si < 0) { el.className = 'panel empty'; el.innerHTML = ''; return; }
    const s = g.seats[si];
    const turn = room.phase === 'playing' && g.turn === si;
    el.className = 'panel' + (turn ? ' turn' : '');
    el.style.setProperty('--pc', COLOR_HEX[COLORS[ci]]);
    const home = s.tokens.filter(p => p === HOME).length;
    const rank = g.ranking.indexOf(si);
    const status = rank >= 0 ? `🏆 #${rank + 1}` : `${home}/4 home`;
    const online = s.bot ? '🤖' : room.mode === 'online' ? `<span class="dot ${s.online === false ? 'off' : ''}"></span>` : '';
    const dieVal = g.rollSeat === si ? g.dice : (turn ? g.dice : null);
    const mine = turn && isMyTurn() && !g.rolled;
    el.innerHTML = `<div class="die ${mine ? 'mine' : ''}" style="${turn ? '' : ''}">${dieHTML(g.rollSeat === si ? dieVal : null)}</div>
      <div class="info"><div class="pn" style="color:${COLOR_HEX[COLORS[ci]]}">${esc(s.name)}${s.pid === myPid && room.mode === 'online' ? ' (you)' : ''}</div>
      <div class="ps">${online} ${status} <b class="cd"></b></div></div><div class="timer"></div>`;
    const die = el.querySelector('.die');
    if (mine) die.onclick = () => {
      beep(300, .05); send({ type: 'roll' }); die.classList.remove('mine');
      const rn = g.rollNo; setTimeout(() => { if (room && room.game && room.game.rollNo === rn && isMyTurn() && !room.game.rolled) renderPanels(false); }, 2500);
    };
    if (rolledNow && g.rollSeat === si) {
      die.classList.add('rolling');
      let k = 0; const iv = setInterval(() => { die.innerHTML = dieHTML(1 + ((k++ * 7 + 3) % 6)); beep(500 + k * 40, .03, 'square', .04); }, 60);
      setTimeout(() => { clearInterval(iv); die.innerHTML = dieHTML(g.dice); die.classList.remove('rolling'); beep(g.dice === 6 ? 880 : 520, .12, 'triangle', .15); }, 480);
    }
  });
}

function renderLog() {
  const g = room.game;
  const cur = g.seats[g.turn];
  let msg = g.log.length ? g.log[g.log.length - 1] : '';
  if (room.phase === 'playing') {
    const who = isMyTurn() ? (S.role === 'local' ? `${cur.name}'s turn` : 'Your turn') : `${cur.name}'s turn`;
    msg = (isMyTurn() ? (g.rolled ? `${who} — tap a glowing token` : `${who} — tap the dice 🎲`) : (g.rolled ? `${cur.name} is moving…` : `${cur.name} is rolling…`)) + (msg ? ' · ' + msg : '');
  }
  $('#log').textContent = msg;
  $('#gameTitle').textContent = room.mode === 'online' ? 'Room ' + room.code : 'Ludo Fair';
}

// timer bars
setInterval(() => {
  const bar = document.querySelector('.panel.turn .timer');
  const cd = document.querySelector('.panel.turn .cd');
  if (!bar) return;
  if (!deadlineLocal || !totalLocal) { bar.style.width = '0'; if (cd) cd.textContent = ''; return; }
  const left = Math.max(0, deadlineLocal - Date.now());
  if (cd) { const sec = Math.ceil(left / 1000); cd.textContent = sec <= 60 ? `⏱ ${sec}s` : ''; cd.style.color = left < 10000 ? '#fca5a5' : ''; }
  bar.style.width = (100 * left / totalLocal) + '%';
  bar.style.background = left < 6000 ? '#ef4444' : '#fff';
}, 200);

function showResults() {
  if (!room || room.phase !== 'over') return;
  const g = room.game;
  const medals = ['🥇', '🥈', '🥉', '4️⃣'];
  const amHost = S && (S.role === 'host' || S.role === 'local');
  modal(`<h2>Game Over</h2>${g.ranking.map((si, i) => `<div class="rank">${medals[i]} <span style="color:${COLOR_HEX[COLORS[g.seats[si].color]]};font-weight:800">${esc(g.seats[si].name)}</span></div>`).join('')}
    ${amHost && S.role === 'host' ? '<button class="btn primary" id="again">Play again (same room)</button>' : ''}
    <button class="btn ghost" id="quit">Back to menu</button>`);
  const a = $('#again'); if (a) a.onclick = () => { $('#modal').classList.add('hidden'); send({ type: 'again' }); };
  $('#quit').onclick = () => { $('#modal').classList.add('hidden'); leave(); };
}

function showStats() {
  if (!room || !room.game) return;
  const g = room.game;
  let all = [0, 0, 0, 0, 0, 0];
  const rows = g.seats.map((s, si) => {
    const st = g.stats[si]; st.forEach((v, i) => all[i] += v);
    const tot = st.reduce((a, b) => a + b, 0);
    return `<tr><td style="color:${COLOR_HEX[COLORS[s.color]]};font-weight:700;text-align:left">${esc(s.name)}</td>${st.map(v => `<td>${v}</td>`).join('')}<td><b>${tot}</b></td></tr>`;
  }).join('');
  const total = all.reduce((a, b) => a + b, 0) || 1;
  const bars = all.map((v, i) => `<tr><td>${i + 1}</td><td style="width:70%"><div class="bar" style="width:${(v / total * 100 / (1 / 6 * 100) * 50).toFixed(0)}%"></div></td><td>${(v / total * 100).toFixed(1)}%</td></tr>`).join('');
  modal(`<h2>📊 Dice record</h2><p class="muted">Every roll in this game. Each face should come up about 16.7% of the time — over many rolls you will see them even out.</p>
    <table><tr><th></th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th><th>Σ</th></tr>${rows}</table>
    <table>${bars}</table>`);
}

function showFair() {
  modal(`<h2>🎲 Fair dice — no tricks</h2>
  <p>Many Ludo apps are accused of "helping" the dice — giving your opponent exactly the number they need. <b>Ludo Fair doesn't do that.</b></p>
  <ul>
  <li>Every roll comes from your phone's <b>secure random generator</b> (<code>crypto.getRandomValues</code>), the same kind used for passwords and encryption.</li>
  <li>Each face 1–6 has exactly the same 1-in-6 chance. The dice <b>never</b> looks at the board, whose turn it is, or what number anyone needs.</li>
  <li>In online games only the host's phone rolls, so no player can fake a number.</li>
  <li>Tap 📊 during a game to see every roll counted.</li>
  </ul>
  <p class="muted">Real randomness means streaks still happen — sometimes your opponent will get the 6 they need. That's luck, not the app.</p>`);
}

// =====================================================================
// BOARD (canvas)
// =====================================================================
const cv = $('#board'), ctx = cv.getContext('2d');
let CS = 20, SIZE = 300;
function resize() {
  const avail = Math.min(window.innerWidth - 16, window.innerHeight - 230, 620);
  SIZE = Math.max(260, Math.floor(avail / 15) * 15);
  CS = SIZE / 15;
  const dpr = window.devicePixelRatio || 1;
  cv.width = SIZE * dpr; cv.height = SIZE * dpr;
  cv.style.width = SIZE + 'px'; cv.style.height = SIZE + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  boardCache = null;
}
window.addEventListener('resize', resize);

let boardCache = null;
function drawStar(x, y, r, color) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath(); ctx.fillStyle = color; ctx.fill();
}
function drawBoardBase() {
  const off = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  off.width = SIZE * dpr; off.height = SIZE * dpr;
  const c = off.getContext('2d'); c.scale(dpr, dpr);
  const save = ctx; // draw with helper using c
  c.fillStyle = '#fff'; c.fillRect(0, 0, SIZE, SIZE);
  const corners = [[0, 0], [0, 9], [9, 9], [9, 0]];
  corners.forEach(([r, col], ci) => {
    const hex = COLOR_HEX[COLORS[ci]];
    c.fillStyle = hex; c.fillRect(col * CS, r * CS, 6 * CS, 6 * CS);
    c.fillStyle = '#fff'; roundRect(c, (col + 0.8) * CS, (r + 0.8) * CS, 4.4 * CS, 4.4 * CS, CS * 0.6); c.fill();
    for (const [br, bc] of [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]]) {
      c.beginPath(); c.arc((col + bc) * CS, (r + br) * CS, CS * 0.62, 0, 7);
      c.fillStyle = hex + '55'; c.fill(); c.lineWidth = 2; c.strokeStyle = hex; c.stroke();
    }
  });
  // track
  c.lineWidth = 1; c.strokeStyle = '#9ca3af';
  TRACK.forEach(([r, col], i) => {
    let fill = '#fff';
    const si = START.indexOf(i);
    if (si >= 0) fill = COLOR_HEX[COLORS[si]];
    c.fillStyle = fill; c.fillRect(col * CS, r * CS, CS, CS); c.strokeRect(col * CS, r * CS, CS, CS);
  });
  HOME_COL.forEach((cells, ci) => cells.forEach(([r, col]) => {
    c.fillStyle = COLOR_HEX[COLORS[ci]]; c.fillRect(col * CS, r * CS, CS, CS); c.strokeRect(col * CS, r * CS, CS, CS);
  }));
  // center triangles
  const cx = 7.5 * CS, cy = 7.5 * CS, a = 6 * CS, b = 9 * CS;
  const tri = (pts, col) => { c.beginPath(); pts.forEach(([x, y]) => c.lineTo(x, y)); c.closePath(); c.fillStyle = col; c.fill(); c.stroke(); };
  tri([[a, a], [a, b], [cx, cy]], COLOR_HEX.green);
  tri([[a, a], [b, a], [cx, cy]], COLOR_HEX.yellow);
  tri([[b, a], [b, b], [cx, cy]], COLOR_HEX.blue);
  tri([[a, b], [b, b], [cx, cy]], COLOR_HEX.red);
  boardCache = off;
  // stars + start arrows drawn on main ctx after
  return save;
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

function displayTokens(now) {
  // returns array per seat of displayed progress (with animation)
  const g = room.game;
  const disp = g.seats.map(s => s.tokens.slice());
  if (anim) {
    const lm = anim.lm;
    const el = now - anim.t0;
    const steps = lm.from < 0 ? 1 : lm.to - lm.from;
    const k = Math.min(steps, Math.floor(el / STEP_MS));
    const done = el >= steps * STEP_MS + 120;
    if (!done) {
      disp[lm.seat][lm.token] = lm.from < 0 ? (k >= 1 ? 0 : -1) : lm.from + k;
      lm.captured.forEach(cp => disp[cp.seat][cp.token] = cp.from);
      if (k !== anim.lastK) { anim.lastK = k; if (k > 0) beep(660 + k * 20, .04, 'sine', .08); }
    } else {
      if (!anim.ended) { anim.ended = true; if (lm.captured.length) { beep(200, .25, 'sawtooth', .12); navigator.vibrate && navigator.vibrate(120); } else if (lm.to === HOME) beep(1046, .25, 'triangle', .15); }
      if (el > steps * STEP_MS + 600) anim = null;
    }
  }
  return disp;
}

let hitTargets = [];
function draw(now) {
  requestAnimationFrame(draw);
  if (!room || !room.game || !$('#game').classList.contains('active')) return;
  if (!boardCache) drawBoardBase();
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.drawImage(boardCache, 0, 0, SIZE, SIZE);
  [8, 21, 34, 47].forEach(i => { const [r, c] = TRACK[i]; drawStar((c + .5) * CS, (r + .5) * CS, CS * .38, '#9ca3af'); });
  START.forEach(i => { const [r, c] = TRACK[i]; drawStar((c + .5) * CS, (r + .5) * CS, CS * .32, '#ffffffcc'); });

  const g = room.game;
  const disp = displayTokens(now);
  // group by cell
  const groups = {};
  const items = [];
  g.seats.forEach((s, si) => disp[si].forEach((p, ti) => {
    const [r, c] = tokenCell(s.color, p, ti);
    const key = p < 0 ? `b${si}${ti}` : p >= HOME ? `h${si}` : `${r},${c}`;
    (groups[key] = groups[key] || []).push(items.length);
    items.push({ si, ti, p, r, c, color: s.color });
  }));
  const myMoves = (isMyTurn() && g.rolled && !anim) ? legalMoves(g) : [];
  hitTargets = [];
  // draw tokens, moving-turn player on top
  const order = items.map((_, i) => i).sort((a, b) => (items[a].si === g.turn) - (items[b].si === g.turn));
  for (const idx of order) {
    const it = items[idx];
    const key = it.p < 0 ? `b${it.si}${it.ti}` : it.p >= HOME ? `h${it.si}` : `${it.r},${it.c}`;
    const grp = groups[key];
    let x = it.c * CS, y = it.r * CS, rad = CS * 0.38;
    if (grp.length > 1) {
      const k = grp.indexOf(idx), n = grp.length;
      const ang = (k / n) * Math.PI * 2 - Math.PI / 4;
      const spread = it.p >= HOME ? CS * 0.28 : CS * 0.2;
      x += Math.cos(ang) * spread; y += Math.sin(ang) * spread; rad *= n > 2 ? 0.62 : 0.75;
    }
    const hex = COLOR_HEX[COLORS[it.color]];
    const movable = it.si === g.turn && myMoves.includes(it.ti);
    if (movable) {
      const pulse = (Math.sin(now / 160) + 1) / 2;
      ctx.beginPath(); ctx.arc(x, y, rad + 4 + pulse * 4, 0, 7); ctx.fillStyle = '#fbbf24aa'; ctx.fill();
      hitTargets.push({ x, y, r: Math.max(rad + 8, CS * 0.6), ti: it.ti });
    }
    ctx.beginPath(); ctx.arc(x + 1.5, y + 2.5, rad, 0, 7); ctx.fillStyle = '#0005'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, rad, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, rad * 0.78, 0, 7);
    const gr = ctx.createRadialGradient(x - rad * .3, y - rad * .3, rad * .1, x, y, rad);
    gr.addColorStop(0, '#ffffffaa'); gr.addColorStop(0.35, hex); gr.addColorStop(1, hex);
    ctx.fillStyle = gr; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = '#0006'; ctx.stroke();
  }
}
requestAnimationFrame(draw);

cv.addEventListener('pointerdown', e => {
  if (!hitTargets.length) return;
  const rc = cv.getBoundingClientRect();
  const x = e.clientX - rc.left, y = e.clientY - rc.top;
  let best = null, bd = 1e9;
  for (const h of hitTargets) { const d = Math.hypot(h.x - x, h.y - y); if (d < h.r && d < bd) { bd = d; best = h; } }
  if (best) { hitTargets = []; send({ type: 'move', token: best.ti }); }
});

// =====================================================================
// WIRING
// =====================================================================
$('#btnCreate').onclick = () => { myName(); startHost(null); };
$('#btnJoin').onclick = () => { myName(); startClient($('#codeInput').value); };
$('#codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btnJoin').click(); });
$$('[data-local]').forEach(b => b.onclick = () => startLocal(+b.dataset.local, 0));
$('#btnVsCpu').onclick = () => startLocal(1, 3);
$('#btnFair').onclick = showFair;
$('#btnStats').onclick = showStats;
$('#lobbyBack').onclick = () => leave();
$('#btnAddBot').onclick = () => send({ type: 'addBot' });
$('#btnStart').onclick = () => send({ type: 'start' });
$('#btnCopy').onclick = () => { navigator.clipboard?.writeText(room?.code || ''); toast('Code copied'); };
$('#btnShare').onclick = async () => {
  const url = WEB_URL + '?room=' + room.code;
  const text = `Let's play Ludo! Join my room ${room.code} in the Ludo Fair app, or play in the browser: ${url}`;
  if (navigator.share) { try { await navigator.share({ title: 'Ludo Fair', text }); } catch { } }
  else { navigator.clipboard?.writeText(text); toast('Invite copied — paste it in WhatsApp'); }
};
$('#gameMenu').onclick = () => {
  modal(`<h2>Menu</h2><button class="btn" id="mFair">How are dice fair?</button><button class="btn ghost" id="mLeave">Leave game</button>`);
  $('#mFair').onclick = showFair;
  $('#mLeave').onclick = () => { $('#modal').classList.add('hidden'); leave(); };
};

function refreshResume() {
  const btn = $('#btnResume');
  btn.classList.add('hidden');
  try {
    const h = JSON.parse(localStorage.getItem('ludo_host') || 'null');
    if (h && Date.now() - h.t < 3 * 3600e3 && h.room.phase !== 'over') {
      btn.textContent = `↻ Resume your room ${h.room.code}`; btn.classList.remove('hidden');
      btn.onclick = () => startHost(h.room); return;
    }
    const c = JSON.parse(localStorage.getItem('ludo_last') || 'null');
    if (c && Date.now() - c.t < 3 * 3600e3) {
      btn.textContent = `↻ Rejoin room ${c.code}`; btn.classList.remove('hidden');
      btn.onclick = () => startClient(c.code);
    }
  } catch { }
}
refreshResume();
const qRoom = new URLSearchParams(location.search).get('room');
if (qRoom) $('#codeInput').value = qRoom.toUpperCase();

// Expose for testing
window.__ludo = { get room() { return room; }, send, get S() { return S; } };

// =====================================================================
// CHAT
// =====================================================================
let seenChat = 0, unread = 0;
const QUICK = ['Good luck! 🍀', 'Nice move 👏', 'Hurry up ⏰', 'Oops 😅', '😂', '😡', 'Well played 🤝', 'Bye 👋'];
$('#chatQuick').innerHTML = QUICK.map(q => `<button class="qchip">${q}</button>`).join('');
$$('#chatQuick .qchip').forEach(b => b.onclick = () => sendChat(b.textContent));
function sendChat(text) {
  text = (text || '').trim();
  if (!text || !S) return;
  send({ type: 'chat', text });
  $('#chatInput').value = '';
}
$('#chatSend').onclick = () => sendChat($('#chatInput').value);
$('#chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat($('#chatInput').value); });
function openChat() { $('#chat').classList.remove('hidden'); unread = 0; updateBadges(); const l = $('#chatList'); l.scrollTop = l.scrollHeight; }
$$('.chatBtn').forEach(b => b.onclick = openChat);
$('#chatClose').onclick = () => $('#chat').classList.add('hidden');
function updateBadges() { $$('.chatBtn .badge').forEach(b => { b.textContent = unread; b.classList.toggle('hidden', !unread); }); }
function colorOfPid(pid) {
  if (room && room.game) { const s = room.game.seats.find(s => s.pid === pid); if (s) return COLOR_HEX[COLORS[s.color]]; }
  if (room) { const i = room.players.findIndex(p => p.pid === pid); const order = room.players.length === 2 ? [0, 2] : [0, 1, 2, 3]; if (i >= 0) return COLOR_HEX[COLORS[order[i]]]; }
  return '#fff';
}
function renderChat(first) {
  const online = room && room.mode === 'online';
  $$('.chatBtn').forEach(b => b.classList.toggle('hidden', !online));
  if (!online) return;
  const list = room.chat || [];
  if (first) seenChat = room.chatNo || 0;
  const fresh = list.filter(m => m.n > seenChat);
  if (!fresh.length && !first) return;
  seenChat = room.chatNo || seenChat;
  const el = $('#chatList');
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
  el.innerHTML = list.length ? list.map(m => `<div class="msg ${m.pid === myPid ? 'me' : ''}"><b style="color:${colorOfPid(m.pid)}">${esc(m.name)}</b> ${esc(m.text)}</div>`).join('') : '<p class="muted center">No messages yet — say hi 👋</p>';
  if (atBottom || fresh.some(m => m.pid === myPid)) el.scrollTop = el.scrollHeight;
  const chatOpen = !$('#chat').classList.contains('hidden');
  for (const m of fresh) {
    if (m.pid === myPid) continue;
    if (!chatOpen) { unread++; bubble(m); }
    beep(1200, .05, 'sine', .08);
  }
  updateBadges();
}
let bubbleT;
function bubble(m) {
  const b = $('#chatBubble');
  b.innerHTML = `<b style="color:${colorOfPid(m.pid)}">${esc(m.name)}:</b> ${esc(m.text)}`;
  b.classList.add('show'); clearTimeout(bubbleT); bubbleT = setTimeout(() => b.classList.remove('show'), 3500);
}
$('#chatBubble').onclick = openChat;
