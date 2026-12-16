import { COLORS, TRACK, HOME_COL, START, HOME, BASE_SPOTS, tokenCell, legalMoves } from './engine.js';
import { HostCore, STEP_MS } from './hostcore.js';
import { connectRoom, makeCode } from './net.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const WEB_URL = 'https://rjlalage.github.io/ludo-online/';

// ---------- palette (UI only; rules live in engine.js) ----------
const PAL = {
  green: { base: '#1fa855', hi: '#6fe39a', lo: '#0d6a33', tint: '#d7f5e2' },
  yellow: { base: '#f5b70a', hi: '#ffe27a', lo: '#a86f00', tint: '#fff0c4' },
  blue: { base: '#2f6fe4', hi: '#86b2ff', lo: '#173d94', tint: '#dbe7ff' },
  red: { base: '#e8453c', hi: '#ff9b8f', lo: '#931d16', tint: '#ffdcd6' },
};
// Each phone shows its own player at the bottom-left in the colour they chose.
// viewCol[q] = colour name used to DRAW logical quadrant q; viewK = clockwise quarter-turns of the board.
const CYC = ['red', 'green', 'yellow', 'blue']; // clockwise from bottom-left on the standard board
let favColor = localStorage.getItem('ludo_color');
if (!CYC.includes(favColor)) favColor = 'red';
let viewCol = COLORS.slice(), viewK = 0, viewKey = '';
const pal = ci => PAL[viewCol[ci]] || PAL.green;
function computeView(myQ) {
  if (myQ == null || myQ < 0) { viewK = 0; viewCol = COLORS.slice(); }
  else {
    viewK = (3 - myQ + 4) % 4;
    const start = CYC.indexOf(favColor);
    viewCol = [0, 1, 2, 3].map(q => { const steps = ((q + viewK) % 4 - 3 + 4) % 4; return CYC[(start + steps) % 4]; });
  }
  const key = viewK + viewCol.join();
  if (key !== viewKey) { viewKey = key; boardCache = null; sprites = null; lastDrawKey = ''; document.querySelectorAll('.panel').forEach(el => el.dataset.key = ''); }
}
// colour for the i-th player in the lobby (you = your colour, others get the rest)
function lobbyHex(players, i) {
  const meIdx = players.findIndex(p => p.pid === myPid);
  const start = CYC.indexOf(favColor);
  if (meIdx < 0) return PAL[CYC[i % 4]].base;
  const others = players.map((p, j) => j).filter(j => j !== meIdx);
  return PAL[CYC[(start + (i === meIdx ? 0 : others.indexOf(i) + 1)) % 4]].base;
}
const hexOf = ci => pal(ci).base;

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
function modal(html, closeText = 'Close') { $('#modalBody').innerHTML = html; $('#modalClose').textContent = closeText; $('#modal').classList.remove('hidden'); }
$('#modalClose').onclick = () => { $('#modal').classList.add('hidden'); stopConfetti(); };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (id, cls = 'ic') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
function initials(name) {
  const w = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length > 1 && !/^\d+$/.test(w[1]) ? w[0][0] + w[1][0] : w[0].slice(0, 1)).toUpperCase();
}
function avatarHTML(name, color, bot, cls = '') {
  return `<span class="avatar ${cls}" style="--pc:${color}">${bot ? icon('bot') : esc(initials(name))}</span>`;
}
// live avatar preview on the home screen
const meAv = $('#meAvatar');
const updMe = () => { meAv.textContent = initials($('#nameInput').value || '?'); meAv.style.setProperty('--pc', PAL[favColor].base); };
function renderColorPick() {
  const box = $('#colorPick'); if (!box) return;
  box.innerHTML = CYC.map(c => `<button class="cswatch ${c === favColor ? 'on' : ''}" data-c="${c}" style="--pc:${PAL[c].base}" aria-label="${c}"></button>`).join('');
  box.querySelectorAll('.cswatch').forEach(b => b.onclick = () => { favColor = b.dataset.c; localStorage.setItem('ludo_color', favColor); renderColorPick(); updMe(); if (room) { viewKey = ''; if (room.game) updateView(room.game); if (room.phase === 'lobby') renderLobby(); } });
}
$('#nameInput').addEventListener('input', updMe); updMe(); renderColorPick();

// ---------- sound (WebAudio synth, nothing downloaded) ----------
let actx, noiseBuf, master;
let soundOn = localStorage.getItem('ludo_sound') !== 'off';
function ac() {
  if (!soundOn) return null;
  try {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      master = actx.createGain(); master.gain.value = 0.9; master.connect(actx.destination);
      noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.25, actx.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  } catch { return null; }
}
function tone(f, at = 0, dur = 0.1, type = 'sine', vol = 0.15, f2 = 0) {
  const a = ac(); if (!a) return;
  const t = a.currentTime + at;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.02);
}
function noise(at = 0, dur = 0.04, freq = 2500, q = 1.5, vol = 0.2) {
  const a = ac(); if (!a) return;
  const t = a.currentTime + at;
  const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = noiseBuf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(master); s.start(t, Math.random() * 0.15); s.stop(t + dur + 0.02);
}
const SFX = {
  tap() { tone(520, 0, 0.05, 'triangle', 0.08); },
  rattle() { let t = 0; for (let i = 0; i < 7; i++) { noise(t, 0.035, 1800 + Math.random() * 2200, 2, 0.22); tone(900 + Math.random() * 500, t, 0.03, 'triangle', 0.03); t += 0.045 + i * 0.012; } },
  land(v) { noise(0, 0.06, 900, 1, 0.3); tone(180, 0, 0.08, 'sine', 0.18, 90); if (v === 6) { tone(988, 0.06, 0.14, 'triangle', 0.12); tone(1319, 0.13, 0.22, 'triangle', 0.12); } },
  step(k) { tone(760 + k * 26, 0, 0.05, 'triangle', 0.1); noise(0, 0.02, 3000, 3, 0.05); },
  capture() { tone(640, 0, 0.32, 'sawtooth', 0.09, 110); noise(0, 0.18, 400, 0.8, 0.35); tone(90, 0.02, 0.2, 'sine', 0.25, 50); },
  home() { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.08, 0.22, 'triangle', 0.12)); tone(1568, 0.32, 0.35, 'sine', 0.06); },
  turn() { tone(784, 0, 0.35, 'sine', 0.13); tone(1568, 0, 0.18, 'sine', 0.03); tone(1175, 0.12, 0.5, 'sine', 0.13); tone(2350, 0.12, 0.2, 'sine', 0.03); },
  chat() { tone(880, 0, 0.08, 'sine', 0.08, 1400); },
  tick() { tone(1500, 0, 0.03, 'square', 0.025); },
  win() { [523, 659, 784, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.11, 0.26, 'triangle', 0.12)); tone(1047, 0.66, 0.7, 'sine', 0.1); },
};
const vib = ms => { try { navigator.vibrate && navigator.vibrate(ms); } catch { } };

