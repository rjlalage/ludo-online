// Ludo rules engine — pure logic, no UI, no network.
// Colors in clockwise turn order.
export const COLORS = ['green', 'yellow', 'blue', 'red'];
export const COLOR_HEX = { green: '#16a34a', yellow: '#eab308', blue: '#2563eb', red: '#dc2626' };
export const START = [0, 13, 26, 39];               // main-track index where each color enters
export const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]); // start squares + star squares
export const HOME = 56;                              // progress value when a token is finished
// progress: -1 = in base, 0..50 = main track, 51..55 = home column, 56 = home

// 52 main-track cells [row, col] on a 15x15 grid, clockwise
export const TRACK = (() => {
  const t = [];
  for (let c = 1; c <= 5; c++) t.push([6, c]);
  for (let r = 5; r >= 0; r--) t.push([r, 6]);
  t.push([0, 7], [0, 8]);
  for (let r = 1; r <= 5; r++) t.push([r, 8]);
  for (let c = 9; c <= 14; c++) t.push([6, c]);
  t.push([7, 14], [8, 14]);
  for (let c = 13; c >= 9; c--) t.push([8, c]);
  for (let r = 9; r <= 14; r++) t.push([r, 8]);
  t.push([14, 7], [14, 6]);
  for (let r = 13; r >= 9; r--) t.push([r, 6]);
  for (let c = 5; c >= 0; c--) t.push([8, c]);
  t.push([7, 0], [6, 0]);
  return t;
})();

export const HOME_COL = [
  [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],       // green
  [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],       // yellow
  [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],   // blue
  [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],   // red
];
export const BASE_SPOTS = [
  [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]],
  [[1.5, 10.5], [1.5, 12.5], [3.5, 10.5], [3.5, 12.5]],
  [[10.5, 10.5], [10.5, 12.5], [12.5, 10.5], [12.5, 12.5]],
  [[10.5, 1.5], [10.5, 3.5], [12.5, 1.5], [12.5, 3.5]],
];
export const CENTER_SPOT = [[7, 6.25], [6.25, 7], [7, 7.75], [7.75, 7]];

export const trackIndex = (ci, p) => (START[ci] + p) % 52;

// Grid position (row, col center) of a token
export function tokenCell(ci, p, ti) {
  if (p < 0) return BASE_SPOTS[ci][ti];
  if (p >= HOME) return CENTER_SPOT[ci];
  if (p > 50) { const [r, c] = HOME_COL[ci][p - 51]; return [r + 0.5, c + 0.5]; }
  const [r, c] = TRACK[trackIndex(ci, p)];
  return [r + 0.5, c + 0.5];
}

// ---------- FAIR DICE ----------
// Uses the cryptographically secure random generator with rejection sampling,
// so every face 1-6 has exactly the same 1/6 chance. No player, position or
// "what you need" is ever looked at. There is no rigging code anywhere.
export function fairDie() {
  const buf = new Uint8Array(1);
  const c = globalThis.crypto;
  while (true) {
    c.getRandomValues(buf);
    if (buf[0] < 252) return (buf[0] % 6) + 1; // 252 = 6*42, reject 252..255 to avoid bias
  }
}

export function newGame(players) {
  // players: [{pid, name, bot}] length 2..4
  const n = players.length;
  const colorIdx = n === 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3];
  return {
    phase: 'playing',
    seats: players.map((p, i) => ({ ...p, color: colorIdx[i], tokens: [-1, -1, -1, -1], finished: false })),
    turn: 0,            // index into seats
    dice: null,         // last rolled value
    rolled: false,      // has current player rolled and must move?
    sixes: 0,           // consecutive sixes this turn
    ranking: [],        // seat indices in finishing order
    lastMove: null,
    log: [],
    stats: players.map(() => [0, 0, 0, 0, 0, 0]),
    moveNo: 0,
  };
}

export function legalMoves(g, seatIdx = g.turn, d = g.dice) {
  const s = g.seats[seatIdx];
  const res = [];
  s.tokens.forEach((p, ti) => {
    if (p === HOME) return;
    if (p < 0) { if (d === 6) res.push(ti); return; }
    if (p + d <= HOME) res.push(ti);
  });
  return res;
}

function nextTurn(g) {
  g.sixes = 0;
  let t = g.turn;
  for (let k = 0; k < g.seats.length; k++) {
    t = (t + 1) % g.seats.length;
    if (!g.seats[t].finished) { g.turn = t; break; }
  }
  g.rolled = false;
}

