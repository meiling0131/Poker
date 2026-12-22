// What the bots know of the game: small networks taught by the billions of hands the bots played against themselves
// (tools/bots). A seat looks at a decision the way the training did — position, what has happened before the flop, the
// kind of pot, the board, its own hand, the price — and gets back how often to take each of five actions and what each
// is worth. The classes here and in tools/bots/policy.h are the same (tests/strategy.test.js plays hands of the
// training through both). Everything is in big blinds, and everything is public except the seat's own two cards.
import { rankOf, suitOf, valueOf } from './cards.js';
import { BB } from './settings.js';
import { S } from './state.js';
import { NETS } from './strategy-net.js';
import { canAct, canRaise, maxRaiseTo, potTotal } from './table.js';

const EPS = 1e-4;

// ---- how good a hand is ----
// Ranks as bits, one set per suit, as cards.js keeps them.
const suits = cards => {
  const m = [0, 0, 0, 0];
  for (const c of cards) m[suitOf(c)] |= 1 << (c % 13);
  return m;
};
const DECK = new Uint8Array(52);
// the share of all other hands this one beats on a full board (a tie is half); on a flop or a turn, as it stands
export function strengthNow(hole, board, x = -1, y = -1) {
  const [b0, b1, b2, b3] = suits(x < 0 ? board : y < 0 ? [...board, x] : [...board, x, y]),
    h = suits(hole),
    m = [b0 | h[0], b1 | h[1], b2 | h[2], b3 | h[3]],
    mine = valueOf(m[0], m[1], m[2], m[3]);
  let n = 0,
    won = 0;
  for (let c = 0; c < 52; c++) if (!((m[(c / 13) | 0] >> (c % 13)) & 1)) DECK[n++] = c;
  for (let i = 1; i < n; i++) {
    const s = (DECK[i] / 13) | 0,
      r = 1 << (DECK[i] % 13),
      m0 = s === 0 ? b0 | r : b0,
      m1 = s === 1 ? b1 | r : b1,
      m2 = s === 2 ? b2 | r : b2,
      m3 = s === 3 ? b3 | r : b3;
    for (let j = 0; j < i; j++) {
      const t = (DECK[j] / 13) | 0,
        q = 1 << (DECK[j] % 13),
        v =
          t === 0
            ? valueOf(m0 | q, m1, m2, m3)
            : t === 1
              ? valueOf(m0, m1 | q, m2, m3)
              : t === 2
                ? valueOf(m0, m1, m2 | q, m3)
                : valueOf(m0, m1, m2, m3 | q);
      won += v < mine ? 2 : v === mine ? 1 : 0;
    }
  }
  return won / (n * (n - 1));
}
// The same on the river still to come, on average: over every river on the turn, over 98 run-outs on the flop (each
// other card, in order, with the ones 7 and 23 places on: close to the average over all 1,081, in a tenth of the time)
const STEPS = [7, 23];
export function strengthLater(hole, board) {
  if (board.length === 5) return strengthNow(hole, board);
  let sum = 0,
    n = 0;
  if (board.length === 4) {
    for (let c = 0; c < 52; c++) {
      if (hole.includes(c) || board.includes(c)) continue;
      sum += strengthNow(hole, board, c);
      n++;
    }
    return sum / n;
  }
  // suits in the order of what the flop has of them, so that flops alike up to their suits use the same run-outs
  const m = suits(board),
    order = [0, 1, 2, 3].sort((x, y) => m[y] - m[x] || x - y),
    same = c => order.indexOf(suitOf(c)) * 13 + (c % 13),
    h = hole.map(same),
    b = board.map(same),
    rest = [];
  for (let c = 0; c < 52; c++) if (!b.includes(c)) rest.push(c);
  for (const step of STEPS)
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k],
        y = rest[(k + step) % rest.length];
      if (h.includes(x) || h.includes(y)) continue;
      sum += strengthNow(h, b, x, y);
      n++;
    }
  return sum / n;
}