// =====================================================================
// SESSION (what this device is doing)
//  online: the Cloudflare server is the referee (rolls dice, runs timers)
//  local:  offline game on this phone — the referee runs here
// =====================================================================
let S = null; // { role:'online'|'local', net?, host?, code }
let room = null;

function startOnline(code, create) {
  show('lobby');
  $('#roomCode').textContent = create ? '·····' : code;
  $('#lobbyStatus').textContent = 'Connecting to game server…';
  $('#hostControls').classList.add('hidden'); $('#waitMsg').classList.add('hidden'); $('#playerList').innerHTML = ''; $('#emptySlots').innerHTML = '';
  S = { role: 'online', code };
  localStorage.setItem('ludo_last', JSON.stringify({ code, t: Date.now() }));
  S.net = connectRoom({
    code, pid: myPid, name: myName(), create,
    onState: st => { if (S && S.code === code) { $('#lobbyStatus').textContent = ''; onState(st); } },
    onDirect: m => {
      if (!S || S.code !== code) return;
      if (m.type === 'exists') { S.net.close(); S = null; startOnline(makeCode(), true); return; } // code taken → new one
      if (m.type === 'reject') { toast(m.reason); localStorage.removeItem('ludo_last'); leave(true); }
    },
    onStatus: st => { if (S && S.code === code) setNetStatus(st); },
  });
  setTimeout(() => { if (S && S.code === code && !room) $('#lobbyStatus').textContent = 'Still connecting… check your internet.'; }, 8000);
}

function startLocal(humans, bots) {
  const io = {
    emit: st => onState(JSON.parse(JSON.stringify(st))),
    direct: () => { },
    setTimer: at => { clearTimeout(io.t); if (at) io.t = setTimeout(() => S && S.host === host && host.runTimer(), Math.max(0, at - Date.now())); },
  };
  const host = new HostCore('local', io);
  S = { role: 'local', host, io };
  const ps = [];
  for (let i = 0; i < humans; i++) ps.push({ pid: 'local' + i, name: humans === 1 ? myName() : 'Player ' + (i + 1), bot: false, online: true });
  for (let i = 0; i < bots; i++) ps.push({ pid: 'bot' + i, name: 'Computer ' + (i + 1), bot: true, online: true });
  host.room.players = ps; host.room.hostPid = 'local0'; host.room.code = 'LOCAL'; host.room.mode = 'local';
  host.handle({ type: 'start', pid: 'local0' });
}

function send(a) {
  if (!S) return;
  if (S.role === 'online') S.net.send(a);
  else S.host.handle({ ...a, pid: 'local0' });
}
const amHost = () => !!(S && room && (S.role === 'local' || room.hostPid === myPid));

function leave(silent) {
  if (S) {
    if (S.role === 'online') { try { if (!silent) S.net.send({ type: 'leave' }); } catch { } setTimeout(((n) => () => n.close())(S.net), 300); if (!silent) localStorage.removeItem('ludo_last'); }
    if (S.role === 'local') clearTimeout(S.io.t);
  }
  S = null; room = null; anim = null; shownMove = 0; shownRoll = 0; fx = [];
  seenChat = 0; unread = 0; updateBadges(); $('#chat').classList.add('hidden'); $('#chatList').innerHTML = '';
  $('#modal').classList.add('hidden'); stopConfetti();
  netOffline = false; $('#banner').classList.add('hidden');
  $$('.panel').forEach(p => { p.dataset.key = ''; p.innerHTML = ''; });
  refreshResume();
  show('home');
}

let netOffline = false;
function setNetStatus(st) { netOffline = st === 'offline'; updateBanner(); }
function updateBanner() {
  const b = $('#banner');
  const msg = netOffline && S ? 'Connection lost — reconnecting… (the game keeps going on the server)' : '';
  b.textContent = msg; b.classList.toggle('hidden', !msg);
}

// =====================================================================
// STATE → UI
// =====================================================================
let shownMove = 0, shownRoll = 0, anim = null, deadlineLocal = 0, totalLocal = 0, lastTurnKey = '';

function onState(st) {
  if (!st || (room && st.code === room.code && st.seq < room.seq)) return;
  const first = !room || room.code !== st.code;
  room = st;
  renderChat(first);
  if (st.phase === 'lobby') { renderLobby(); show('lobby'); return; }
  const g = st.game;
  updateView(g);
  if (first || !$('#game').classList.contains('active')) {
    shownMove = g.lastMove ? g.lastMove.n : 0; shownRoll = g.rollNo || 0; anim = null;
    show('game');
  }
  if (g.lastMove && g.lastMove.n > shownMove) {
    shownMove = g.lastMove.n;
    anim = { lm: g.lastMove, t0: performance.now() };
  }
  let rolledNow = false;
  if ((g.rollNo || 0) > shownRoll) { shownRoll = g.rollNo; rolledNow = true; lastRollAt = Date.now(); setTimeout(() => room && room.game && renderPanels(false), 1900); }
  deadlineLocal = st.turnMsLeft ? Date.now() + st.turnMsLeft : 0; totalLocal = st.turnMsTotal || 0;
  renderPanels(rolledNow);
  renderLog();
  const key = g.turn + ':' + (g.rollNo || 0) + ':' + g.rolled;
  if (key !== lastTurnKey) {
    const prevTurn = lastTurnKey.split(':')[0];
    lastTurnKey = key;
    if (isMyTurn() && !g.rolled) {
      vib(60);
      // chime when the turn comes to me (not on every extra roll after a 6)
      if (String(g.turn) !== prevTurn) setTimeout(() => isMyTurn() && SFX.turn(), rolledNow ? 700 : 150);
    }
  }
  if (st.phase === 'over') setTimeout(showResults, 1200);
}

function updateView(g) {
  let mine = g.seats.find(s => s.pid === myPid);
  if (!mine && S && S.role === 'local') { const humans = g.seats.filter(s => !s.bot); if (humans.length === 1) mine = humans[0]; }
  computeView(mine ? mine.color : null);
}
function isMyTurn() {
  if (!room || !room.game || room.phase !== 'playing') return false;
  const s = room.game.seats[room.game.turn];
  if (S && S.role === 'local') return !s.bot;
  return s.pid === myPid;
}