function checkEnd(g) {
  const left = g.seats.filter(s => !s.finished);
  if (left.length <= 1) {
    if (left.length === 1) g.ranking.push(g.seats.indexOf(left[0]));
    left.forEach(s => (s.finished = true));
    g.phase = 'over';
    return true;
  }
  return false;
}

// Apply a dice roll for the current player. Returns description.
export function applyRoll(g, value) {
  g.dice = value;
  g.rollNo = (g.rollNo || 0) + 1;
  g.rollSeat = g.turn;
  g.stats[g.turn][value - 1]++;
  g.lastMove = null;
  const name = g.seats[g.turn].name;
  if (value === 6) g.sixes++; else g.sixes = 0;
  if (g.sixes === 3) {
    g.log.push(`${name} rolled three 6s — turn lost`);
    g.rolled = false;
    nextTurn(g);
    g.lastRollSkipped = true;
    return;
  }
  const moves = legalMoves(g);
  if (moves.length === 0) {
    g.log.push(`${name} rolled ${value} — no move`);
    if (value !== 6) nextTurn(g); else g.rolled = false;
    g.lastRollSkipped = true;
    return;
  }
  g.lastRollSkipped = false;
  g.rolled = true;
}

export function applyMove(g, ti) {
  const seat = g.seats[g.turn];
  const ci = seat.color;
  const from = seat.tokens[ti];
  const to = from < 0 ? 0 : from + g.dice;
  seat.tokens[ti] = to;
  const captured = [];
  if (to <= 50) {
    const idx = trackIndex(ci, to);
    if (!SAFE.has(idx)) {
      g.seats.forEach((o, si) => {
        if (si === g.turn) return;
        o.tokens.forEach((op, oti) => {
          if (op >= 0 && op <= 50 && trackIndex(o.color, op) === idx) {
            o.tokens[oti] = -1;
            captured.push({ seat: si, token: oti, from: op });
          }
        });
      });
    }
  }
  g.moveNo++;
  g.lastMove = { seat: g.turn, token: ti, from, to, captured, n: g.moveNo };
  let bonus = g.dice === 6;
  if (captured.length) { bonus = true; g.log.push(`${seat.name} captured ${captured.map(c => g.seats[c.seat].name).join(', ')}!`); }
  if (to === HOME) {
    bonus = true;
    if (seat.tokens.every(p => p === HOME)) {
      seat.finished = true;
      g.ranking.push(g.turn);
      g.log.push(`${seat.name} finished #${g.ranking.length}!`);
      if (checkEnd(g)) return;
      nextTurn(g);
      return;
    }
  }
  g.rolled = false;
  if (!bonus) nextTurn(g);
}

// Simple but decent bot: capture > finish > escape danger > leave base > advance furthest
export function botChoose(g) {
  const moves = legalMoves(g);
  if (moves.length <= 1) return moves[0];
  const seat = g.seats[g.turn];
  const ci = seat.color;
  const occupiedByOpp = idx => g.seats.some((o, si) => si !== g.turn && o.tokens.some(op => op >= 0 && op <= 50 && trackIndex(o.color, op) === idx));
  const danger = idx => {
    if (SAFE.has(idx)) return false;
    return g.seats.some((o, si) => si !== g.turn && o.tokens.some(op => {
      if (op < 0 || op > 50) return false;
      const oi = trackIndex(o.color, op);
      const dist = (idx - oi + 52) % 52;
      return dist >= 1 && dist <= 6;
    }));
  };
  let best = moves[0], bestScore = -1e9;
  for (const ti of moves) {
    const from = seat.tokens[ti];
    const to = from < 0 ? 0 : from + g.dice;
    let s = 0;
    if (to === HOME) s += 80;
    if (from < 0) s += 50;
    if (to <= 50) {
      const idx = trackIndex(ci, to);
      if (!SAFE.has(idx) && occupiedByOpp(idx)) s += 100;
      if (SAFE.has(idx)) s += 15;
      if (danger(idx)) s -= 30;
    } else s += 25;
    if (from >= 0 && from <= 50 && danger(trackIndex(ci, from))) s += 35;
    s += to * 0.3;
    s += Math.random() * 2;
    if (s > bestScore) { bestScore = s; best = ti; }
  }
  return best;
}