// ---- classes: the board, the hand on it, a starting hand ----
const bits = m => {
  let n = 0;
  for (; m; m &= m - 1) n++;
  return n;
};
const low = m => (m << 1) | (m >> 12); // the ace counts below the two as well
const together = m => Math.max(...Array.from({ length: 10 }, (_, lo) => bits((low(m) >> lo) & 31))); // of five ranks in a row, how many are there
// ten kinds of board on each street: paired, one suit, connected, by its highest card
export function boardKind(board) {
  const m = suits(board),
    ranks = m[0] | m[1] | m[2] | m[3],
    suited = Math.max(...m.map(bits)),
    high = 31 - Math.clz32(ranks), // 12 = ace
    run = together(ranks),
    paired = bits(ranks) < board.length;
  const byHigh = first => (high >= 11 ? first : high >= 8 ? first + 1 : first + 2);
  if (board.length === 3) {
    if (paired) return high >= 8 ? 0 : 1;
    if (suited === 3) return 2;
    if (run >= 3) return suited === 2 ? 3 : 4;
    return suited === 2 ? (high >= 11 ? 5 : 6) : byHigh(7);
  }
  if (board.length === 4) {
    if (suited === 4) return 2;
    if (paired) return suited >= 3 ? 1 : 0;
    if (suited === 3) return 3;
    if (run >= 4) return 4;
    return run === 3 ? (high >= 11 ? 5 : 6) : byHigh(7);
  }
  if (suited >= 4) return 2;
  if (paired) return suited >= 3 ? 1 : 0;
  if (run >= 4) return suited === 3 ? 5 : 4;
  if (suited === 3) return 3;
  return run === 3 ? (high >= 11 ? 6 : 7) : high >= 11 ? 8 : 9;
}
// flush draws (nut: with the best card of the suit that is not on the board) and straight draws
export function draws(hole, board) {
  const on = suits(board),
    all = suits([...board, ...hole]),
    d = { flush: false, nut: false, open: false, gutshot: false };
  for (let s = 0; s < 4; s++) {
    const mine = all[s] & ~on[s];
    if (!mine || bits(all[s]) !== 4) continue;
    d.flush = true;
    if (Math.clz32(mine) === Math.clz32(8191 & ~on[s])) d.nut = true;
  }
  const w = low(all[0] | all[1] | all[2] | all[3]);
  for (let lo = 0; lo <= 9; lo++) {
    const five = (w >> lo) & 31;
    if (bits(five) !== 4) continue;
    if ((!(five & 1) && lo <= 8) || (!(five & 16) && lo >= 1)) d.open = true;
    else d.gutshot = true;
  }
  return d;
}
const LATER = [0.25, 0.33, 0.4, 0.47, 0.54, 0.61, 0.68, 0.75, 0.82, 0.88, 0.94],
  RIVER = [0.1, 0.2, 0.3, 0.4, 0.48, 0.55, 0.62, 0.68, 0.74, 0.79, 0.835, 0.87, 0.9, 0.925, 0.945, 0.963, 0.978, 0.989, 0.996]; // prettier-ignore