const LOBBY_ORDER = n => n === 2 ? [0, 2] : [0, 1, 2, 3];
function renderLobby() {
  $('#roomCode').textContent = room.code;
  $('#pCount').textContent = room.players.length;
  const isHost = room.hostPid === myPid;
  const order = LOBBY_ORDER(room.players.length);
  $('#playerList').innerHTML = room.players.map((p, i) => {
    const col = lobbyHex(room.players, i);
    const tags = [];
    if (p.pid === myPid) tags.push('<span class="tagpill">You</span>');
    if (p.pid === room.hostPid) tags.push('<span class="tagpill host">Host</span>');
    const sub = p.bot ? 'Computer player' : p.online ? '<span class="dot"></span> Online' : '<span class="dot off"></span> Away';
    return `<li style="--pc:${col}">${avatarHTML(p.name, col, p.bot)}
    <span class="nm"><b>${esc(p.name)}</b><small>${sub} ${tags.join('')}</small></span>
    ${isHost && p.pid !== room.hostPid ? `<button class="x" data-kick="${p.pid}" aria-label="Remove ${esc(p.name)}">${icon('close')}</button>` : ''}</li>`;
  }).join('');
  const empty = Math.max(0, 4 - room.players.length);
  $('#emptySlots').innerHTML = Array.from({ length: empty }, () =>
    `<li><span class="avatar">?</span><span class="slot-wait"><span class="dots"><i></i><i></i><i></i></span>Waiting for a player</span></li>`).join('');
  $$('[data-kick]').forEach(b => b.onclick = () => send({ type: 'kick', target: b.dataset.kick }));
  $('#hostControls').classList.toggle('hidden', !isHost);
  $('#waitMsg').classList.toggle('hidden', isHost);
  $('#btnStart').disabled = room.players.length < 2;
  $('#btnAddBot').disabled = room.players.length >= 4;
  $('#lobbyStatus').textContent = '';
}

// ---------- 3D die ----------
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const faceHTML = v => `<div class="f f${v}">${Array.from({ length: 9 }, (_, i) => `<i class="${PIPS[v].includes(i) ? 'on' : ''}"></i>`).join('')}</div>`;
const CUBE_HTML = `<div class="f fx"></div>`; // flat die: one face only
function setDie(die, v) {
  const f = die.querySelector('.fx');
  f.className = 'f fx' + (v ? ' f' + v : ' f0');
  f.innerHTML = Array.from({ length: 9 }, (_, i) => `<i class="${v && PIPS[v].includes(i) ? 'on' : ''}"></i>`).join('');
  die.dataset.v = v || 0;
}
function rollDie(die, v) {
  die.classList.remove('wait', 'rolling', 'blank'); void die.offsetWidth;
  die.classList.add('rolling');
  SFX.rattle();
  clearTimeout(die._t); clearInterval(die._iv);
  let k = 0; // quick flicker of random faces while it tumbles, then the real number
  die._iv = setInterval(() => setDie(die, 1 + ((k++ * 5 + 2) % 6)), 70);
  setTimeout(() => { clearInterval(die._iv); setDie(die, v); }, 520);
  die._t = setTimeout(() => { die.classList.remove('rolling'); SFX.land(v); if (v === 6) vib(30); showRollPop(); }, 600);
}

// ---------- player panels (built once per seat, then updated in place) ----------
function buildPanel(el, s, ci) {
  const you = s.pid === myPid && room.mode === 'online';
  el.innerHTML = `<div class="pn"></div>
    <div class="av">${avatarHTML(s.name, hexOf(ci), s.bot)}
    <svg class="timer" viewBox="0 0 50 50"><circle class="trk" cx="25" cy="25" r="23"/><circle class="prg" cx="25" cy="25" r="23"/></svg>${you ? '<span class="you">You</span>' : ''}</div>
    <div class="ps"><span class="pips"><i></i><i></i><i></i><i></i></span><span class="st"></span><b class="cd"></b></div>
    <div class="die">${CUBE_HTML}</div>`;
  el._die = el.querySelector('.die'); el._pn = el.querySelector('.pn'); el._st = el.querySelector('.st');
  el._pips = [...el.querySelectorAll('.pips i')];
  setDie(el._die, 0);
}

// ---------- big roll result shown on the board ----------
let lastRollAt = 0, popT;
function showRollPop() {
  if (!room || !room.game) return;
  const g = room.game, s = g.seats[g.rollSeat];
  if (!s) return;
  let pop = $('#rollPop');
  if (!pop) { pop = document.createElement('div'); pop.id = 'rollPop'; $('#boardWrap').appendChild(pop); }
  const me = (S && S.role === 'local') ? false : s.pid === myPid;
  const last = g.log[g.log.length - 1] || '';
  const sub = g.lastRollSkipped ? (/three 6s/.test(last) ? 'Three 6s — turn lost!' : 'No move possible') : (g.dice === 6 ? 'Six! Roll again after moving' : '');
  pop.style.setProperty('--pc', hexOf(s.color));
  pop.innerHTML = `<div class="rp-who">${me ? 'You' : esc(s.name)} rolled</div>
    <div class="rp-row"><div class="rp-face">${faceHTML(g.dice)}</div><div class="rp-num">${g.dice}</div></div>
    ${sub ? `<div class="rp-sub">${sub}</div>` : ''}`;
  pop.classList.remove('show'); void pop.offsetWidth; pop.classList.add('show');
  clearTimeout(popT); popT = setTimeout(() => pop.classList.remove('show'), g.lastRollSkipped ? 1700 : 1150);
}

function renderPanels(rolledNow) {
  const g = room.game;
  $$('.panel').forEach(el => {
    const ci = (+el.dataset.color - viewK + 4) % 4; // which board corner is shown in this screen corner
    const si = g.seats.findIndex(s => s.color === ci);
    if (si < 0) { el.className = 'panel empty'; el.innerHTML = ''; el.dataset.key = ''; return; }
    const s = g.seats[si];
    const key = `${room.code}|${room.mode}|${s.pid}|${s.name}|${s.bot}`;
    if (el.dataset.key !== key) { el.dataset.key = key; buildPanel(el, s, ci); }
    const turn = room.phase === 'playing' && g.turn === si;
    const rank = g.ranking.indexOf(si);
    el.className = 'panel' + (turn ? ' turn' : '') + (rank >= 0 ? ' done' : '');
    el.style.setProperty('--pc', hexOf(ci));
    el._pn.textContent = s.name;
    const home = s.tokens.filter(p => p === HOME).length;
    el._pips.forEach((p, i) => p.classList.toggle('on', i < home));
    el._st.innerHTML = rank >= 0 ? `<span class="medal">${['1st', '2nd', '3rd', '4th'][rank]}</span>`
      : (room.mode === 'online' && !s.bot && s.online === false ? '<span class="off">away</span>' : '');
    if (!turn) { const cd = el.querySelector('.cd'); cd.textContent = ''; el.classList.remove('timed'); }

    const die = el._die;
    const mine = turn && isMyTurn() && !g.rolled;
    // Only ONE die is on screen: the player whose turn it is (or who just rolled, for a moment).
    // Before they roll it is blank (no dots), so an old number is never mistaken for a new one.
    // keep the number visible for a moment only when the roll could not be used (no move / turn lost)
    const justRolled = g.rollSeat === si && g.lastRollSkipped && Date.now() - lastRollAt < 1800;
    const freshTurn = turn && !g.rolled && !justRolled;
    die.classList.toggle('shown', turn || justRolled);
    die.classList.toggle('blank', freshTurn);
    if (freshTurn && !die.classList.contains('rolling') && die.dataset.v !== '0') setDie(die, 0); // blank until rolled
    if (rolledNow && g.rollSeat === si) rollDie(die, g.dice);
    else if (!die.classList.contains('rolling') && g.rollSeat === si && g.dice && +die.dataset.v !== g.dice) setDie(die, g.dice);
    if (!mine) die.classList.remove('wait');
    die.classList.toggle('mine', mine);
    let hint = die.querySelector('.tap-hint');
    if (mine && !hint) { hint = document.createElement('span'); hint.className = 'tap-hint'; hint.textContent = 'Tap to roll'; die.appendChild(hint); }
    if (!mine && hint) hint.remove();
    die.onclick = mine ? () => {
      SFX.tap(); send({ type: 'roll' }); die.classList.remove('mine'); die.classList.add('wait');
      const h = die.querySelector('.tap-hint'); if (h) h.remove();
      const rn = g.rollNo; setTimeout(() => { if (room && room.game && room.game.rollNo === rn && isMyTurn() && !room.game.rolled) renderPanels(false); }, 2500);
    } : null;
  });
}

function renderLog() {
  const g = room.game;
  const cur = g.seats[g.turn];
  const last = g.log.length ? g.log[g.log.length - 1] : '';
  let now = '', me = false;
  if (room.phase === 'playing') {
    me = isMyTurn();
    const hotSeat = S.role === 'local' && g.seats.filter(s => !s.bot).length > 1;
    const who = me ? (hotSeat ? `${cur.name}, your turn` : 'Your turn') : `${cur.name}`;
    now = me ? (g.rolled ? `${who} — tap a glowing token` : `${who} — tap the dice`) : (g.rolled ? `${who} is moving…` : `${who} is rolling…`);
  } else if (room.phase === 'over') now = 'Game over';
  $('#log').innerHTML = `<span class="now ${me ? 'me' : ''}">${esc(now)}</span>${last ? `<span class="last">${esc(last)}</span>` : ''}`;
  $('#gameTitle').textContent = room.mode === 'online' ? 'Room ' + room.code : 'Ludo Fair';
}

// turn timer ring around the avatar
const RING = 144.5;
let lastTickSec = 0;
setInterval(() => {
  const p = document.querySelector('.panel.turn');
  if (!p) return;
  const ring = p.querySelector('.timer'), prg = p.querySelector('.timer .prg'), cd = p.querySelector('.cd');
  if (!prg) return;
  if (!deadlineLocal || !totalLocal) { p.classList.remove('timed'); prg.style.strokeDashoffset = RING; if (cd) cd.textContent = ''; return; }
  p.classList.add('timed');
  const left = Math.max(0, deadlineLocal - Date.now());
  const sec = Math.ceil(left / 1000);
  if (cd) { cd.textContent = sec <= 60 ? `${sec}s` : ''; cd.classList.toggle('low', left < 10000); }
  prg.style.strokeDashoffset = (RING * (1 - left / totalLocal)).toFixed(1);
  ring.classList.toggle('low', left < 10000);
  if (isMyTurn() && sec <= 5 && sec > 0 && sec !== lastTickSec) { lastTickSec = sec; SFX.tick(); }
}, 200);

function showResults() {
  if (!room || room.phase !== 'over') return;
  const g = room.game;
  const seat = si => g.seats[si];
  const pod = (si, place) => si === undefined ? '' : `<div class="pod p${place}" style="--pc:${hexOf(seat(si).color)}">
      ${place === 1 ? '<span class="crown">👑</span>' : ''}${avatarHTML(seat(si).name, hexOf(seat(si).color), seat(si).bot)}
      <span class="nm">${esc(seat(si).name)}</span><div class="step">${place}</div></div>`;
  const r = g.ranking;
  const winner = seat(r[0]);
  const iWon = winner && (S && S.role === 'local' ? !winner.bot : winner.pid === myPid);
  const head = iWon ? 'You won!' : `${esc(winner ? winner.name : '')} wins!`;
  const rest = r.slice(3).map((si, i) => `<div class="rank"><span class="num">${i + 4}</span>${avatarHTML(seat(si).name, hexOf(seat(si).color), seat(si).bot)}<span>${esc(seat(si).name)}</span></div>`).join('');
  modal(`<div class="results"><h2>${head}</h2><p class="winner-line">Final standings</p>
    <div class="podium">${pod(r[1], 2)}${pod(r[0], 1)}${pod(r[2], 3)}</div>${rest}</div>
    ${S && S.role === 'online' && room.hostPid === myPid ? `<button class="btn primary big" id="again">${icon('redo')}Play again</button>` : ''}
    <button class="btn ${S && S.role === 'online' && room.hostPid === myPid ? 'ghost' : 'primary big'}" id="quit">Back to menu</button>`, 'See the board');
  const a = $('#again'); if (a) a.onclick = () => { $('#modal').classList.add('hidden'); stopConfetti(); send({ type: 'again' }); };
  $('#quit').onclick = () => { $('#modal').classList.add('hidden'); leave(); };
  SFX.win(); vib([60, 60, 120]);
  confetti(r.slice(0, 1).map(si => hexOf(seat(si).color)));
}

function showStats() {
  if (!room || !room.game) return;
  const g = room.game;
  let all = [0, 0, 0, 0, 0, 0];
  const rows = g.seats.map((s, si) => {
    const st = g.stats[si]; st.forEach((v, i) => all[i] += v);
    const tot = st.reduce((a, b) => a + b, 0);
    return `<tr><td><span class="statname" style="--pc:${hexOf(s.color)}"><i></i>${esc(s.name)}</span></td>${st.map(v => `<td>${v}</td>`).join('')}<td><b>${tot}</b></td></tr>`;
  }).join('');
  const total = all.reduce((a, b) => a + b, 0) || 1;
  const bars = all.map((v, i) => `<tr><td class="face"><span class="mini-die">${i + 1}</span></td><td style="width:70%"><div class="bartrack"><div class="bar" style="width:${Math.min(100, v / total * 100 / (1 / 6 * 100) * 50).toFixed(0)}%"></div></div></td><td>${(v / total * 100).toFixed(1)}%</td></tr>`).join('');
  modal(`<h2>${icon('chart')}Dice record</h2><p class="muted">Every roll in this game. Each face should land about 16.7% of the time (the dashed line). Over many rolls they even out.</p>
    <table><tr><th></th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th><th>All</th></tr>${rows}</table>
    <table class="bars">${bars}</table>`);
}

function showFair() {
  modal(`<h2>${icon('dice')}Fair dice, no tricks</h2>
  <p>Many Ludo apps are accused of "helping" the dice — giving your opponent exactly the number they need. <b>Ludo Fair doesn't do that.</b></p>
  <ul>
  <li>Every roll comes from a <b>secure random generator</b> (<code>crypto.getRandomValues</code>), the same kind used for passwords and encryption.</li>
  <li>Each face 1–6 has exactly the same 1-in-6 chance. The dice <b>never</b> looks at the board, whose turn it is, or what number anyone needs.</li>
  <li>In online games the dice are rolled on the game server, not on anyone's phone, so no player can fake a number.</li>
  <li>Tap the chart button during a game to see every roll counted.</li>
  </ul>
  <p class="muted">Real randomness means streaks still happen — sometimes your opponent will get the 6 they need. That's luck, not the app.</p>`);
}