const bin = (x, edges) => {
  let k = 0;
  while (k < edges.length && x > edges[k]) k++;
  return k;
};
// 48 kinds of hand: before the river by its strength to come and what it draws to, on the river by its strength and
// whether it holds an ace or king of a suit with three on the board
function handKind(hole, board, now, later) {
  const m = suits(board);
  if (board.length === 5) {
    const mine = suits(hole),
      blocks = hole.some(c => {
        const s = suitOf(c);
        return c % 13 >= 11 && bits(m[s]) >= 3 && bits(m[s]) + bits(mine[s]) < 5;
      });
    return bin(now, RIVER) * 2 + (blocks ? 1 : 0);
  }
  const d = draws(hole, board),
    ranks = m[0] | m[1] | m[2] | m[3],
    paired = rankOf(hole[0]) === rankOf(hole[1]) || hole.some(c => (ranks >> (c % 13)) & 1);
  const kind = d.nut || (d.flush && (d.open || d.gutshot)) ? 3 : d.flush || d.open ? 2 : paired ? 1 : 0;
  return bin(later, LATER) * 4 + kind;
}
// the 169 starting hands as a square: pairs on the diagonal, suited above it, the rest below
function startKind([a, b]) {
  const x = Math.max(a % 13, b % 13),
    y = Math.min(a % 13, b % 13);
  return x === y || suitOf(a) === suitOf(b) ? x * 13 + y : y * 13 + x;
}
// how high a starting hand stands among all 1,326: 0 the best, 1 the worst
const PLACE = new Float64Array(169);
{
  const all = [];
  for (let k = 0; k < 169; k++) {
    const row = (k / 13) | 0,
      col = k % 13,
      hi = Math.max(row, col) + 2,
      lo = Math.min(row, col) + 2,
      gap = hi - lo,
      s =
        hi === lo
          ? 0.5 + (hi - 2) * 0.041
          : (hi + lo - 4) / 30 +
            (row > col ? 0.07 : 0) +
            (gap === 1 ? 0.045 : 0) -
            Math.max(0, gap - 2) * 0.025;
    all.push({
      k,
      s: Math.min(hi === lo ? 0.99 : 0.95, Math.max(0.05, s)),
      n: hi === lo ? 6 : row > col ? 4 : 12,
    });
  }
  let seen = 0;
  for (const { k, n } of all.sort((x, y) => y.s - x.s || x.k - y.k)) {
    PLACE[k] = (seen + n / 2) / 1326;
    seen += n;
  }
}
export const startPlace = hole => PLACE[startKind(hole)];
// the starting hand that stands nearest to a place
export function handAt(place) {
  let k = 0;
  for (let j = 1; j < 169; j++) if (Math.abs(PLACE[j] - place) < Math.abs(PLACE[k] - place)) k = j;
  const row = (k / 13) | 0,
    col = k % 13;
  return row > col ? [row, col] : [col, 13 + row]; // of one suit, or not
}