// ---------- confetti (only runs while the results are showing) ----------
let confT = null;
function confetti(extra = []) {
  const c = $('#confetti'); const x = c.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = innerWidth, H = innerHeight;
  c.width = W * dpr; c.height = H * dpr; x.setTransform(dpr, 0, 0, dpr, 0, 0); c.style.display = 'block';
  const cols = ['#ffc23d', '#ffe08a', '#1fa855', '#2f6fe4', '#e8453c', '#ffffff', ...extra, ...extra];
  const P = Array.from({ length: 110 }, (_, i) => ({
    x: W / 2 + (Math.random() - .5) * 60, y: H * 0.32, vx: (Math.random() - .5) * 13, vy: -6 - Math.random() * 11,
    w: 6 + Math.random() * 6, h: 4 + Math.random() * 6, r: Math.random() * 6, vr: (Math.random() - .5) * .4, c: cols[i % cols.length], d: Math.random() * 400,
  }));
  const t0 = performance.now();
  cancelAnimationFrame(confT);
  const step = now => {
    const el = now - t0;
    x.clearRect(0, 0, W, H);
    for (const p of P) {
      if (el < p.d) continue;
      p.vy += 0.32; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.scale(1, Math.cos(p.r * 2)); x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); x.restore();
    }
    if (el < 4200) confT = requestAnimationFrame(step); else stopConfetti();
  };
  confT = requestAnimationFrame(step);
}
function stopConfetti() { cancelAnimationFrame(confT); const c = $('#confetti'); c.style.display = 'none'; }

// =====================================================================
// BOARD (canvas)
// =====================================================================
const cv = $('#board'), ctx = cv.getContext('2d');
let CS = 20, SIZE = 300, DPR = 1;
const wideMQ = window.matchMedia('(min-width: 900px) and (min-aspect-ratio: 5/4)');
function resize() {
  const avail = wideMQ.matches
    ? Math.min(window.innerHeight - 150, window.innerWidth - 2 * 270 - 60, 760)
    : Math.min(window.innerWidth - 26, window.innerHeight - 330, 600);
  SIZE = Math.max(255, Math.floor(avail / 15) * 15);
  CS = SIZE / 15;
  DPR = Math.min(3, window.devicePixelRatio || 1);
  cv.width = SIZE * DPR; cv.height = SIZE * DPR;
  cv.style.width = SIZE + 'px'; cv.style.height = SIZE + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  document.documentElement.style.setProperty('--bw', SIZE + 'px');
  boardCache = null; sprites = null; lastDrawKey = '';
}
window.addEventListener('resize', resize);

function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function starPath(c, x, y, r, inner = 0.45) {
  c.beginPath();
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * inner : r; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  c.closePath();
}