// ---- what a seat sees ----
const inHand = p => p.inHand && !p.folded;
const order = i => (i - S.dealer - 1 + S.seats.length) % S.seats.length; // who acts first after the flop: 0
// where a seat is before the flop: 0 the button, 1–4 seats before it, 5 and 6 the blinds, 7 the small blind heads up.
// With a straddle (抓位) whoever put it in acts last, as the big blind does otherwise, and both blinds are small ones.
function seatKind(i) {
  if (i === (S.strPos >= 0 ? S.strPos : S.bbPos)) return 6;
  if (i === S.sbPos || i === S.bbPos) return S.seats.filter(p => p.inHand).length === 2 ? 7 : 5;
  let d = 0;
  for (let k = i; k !== S.dealer; k = (k + 1) % S.seats.length) if (S.seats[k].inHand) d++;
  return Math.min(4, d);
}
const GROUP = [2, 1, 1, 0, 0, 3, 4, 3]; // a raiser's seat, more roughly: early, middle, button, small blind, big blind
// Everything the training looks at. kindOf(p): how a player plays, as the table has seen it (0 like anyone, 1 calls too
// much, 2 tight and timid, 3 bets everything, 4 loose and aggressive). prize: what winning the pot is worth to this seat
// beside the chips in it.
export function look(i, hole, kindOf, prize = 0) {
  const p = S.seats[i],
    street = S.board.length ? S.board.length - 2 : 0, // 0 before the flop, then 1, 2, 3
    acts = s => S.seats.flatMap(q => (q.hist || []).filter(a => a.s === s)),
    raises = acts => acts.filter(a => a.t === 'raise').length,
    here = acts(S.board.length),
    before = acts(0),
    others = S.seats.filter((q, k) => k !== i && inHand(q)),
    you = others.find(q => q.kind === 'human'),
    leader = S.curAgg ?? -1,
    led = S.raises > (street ? 0 : 1) && leader >= 0;
  const c = {
    i,
    p,
    hole,
    street,
    seat: seatKind(i),
    led: led ? leader : -1,
    kind: led
      ? leader === i
        ? 0
        : kindOf(S.seats[leader])
      : you
        ? kindOf(you)
        : others.length === 1
          ? kindOf(others[0])
          : 0,
    raises: S.raises || 0,
    limpers: before.filter(a => a.t === 'call' && a.r <= 1).length,
    callers: here.filter(a => a.t === 'call' && a.r === S.raises && (street || a.r > 1)).length,
    cur: S.currentBet / BB,
    bet: p.bet / BB,
    stack: p.stack / BB,
    pot: potTotal() / BB,
    prize: prize / BB,
    others: others.length,
    cover: Math.max(0, ...others.map(q => (q.bet + q.stack) / BB)),
    price: Math.max(1, ...before.filter(a => a.t === 'raise').map(a => a.to / BB)), // what the flop cost
    flopBets: raises(acts(3)),
    entered: !!p.vp,
    raised: (p.hist || []).some(a => a.s === 0 && a.t === 'raise'),
    canRaise: canRaise(p),
    most: maxRaiseTo(p) / BB,
    least: (S.currentBet + S.minRaise) / BB,
  };
  c.toCall = Math.max(0, c.cur - c.bet);
  c.pay = Math.min(c.toCall, c.stack);
  c.odds = c.pay > EPS ? c.pay / (c.pot + c.pay) : 0;
  if (street) after(c);
  return c;
}
// after the flop
function after(c) {
  const { i, p } = c,
    me = order(i),
    others = S.seats.map((q, k) => ({ q, k })).filter(({ q, k }) => k !== i && canAct(q)),
    first = others.some(({ k }) => order(k) < me),
    last = others.some(({ k }) => order(k) > me),
    opp = Math.max(0, ...others.map(({ q }) => (q.bet + q.stack) / BB)),
    a = S.prevAgg ?? -1,
    behind = Math.min(c.stack - c.pay, Math.max(0, opp - Math.max(c.cur, c.bet))),
    mine = p.total / BB + c.pay; // each pot is won up to this much from everyone
  c.last = !last;
  c.place = !last ? 2 : !first ? 0 : 1; // the last to act, the first, in between
  c.role = a < 0 || !inHand(S.seats[a]) ? 0 : a === i ? 1 : order(a) > me ? 2 : 3; // who led the street before: nobody, me, someone still to act, someone who has acted
  c.pot0 = c.price <= 1.05 ? 0 : c.price <= 6.5 ? 1 : c.price <= 16 ? 2 : 3;
  // a prize counts like chips in the pot
  const pot = c.pot + c.prize,
    share = S.seats.reduce((s, q) => s + Math.min(q.total / BB, mine), c.prize);
  c.odds = c.pay > EPS ? c.pay / (share + c.pay) : 0;
  c.size = c.pay > EPS ? c.pay / Math.max(0.01, pot - c.pay) : 0; // the bet faced, as a share of the pot before it
  c.spr = behind / Math.max(0.01, pot + c.pay); // the stacks still to play for, in pots
  c.final = c.pay > EPS && behind <= EPS; // calling ends the betting
  c.past =
    c.street === 1
      ? c.callers > 0
      : c.street === 2 && !c.flopBets
        ? S.pfAgg === i // the flop was checked round: was it mine to bet?
        : c.flopBets >= (c.street === 2 ? 2 : 1); // the turn: a raise on the flop; the river: a bet on it
  c.board = boardKind(S.board);
  c.now = strengthNow(c.hole, S.board);
  c.later = c.street < 3 ? strengthLater(c.hole, S.board) : c.now;
}

// ---- the five actions ----
// How a style plays after the flop (config.js, temper): the fierce ones bet larger than the others
const FIERCE = 1,
  CALM = 2;