let boardCache = null;
function drawBoardBase() {
  const off = document.createElement('canvas');
  off.width = SIZE * DPR; off.height = SIZE * DPR;
  const c = off.getContext('2d'); c.scale(DPR, DPR);
  const u = CS;
  // board ground
  c.fillStyle = '#e6d6b6'; c.fillRect(0, 0, SIZE, SIZE);

  // --- home bases ---
  const corners = [[0, 0], [0, 9], [9, 9], [9, 0]];
  corners.forEach(([r, col], ci) => {
    const P = pal(ci), x0 = col * u, y0 = r * u, s = 6 * u;
    let gr = c.createLinearGradient(x0, y0, x0 + s, y0 + s);
    gr.addColorStop(0, P.hi); gr.addColorStop(0.45, P.base); gr.addColorStop(1, P.lo);
    c.fillStyle = gr; c.fillRect(x0, y0, s, s);
    // subtle rangoli rings in the corner
    c.save(); c.beginPath(); c.rect(x0, y0, s, s); c.clip();
    c.strokeStyle = '#ffffff22'; c.lineWidth = Math.max(1, u * 0.05);
    for (let k = 1; k <= 4; k++) { c.beginPath(); c.arc(x0 + 3 * u, y0 + 3 * u, k * 0.95 * u + 2.6 * u, 0, 7); c.stroke(); }
    c.restore();
    // courtyard
    const cx = x0 + 0.8 * u, cy = y0 + 0.8 * u, cw = 4.4 * u;
    c.save(); c.shadowColor = '#0006'; c.shadowBlur = u * 0.4; c.shadowOffsetY = u * 0.08;
    roundRect(c, cx, cy, cw, cw, u * 0.75); c.fillStyle = '#fffaf0'; c.fill(); c.restore();
    gr = c.createRadialGradient(cx + cw * 0.4, cy + cw * 0.35, u * 0.3, cx + cw / 2, cy + cw / 2, cw * 0.75);
    gr.addColorStop(0, '#fffdf8'); gr.addColorStop(1, P.tint);
    roundRect(c, cx, cy, cw, cw, u * 0.75); c.fillStyle = gr; c.fill();
    c.lineWidth = Math.max(1, u * 0.06); c.strokeStyle = P.lo + '55'; c.stroke();
    // token wells
    for (const [br, bc] of BASE_SPOTS[ci]) {
      const wx = bc * u, wy = br * u, wr = u * 0.66;
      const g2 = c.createRadialGradient(wx, wy - wr * 0.3, wr * 0.1, wx, wy, wr);
      g2.addColorStop(0, P.base); g2.addColorStop(1, P.lo);
      c.beginPath(); c.arc(wx, wy, wr, 0, 7); c.fillStyle = g2; c.fill();
      c.beginPath(); c.arc(wx, wy + wr * 0.08, wr * 0.78, 0, 7); c.fillStyle = '#00000030'; c.fill();
      c.beginPath(); c.arc(wx, wy, wr, 0, 7); c.lineWidth = Math.max(1.5, u * 0.08); c.strokeStyle = '#ffffffcc'; c.stroke();
    }
  });

  // --- track cells ---
  const cell = (r, col, fill, fill2) => {
    const x = col * u, y = r * u, g = 0.06 * u;
    roundRect(c, x + g, y + g, u - 2 * g, u - 2 * g, u * 0.16);
    if (fill2) { const gr = c.createLinearGradient(x, y, x, y + u); gr.addColorStop(0, fill); gr.addColorStop(1, fill2); c.fillStyle = gr; } else c.fillStyle = fill;
    c.fill();
  };
  TRACK.forEach(([r, col]) => cell(r, col, '#fffdf6', '#f6ecd8'));
  HOME_COL.forEach((cells, ci) => cells.forEach(([r, col]) => cell(r, col, pal(ci).hi, pal(ci).base)));
  START.forEach((ti, ci) => { const [r, col] = TRACK[ti]; cell(r, col, pal(ci).hi, pal(ci).base); });

  // safe stars on start squares (white) and star squares (gold)
  START.forEach(i => { const [r, col] = TRACK[i]; starPath(c, (col + .5) * u, (r + .5) * u, u * .34); c.fillStyle = '#ffffffee'; c.fill(); c.lineWidth = 1; c.strokeStyle = '#0003'; c.stroke(); });
  [8, 21, 34, 47].forEach(i => {
    const [r, col] = TRACK[i], x = (col + .5) * u, y = (r + .5) * u;
    starPath(c, x, y + u * 0.03, u * .36); c.fillStyle = '#0000001a'; c.fill();
    starPath(c, x, y, u * .36); const gr = c.createLinearGradient(x, y - u * .36, x, y + u * .36); gr.addColorStop(0, '#ffe08a'); gr.addColorStop(1, '#e59a0c'); c.fillStyle = gr; c.fill();
    c.lineWidth = Math.max(1, u * 0.04); c.strokeStyle = '#a86200'; c.stroke();
  });
  // entry arrows into each home column
  COLORS.forEach((_, ci) => {
    const [r, col] = TRACK[(START[ci] + 50) % 52];
    const [hr, hc] = HOME_COL[ci][0];
    const dx = hc - col, dy = hr - r;
    const x = (col + .5) * u, y = (r + .5) * u;
    c.save(); c.translate(x, y); c.rotate(Math.atan2(dy, dx));
    c.beginPath(); c.moveTo(u * 0.34, 0); c.lineTo(-u * 0.06, -u * 0.3); c.lineTo(-u * 0.06, -u * 0.12); c.lineTo(-u * 0.34, -u * 0.12);
    c.lineTo(-u * 0.34, u * 0.12); c.lineTo(-u * 0.06, u * 0.12); c.lineTo(-u * 0.06, u * 0.3); c.closePath();
    c.fillStyle = pal(ci).base; c.fill(); c.lineWidth = 1; c.strokeStyle = pal(ci).lo; c.stroke();
    c.restore();
  });

  // --- center finish ---
  const cx = 7.5 * u, cy = 7.5 * u, a = 6 * u, b = 9 * u;
  const tri = (pts, ci) => {
    const P = pal(ci);
    c.beginPath(); pts.forEach(([x, y]) => c.lineTo(x, y)); c.closePath();
    const mx = (pts[0][0] + pts[1][0]) / 2, my = (pts[0][1] + pts[1][1]) / 2;
    const gr = c.createLinearGradient(mx, my, cx, cy); gr.addColorStop(0, P.hi); gr.addColorStop(0.5, P.base); gr.addColorStop(1, P.lo);
    c.fillStyle = gr; c.fill(); c.lineWidth = Math.max(1.5, u * 0.07); c.strokeStyle = '#fffaf0'; c.stroke();
  };
  tri([[a, a], [a, b], [cx, cy]], 0);
  tri([[a, a], [b, a], [cx, cy]], 1);
  tri([[b, a], [b, b], [cx, cy]], 2);
  tri([[a, b], [b, b], [cx, cy]], 3);
  c.beginPath(); c.arc(cx, cy, u * 0.42, 0, 7); c.fillStyle = '#fffaf0'; c.fill();
  starPath(c, cx, cy, u * 0.3); const sg = c.createLinearGradient(cx, cy - u * .3, cx, cy + u * .3); sg.addColorStop(0, '#ffe08a'); sg.addColorStop(1, '#e59a0c'); c.fillStyle = sg; c.fill();
  // soft vignette
  const vg = c.createRadialGradient(SIZE / 2, SIZE / 2, SIZE * 0.45, SIZE / 2, SIZE / 2, SIZE * 0.75);
  vg.addColorStop(0, '#0000'); vg.addColorStop(1, '#00000026'); c.fillStyle = vg; c.fillRect(0, 0, SIZE, SIZE);
  boardCache = off;
}

// ---------- pawn sprites (drawn once per size) ----------
let sprites = null;
const SPR_W = 1.0, SPR_H = 1.42, SPR_AY = 1.12; // cell units; the pin's tip (0.5, 1.12) sits on the cell centre
// Classic Ludo "pin" token: white teardrop pin with a glossy coloured ball, standing on a coloured ground ring
function makeSprite(ci) {
  const P = pal(ci), u = CS * 1.12;
  const cnv = document.createElement('canvas');
  cnv.width = Math.ceil(SPR_W * u * DPR); cnv.height = Math.ceil(SPR_H * u * DPR);
  const c = cnv.getContext('2d'); c.scale(DPR, DPR);
  const X = v => v * u;
  const cx = X(.5), hy = X(.4), R = X(.34), tipY = X(1.1);
  // ground ring the pin stands on (token's colour)
  c.save(); c.translate(cx, X(1.12)); c.scale(1, .42);
  c.beginPath(); c.arc(0, 0, X(.3), 0, 7); c.fillStyle = '#00000055'; c.fill();
  c.beginPath(); c.arc(0, 0, X(.27), 0, 7); c.lineWidth = X(.09); c.strokeStyle = P.lo; c.stroke();
  c.beginPath(); c.arc(0, 0, X(.27), Math.PI * 1.05, Math.PI * 1.95); c.lineWidth = X(.04); c.strokeStyle = P.hi; c.stroke();
  c.restore();
  // pin body: circle on top tapering to a point at the bottom
  const a = Math.asin(R / (tipY - hy)); // tangent angle
  const pin = () => {
    c.beginPath();
    c.moveTo(cx, tipY);
    c.arc(cx, hy, R, Math.PI / 2 + a, Math.PI / 2 - a + Math.PI * 2, false);
    c.closePath();
  };
  // soft shadow
  c.save(); c.shadowColor = '#0008'; c.shadowBlur = X(.08); c.shadowOffsetY = X(.04);
  pin(); c.fillStyle = '#fff'; c.fill(); c.restore();
  // white shell with slight grey shading for depth
  pin();
  let g = c.createLinearGradient(X(.15), 0, X(.85), 0);
  g.addColorStop(0, '#ffffff'); g.addColorStop(.6, '#f1f1f6'); g.addColorStop(1, '#c9c9d6');
  c.fillStyle = g; c.fill();
  c.lineWidth = X(.035); c.strokeStyle = '#00000059'; c.stroke();
  // coloured glossy ball inside the head
  g = c.createRadialGradient(cx - X(.08), hy - X(.08), X(.02), cx, hy, X(.24));
  g.addColorStop(0, P.hi); g.addColorStop(.55, P.base); g.addColorStop(1, P.lo);
  c.beginPath(); c.arc(cx, hy, X(.235), 0, 7); c.fillStyle = g; c.fill();
  c.lineWidth = X(.025); c.strokeStyle = '#0000004d'; c.stroke();
  // shine
  c.beginPath(); c.ellipse(cx - X(.08), hy - X(.1), X(.075), X(.045), -0.6, 0, 7); c.fillStyle = '#ffffffd0'; c.fill();
  cnv.u = u;
  return cnv;
}
function drawPawn(ci, x, y, scale = 1, lift = 0) {
  if (!sprites) sprites = [0, 1, 2, 3].map(makeSprite);
  const s = sprites[ci], u = s.u * scale;
  if (lift > 0) { // shadow stays on the ground while the pin hops
    ctx.save(); ctx.globalAlpha = 0.3; ctx.beginPath(); ctx.ellipse(x, y, u * 0.28, u * 0.11, 0, 0, 7); ctx.fillStyle = '#000'; ctx.fill(); ctx.restore();
  }
  ctx.drawImage(s, x - u * 0.5, y - u * SPR_AY - lift, u * SPR_W, u * SPR_H);
}