// 0 fold or check, 1 call (or the smallest bet), 2 and 3 bets and raises, 4 all in; `to`: the bet it makes, null when
// it is not one of the choices here. Before the flop a style has its own first raise, usual and large, and most never
// just call the blind (config.js, limps).
export function choices(c, style) {
  const facing = c.toCall > EPS,
    to = [facing ? c.bet : c.cur, null, null, null, null];
  if (facing) to[1] = Math.min(c.cur, c.bet + c.stack);
  if (!c.canRaise) return to;
  if (!c.street && c.raises <= 1 && c.seat < 5 && facing && !style.limps) to[1] = null;
  let all = false;
  const add = (k, x, room) => {
    if (x < room) to[k] = Math.max(x, c.least);
    else all = true;
  };
  if (!c.street) {
    const room = 0.55 * c.most,
      extra = c.callers * c.cur,
      last = c.led >= 0 && order(c.i) > order(c.led);
    if (c.raises <= 1) {
      const first = (style.open + c.limpers) * (S.strPos >= 0 ? 1.5 : 1); // over a straddle, half as much again
      add(2, c.seat === 6 ? Math.max(4, first) : c.seat === 5 ? first + 0.5 : first, room);
      if (style.big && style.big + 1.5 * c.limpers < room) add(3, style.big + 1.5 * c.limpers, room);
      all ||= c.most <= 20;
    } else if (c.raises === 2) {
      const x = c.cur * (last ? 3 : 3.8) + extra;
      add(2, x, room);
      if (style.big && x * 1.5 < room) add(3, x * 1.5, room);
      all ||= c.most <= 40;
    } else {
      if (c.raises === 3) add(2, c.cur * 2.3 + extra, room);
      all ||= c.raises > 3 || c.most <= 8 * c.cur;
    }
  } else {
    const behind = c.most - Math.max(c.cur, c.bet),
      pot = c.pot + c.toCall;
    const bet = (k, x) => (x < 0.6 * behind ? (to[k] = c.cur + x) : (all = true));
    if (!facing) {
      const size = style.temper === FIERCE ? 1.25 * pot : pot;
      bet(1, Math.max(1, 0.33 * size));
      bet(2, Math.max(1, 0.75 * size));
      if (c.others < 3 || c.street > 1) bet(3, Math.max(1, 1.25 * size));
      all ||= behind <= 2.2 * pot;
    } else {
      if (c.raises <= 2) {
        bet(2, Math.max(c.least - c.cur, 0.55 * pot));
        bet(3, Math.max(c.least - c.cur, 1.1 * pot));
      }
      all ||= c.raises >= 3 || behind <= 2.5 * pot;
    }
  }
  if (all) to[4] = c.most;
  return to;
}

// ---- the networks ----
// One before the flop and one for each street after it. The first layer adds up one learned row per class; a second of
// the same width follows. Weights are bytes with one scale per row (tools/bots/export.py).
const PRE = [7, 5, 8, 207, 5, 169],
  POST = [8, 4, 3, 3, 4, 12, 6, 2, 10, 48];
const bytes = text => {
  const s = atob(text),
    b = new Int8Array(s.length);
  for (let k = 0; k < s.length; k++) b[k] = s.charCodeAt(k);
  return b;
};
const nets = NETS.map(({ width, rows, plain, scales, weights }) => {
  const raw = bytes(weights),
    sc = new Float32Array(bytes(scales).buffer);
  let at = 0,
    row = 0;
  const layer = (n, w) => {
    const m = new Float32Array(n * w);
    for (let r = 0; r < n; r++, row++) for (let k = 0; k < w; k++, at++) m[r * w + k] = raw[at] * sc[row];
    return m;
  };
  return { width, plain, classes: layer(rows, width), first: layer(width, plain + 1), second: layer(width, width + 1), out: layer(10, width + 1) }; // prettier-ignore
});
const A = new Float32Array(256),
  B = new Float32Array(256);
// classes: one index per class; plain: the numbers that go in as they are. Out: five scores, then five values.
function run(net, sizes, classes, plain) {
  const { width: w, plain: n, first, second, out } = net;
  for (let j = 0; j < w; j++) A[j] = first[j * (n + 1) + n];
  let at = 0;
  for (let k = 0; k < sizes.length; k++) {
    const o = (at + classes[k]) * w;
    for (let j = 0; j < w; j++) A[j] += net.classes[o + j];
    at += sizes[k];
  }
  for (let j = 0; j < w; j++) {
    const o = j * (n + 1);
    let v = A[j];
    for (let k = 0; k < n; k++) v += first[o + k] * plain[k];
    A[j] = v > 0 ? v : 0;
  }
  const layer = (m, from, size, to, rows) => {
    for (let j = 0; j < rows; j++) {
      const o = j * (size + 1);
      let v = m[o + size];
      for (let k = 0; k < size; k++) v += m[o + k] * from[k];
      to[j] = v;
    }
    return to;
  };
  layer(second, A, w, B, w);
  for (let j = 0; j < w; j++) if (B[j] < 0) B[j] = 0;
  return layer(out, B, w, new Float32Array(10), 10);
}
// how near x is to each mark, straight lines between them
const NOW = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.94, 0.98, 1],
  START = [0, 0.02, 0.05, 0.09, 0.14, 0.2, 0.28, 0.38, 0.5, 0.7, 1];