// ---------- effects ----------
let fx = [];
function addFx(kind, x, y, color) { fx.push({ kind, x, y, color, t0: performance.now(), dur: kind === 'home' ? 900 : 650 }); }
function drawFx(now) {
  fx = fx.filter(f => now - f.t0 < f.dur);
  for (const f of fx) {
    const t = (now - f.t0) / f.dur, e = 1 - Math.pow(1 - t, 3);
    ctx.save();
    ctx.globalAlpha = 1 - t;
    ctx.beginPath(); ctx.arc(f.x, f.y, CS * (0.3 + e * (f.kind === 'home' ? 2.2 : 1.4)), 0, 7);
    ctx.lineWidth = CS * 0.14 * (1 - t) + 1; ctx.strokeStyle = f.kind === 'home' ? '#ffe08a' : '#fff'; ctx.stroke();
    const n = f.kind === 'home' ? 16 : 12;
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + (i % 2) * 0.2, d = CS * (0.4 + e * (f.kind === 'home' ? 2.4 : 1.6) * (i % 2 ? 0.75 : 1));
      const px = f.x + Math.cos(a) * d, py = f.y + Math.sin(a) * d + (f.kind === 'home' ? 0 : e * CS * 0.6);
      ctx.fillStyle = i % 3 === 0 ? '#fff' : f.color;
      if (f.kind === 'home') { starPath(ctx, px, py, CS * 0.18 * (1 - t * 0.5)); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(px, py, CS * 0.1 * (1 - t * 0.6), 0, 7); ctx.fill(); }
    }
    ctx.restore();
  }
}

// ---------- token animation ----------
function rot(x, y) { for (let k = 0; k < viewK; k++) [x, y] = [SIZE - y, x]; return [x, y]; }
const posOf = (color, p, ti) => { const [r, c] = tokenCell(color, p, ti); return rot(c * CS, r * CS); };
const ease = t => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
const FLY_MS = 480;
function displayTokens(now) {
  // progress per seat (for grouping) + free-flying overrides for animated tokens
  const g = room.game;
  const disp = g.seats.map(s => s.tokens.slice());
  const fly = {};
  if (anim) {
    const lm = anim.lm, color = g.seats[lm.seat].color;
    const el = now - anim.t0;
    const steps = lm.from < 0 ? 1 : lm.to - lm.from;
    const moveDur = steps * STEP_MS;
    if (el < moveDur) {
      const k = Math.floor(el / STEP_MS), f = (el - k * STEP_MS) / STEP_MS;
      const pA = lm.from < 0 ? -1 : lm.from + k, pB = lm.from < 0 ? 0 : lm.from + k + 1;
      const [ax, ay] = posOf(color, pA, lm.token), [bx, by] = posOf(color, pB, lm.token);
      const e = ease(f);
      fly[lm.seat + ':' + lm.token] = { x: ax + (bx - ax) * e, y: ay + (by - ay) * e, lift: Math.sin(Math.PI * f) * CS * (lm.from < 0 ? 1.1 : 0.6), s: 1 + Math.sin(Math.PI * f) * 0.12 };
      lm.captured.forEach(cp => disp[cp.seat][cp.token] = cp.from);
      if (k !== anim.lastK) { if (anim.lastK !== undefined) SFX.step(k); anim.lastK = k; }
    } else {
      if (!anim.ended) {
        anim.ended = true; SFX.step(steps);
        const [ex, ey] = posOf(color, lm.to, lm.token);
        if (lm.captured.length) { SFX.capture(); vib(120); addFx('burst', ex, ey, hexOf(color)); }
        if (lm.to === HOME) { SFX.home(); addFx('home', 7.5 * CS, 7.5 * CS, hexOf(color)); }
      }
      const t = (el - moveDur) / FLY_MS;
      if (t < 1) lm.captured.forEach(cp => {
        const oc = g.seats[cp.seat].color;
        const [ax, ay] = posOf(oc, cp.from, cp.token), [bx, by] = posOf(oc, -1, cp.token);
        const e = ease(t);
        fly[cp.seat + ':' + cp.token] = { x: ax + (bx - ax) * e, y: ay + (by - ay) * e, lift: Math.sin(Math.PI * t) * CS * 2.2, s: 1 + Math.sin(Math.PI * t) * 0.3 };
      });
      if (el > moveDur + (lm.captured.length ? FLY_MS + 150 : 250)) anim = null;
    }
  }
  return { disp, fly };
}

let hitTargets = [], lastDrawKey = '';
function draw(now) {
  requestAnimationFrame(draw);
  if (!room || !room.game || !$('#game').classList.contains('active')) return;
  const g = room.game;
  const myMoves = (isMyTurn() && g.rolled && !anim) ? legalMoves(g) : [];
  // nothing moving → skip redrawing (saves battery on cheap phones)
  const key = room.seq + ':' + SIZE + ':' + room.code;
  if (!anim && !myMoves.length && !fx.length && key === lastDrawKey) return;
  lastDrawKey = key;
  if (!boardCache) drawBoardBase();
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.save(); ctx.translate(SIZE / 2, SIZE / 2); ctx.rotate(viewK * Math.PI / 2); ctx.drawImage(boardCache, -SIZE / 2, -SIZE / 2, SIZE, SIZE); ctx.restore();

  const { disp, fly } = displayTokens(now);
  const groups = {};
  const items = [];
  g.seats.forEach((s, si) => disp[si].forEach((p, ti) => {
    const f = fly[si + ':' + ti];
    const [r, c] = tokenCell(s.color, p, ti);
    const key = p < 0 ? `b${si}${ti}` : p >= HOME ? `h${si}` : `${r},${c}`;
    if (!f) (groups[key] = groups[key] || []).push(items.length);
    items.push({ si, ti, p, r, c, color: s.color, key, f });
  }));
  hitTargets = [];
  for (const it of items) {
    [it.x, it.y] = rot(it.c * CS, it.r * CS); it.s = 1; it.lift = 0;
    if (it.f) { it.x = it.f.x; it.y = it.f.y; it.s = it.f.s; it.lift = it.f.lift; continue; }
    const grp = groups[it.key];
    if (grp.length > 1) {
      const k = grp.indexOf(items.indexOf(it)), n = grp.length;
      const spread = CS * (n > 2 ? 0.26 : 0.22);
      it.x += (k - (n - 1) / 2) * spread * (it.p >= HOME ? 1.2 : 1); it.s = n > 2 ? 0.66 : 0.8;
    }
    if (it.p >= HOME) it.s *= 0.85;
    it.movable = it.si === g.turn && myMoves.includes(it.ti);
  }
  // draw order: back to front, movable and flying tokens on top
  const ord = items.slice().sort((a, b) => ((a.movable ? 1 : 0) + (a.f ? 2 : 0) - (b.movable ? 1 : 0) - (b.f ? 2 : 0)) || (a.y - b.y));
  const pulse = (Math.sin(now / 170) + 1) / 2;
  for (const it of ord) if (it.movable) { // glowing ground ring under movable tokens
    const rx = CS * (0.5 + pulse * 0.12) * Math.max(it.s, 0.8), ry = rx * 0.55, gy = it.y + CS * 0.16 * it.s;
    ctx.save();
    ctx.beginPath(); ctx.ellipse(it.x, gy, rx * 1.25, ry * 1.25, 0, 0, 7); ctx.fillStyle = `rgba(255,194,61,${0.25 + pulse * 0.25})`; ctx.fill();
    ctx.beginPath(); ctx.ellipse(it.x, gy, rx, ry, 0, 0, 7); ctx.lineWidth = Math.max(3, CS * 0.13); ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.beginPath(); ctx.ellipse(it.x, gy, rx, ry, 0, 0, 7); ctx.lineWidth = Math.max(1.5, CS * 0.06); ctx.strokeStyle = '#ffb21c'; ctx.stroke();
    ctx.restore();
    hitTargets.push({ x: it.x, y: it.y - CS * 0.45 * it.s, r: Math.max(CS * 0.9, 20), ti: it.ti });
  }
  for (const it of ord) drawPawn(it.color, it.x, it.y, it.s, it.lift + (it.movable ? pulse * CS * 0.08 : 0));
  for (const it of ord) if (it.movable) { // bouncing pointer above movable tokens
    const ty = it.y - CS * (1.3 * Math.max(it.s, 0.8) + 0.05) - pulse * CS * 0.16;
    const w = CS * 0.3;
    const ty2 = Math.max(ty, w * 1.05 + 3);
    ctx.beginPath(); ctx.moveTo(it.x - w, ty2 - w * 1.05); ctx.lineTo(it.x + w, ty2 - w * 1.05); ctx.lineTo(it.x, ty2); ctx.closePath();
    ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = '#3b1d00'; ctx.stroke(); ctx.fillStyle = '#ffd34d'; ctx.fill();
  }
  drawFx(now);
}
requestAnimationFrame(draw);

cv.addEventListener('pointerdown', e => {
  if (!hitTargets.length) return;
  const rc = cv.getBoundingClientRect();
  const x = e.clientX - rc.left, y = e.clientY - rc.top;
  let best = null, bd = 1e9;
  for (const h of hitTargets) { const d = Math.hypot(h.x - x, h.y - y); if (d < h.r && d < bd) { bd = d; best = h; } }
  if (best) { hitTargets = []; SFX.tap(); send({ type: 'move', token: best.ti }); }
});

// =====================================================================
// WIRING
// =====================================================================
$('#btnCreate').onclick = () => { myName(); startOnline(makeCode(), true); };
$('#btnJoin').onclick = () => {
  myName();
  const code = $('#codeInput').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 5) return toast('Enter the 5-letter room code');
  startOnline(code, false);
};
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
  modal(`<h2>Menu</h2>
    <div class="menu-row"><b>Sound</b><button class="switch ${soundOn ? 'on' : ''}" id="mSound" aria-label="Sound"></button></div>
    <button class="btn" id="mFair">${icon('dice')}How are the dice fair?</button>
    <button class="btn ghost" id="mLeave">Leave game</button>`);
  $('#mSound').onclick = e => { soundOn = !soundOn; localStorage.setItem('ludo_sound', soundOn ? 'on' : 'off'); e.currentTarget.classList.toggle('on', soundOn); if (soundOn) SFX.tap(); };
  $('#mFair').onclick = showFair;
  $('#mLeave').onclick = () => { $('#modal').classList.add('hidden'); leave(); };
};

function refreshResume() {
  const btn = $('#btnResume');
  btn.classList.add('hidden');
  try {
    localStorage.removeItem('ludo_host'); // old version's data
    const c = JSON.parse(localStorage.getItem('ludo_last') || 'null');
    if (c && Date.now() - c.t < 6 * 3600e3) {
      btn.innerHTML = `${icon('redo')}Rejoin room ${esc(c.code)}`; btn.classList.remove('hidden');
      btn.onclick = () => { myName(); startOnline(c.code, false); };
    }
  } catch { }
}
refreshResume();
const qRoom = new URLSearchParams(location.search).get('room');
if (qRoom) $('#codeInput').value = qRoom.toUpperCase();

// Expose for testing
window.__ludo = { get room() { return room; }, send, get S() { return S; }, get hitTargets() { return hitTargets; }, showResults, confetti };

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
  if (room && room.game) { const s = room.game.seats.find(s => s.pid === pid); if (s) return hexOf(s.color); }
  if (room) { const i = room.players.findIndex(p => p.pid === pid); if (i >= 0) return lobbyHex(room.players, i); }
  return '#8a7fc0';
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
  el.innerHTML = list.length ? list.map(m => {
    const col = colorOfPid(m.pid), me = m.pid === myPid;
    return `<div class="msg ${me ? 'me' : ''}">${avatarHTML(m.name, col, false)}<div class="bub"><b style="color:${col}">${esc(me ? 'You' : m.name)}</b>${esc(m.text)}</div></div>`;
  }).join('') : '<p class="chat-empty">No messages yet.<br>Say hi, or tap a quick message below.</p>';
  if (atBottom || fresh.some(m => m.pid === myPid)) el.scrollTop = el.scrollHeight;
  const chatOpen = !$('#chat').classList.contains('hidden');
  for (const m of fresh) {
    if (m.pid === myPid) continue;
    if (!chatOpen) { unread++; bubble(m); }
    SFX.chat();
  }
  updateBadges();
}
let bubbleT;
function bubble(m) {
  const b = $('#chatBubble');
  const col = colorOfPid(m.pid);
  b.innerHTML = `${avatarHTML(m.name, col, false)}<span><b style="color:${col}">${esc(m.name)}:</b> ${esc(m.text)}</span>`;
  b.classList.add('show'); clearTimeout(bubbleT); bubbleT = setTimeout(() => b.classList.remove('show'), 3500);
}
$('#chatBubble').onclick = openChat;