function near(x, marks) {
  const n = marks.length - 1;
  x = Math.min(marks[n], Math.max(marks[0], x));
  return marks.map((m, k) => {
    const lo = k ? marks[k - 1] : m - 1,
      hi = k < n ? marks[k + 1] : m + 1;
    return Math.max(0, Math.min((x - lo) / (m - lo), (hi - x) / (hi - m)));
  });
}
const log2 = Math.log2;
export function classesOf(c, style) {
  const step = (x, ...edges) => bin(x, edges);
  if (!c.street) {
    const { cur, raises } = c,
      few = Math.min(c.callers, 2),
      last = c.led >= 0 && order(c.i) > order(c.led);
    let k; // what has happened before it
    if (raises <= 1) k = Math.min(c.limpers, 2);
    else if (raises === 2)
      k =
        3 + ((GROUP[seatKind(c.led)] * 5 + step(cur, 3.3, 6.5, 16, 30)) * 3 + few) * 2 + (c.entered ? 1 : 0);
    else if (raises === 3)
      k =
        153 +
        (((c.raised ? 2 : c.entered ? 1 : 0) * 4 + step(cur, 10, 25, 50)) * 2 + (last ? 1 : 0)) * 2 +
        (few ? 1 : 0);
    else k = 201 + (c.raised ? 3 : 0) + step(cur, 25, 50);
    const depth = Math.min(c.bet + c.stack, c.cover);
    // once there has been a second raise every style plays the same
    return [raises > 2 ? 0 : style.n, c.kind, c.seat, k, step(depth, 12, 25, 60, 150), startKind(c.hole)];
  }
  let facing;
  if (c.final) facing = 8 + step(c.odds, 0.18, 0.27, 0.36);
  else if (c.toCall <= EPS) facing = 0;
  else if (c.raises <= 1) facing = 1 + step(c.size, 0.45, 0.9, 1.6);
  else facing = c.raises === 2 ? (c.size <= 0.75 ? 5 : 6) : 7;
  const deep = c.final ? 0 : step(c.spr, 0.35, 1, 2.5, 6, 14),
    who = style.temper === FIERCE ? 5 + (c.kind === 1 ? 1 : 0) : style.temper === CALM ? 7 : c.kind; // those two look at a rival less
  return [who, c.pot0, Math.min(c.others - 1, 2), c.place, c.role, facing, deep, c.past ? 1 : 0, c.board, handKind(c.hole, S.board, c.now, c.later)]; // prettier-ignore
}
function plainOf(c) {
  if (c.street)
    return [Math.min(c.size, 3), log2(Math.max(0.1, Math.min(c.spr, 60))) / 6, c.odds, ...near(c.now, NOW), ...near(c.later, NOW)]; // prettier-ignore
  const depth = Math.min(c.bet + c.stack, c.cover);
  return [
    log2(Math.max(1, c.cur)) / 6,
    log2(Math.max(1, depth)) / 8,
    c.odds,
    ...near(startPlace(c.hole), START),
  ];
}
// For each of the five actions: how often to take it, and what it gives up against the best one, in pots (0 or less).
export function judge(c, style, to) {
  const o = run(nets[c.street], c.street ? POST : PRE, classesOf(c, style), plainOf(c));
  let top = -Infinity,
    best = -Infinity,
    sum = 0;
  for (let k = 0; k < 5; k++)
    if (to[k] != null) {
      top = Math.max(top, o[k]);
      best = Math.max(best, o[k + 5]);
    }
  const often = to.map((x, k) => (x == null ? 0 : Math.exp(o[k] - top)));
  for (const x of often) sum += x;
  return {
    often: often.map(x => x / sum),
    loss: to.map((x, k) => (x == null ? -Infinity : o[k + 5] - best)),
  };
}
