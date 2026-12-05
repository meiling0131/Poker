// Cards, fair shuffling, hand evaluation and Monte Carlo equity. No DOM, no state.

export const SUITS = ['♠', '♥', '♦', '♣'];
export const rankOf = c => (c % 13) + 2,
  suitOf = c => Math.floor(c / 13);
// Ah, Kd, Ts, 2c: rank uppercase (ten is T), suit lowercase
export const cardCode = c => '23456789TJQKA'[c % 13] + 'shdc'[Math.floor(c / 13)];
export const rankStr = r => ({ 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' })[r] || String(r);
export function randInt(n) {
  const buf = new Uint32Array(1),
    lim = Math.floor(0x100000000 / n) * n;
  let x;
  do {
    crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= lim);
  return x % n;
}
export function shuffledDeck() {
  const d = [];
  for (let i = 0; i < 52; i++) d.push(i);
  for (let i = 51; i > 0; i--) {
    const j = randInt(i + 1);
    const t = d[i];
    d[i] = d[j];
    d[j] = t;
  }
  return d;
}

// ---- Hand values ----
// A hand's value is one number, higher is better: the category times 16⁵, then the five ranks that decide
// between hands of that category (2–14, most important first) as base-16 digits. Categories: 0 high card,
// 1 pair, 2 two pair, 3 three of a kind, 4 straight, 5 flush, 6 full house, 7 four of a kind, 8 straight flush.
// A straight or straight flush is valued by its top card (5 for the wheel, A-2-3-4-5).
export function enc(cat, ks) {
  let s = cat;
  for (let i = 0; i < 5; i++) s = s * 16 + (ks[i] || 0);
  return s;
}
const value = (cat, a = 0, b = 0, c = 0, d = 0, e = 0) =>
  ((((cat * 16 + a) * 16 + b) * 16 + c) * 16 + d) * 16 + e;

// Scratch space for best7, reused so that valuing a hand allocates nothing (the bots value millions).
const COUNT = new Uint8Array(15); // how many cards of each rank, 2–14
const SUIT_N = new Uint8Array(4); // how many cards of each suit
const SUIT_RANKS = new Uint16Array(4); // each suit's ranks as bits (bit r = rank r)

// The top card of the highest five-in-a-row in a set of ranks given as bits, or 0. The ace also plays low.
function straightTop(bits) {
  if (bits & (1 << 14)) bits |= 1 << 1;
  for (let top = 14; top >= 5; top--) {
    const run = 0x1f << (top - 4);
    if ((bits & run) === run) return top;
  }
  return 0;
}
// The highest rank held (below `below`) other than the one or two skipped; 0 if none.
function kicker(skip1, skip2 = 0, below = 15) {
  for (let r = below - 1; r >= 2; r--) if (COUNT[r] && r !== skip1 && r !== skip2) return r;
  return 0;
}
// The value of the best five-card hand in 5, 6 or 7 cards (-1 for fewer than five). It reads the hand's
// rank and suit counts directly, the same value as the best of every five-card subset.
export function best7(cs) {
  const n = cs.length;
  if (n < 5) return -1;
  COUNT.fill(0);
  SUIT_N.fill(0);
  SUIT_RANKS.fill(0);
  let ranks = 0;
  for (let i = 0; i < n; i++) {
    const c = cs[i],
      r = (c % 13) + 2,
      s = (c / 13) | 0;
    COUNT[r]++;
    SUIT_N[s]++;
    SUIT_RANKS[s] |= 1 << r;
    ranks |= 1 << r;
  }
  // five of a suit: a straight flush or a flush (seven cards can't also hold a full house or four of a kind)
  for (let s = 0; s < 4; s++) {
    if (SUIT_N[s] < 5) continue;
    const sf = straightTop(SUIT_RANKS[s]);
    if (sf) return value(8, sf);
    const top = [];
    for (let r = 14; r >= 2 && top.length < 5; r--) if (SUIT_RANKS[s] & (1 << r)) top.push(r);
    return value(5, ...top);
  }
  // the ranks held four, three and two times, highest first
  let quad = 0,
    trip = 0,
    trip2 = 0,
    pair = 0,
    pair2 = 0;
  for (let r = 14; r >= 2; r--) {
    const k = COUNT[r];
    if (k === 4) quad = r;
    else if (k === 3) {
      if (trip) trip2 = trip2 || r;
      else trip = r;
    } else if (k === 2) {
      if (pair) pair2 = pair2 || r;
      else pair = r;
    }
  }
  if (quad) return value(7, quad, kicker(quad));
  if (trip && (trip2 || pair)) return value(6, trip, Math.max(trip2, pair));
  const st = straightTop(ranks);
  if (st) return value(4, st);
  if (trip) {
    const k1 = kicker(trip);
    return value(3, trip, k1, kicker(trip, 0, k1));
  }
  if (pair && pair2) return value(2, pair, pair2, kicker(pair, pair2));
  if (pair) {
    const k1 = kicker(pair),
      k2 = kicker(pair, 0, k1);
    return value(1, pair, k1, k2, kicker(pair, 0, k2));
  }
  const top = [];
  for (let r = 14; r >= 2 && top.length < 5; r--) if (COUNT[r]) top.push(r);
  return value(0, ...top);
}
export const eval5 = (a, b, c, d, e) => best7([a, b, c, d, e]);
// the five cards behind best7 (the winner's cards to light up at showdown)
export function best5(cs) {
  const n = cs.length;
  let best = -1,
    pick = null;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const v = eval5(cs[a], cs[b], cs[c], cs[d], cs[e]);
            if (v > best) {
              best = v;
              pick = [cs[a], cs[b], cs[c], cs[d], cs[e]];
            }
          }
  return pick;
}
export function handName(s) {
  const d = [];
  let x = s;
  for (let i = 0; i < 6; i++) {
    d.unshift(x % 16);
    x = Math.floor(x / 16);
  }
  switch (d[0]) {
    case 0:
      return '高牌';
    case 1:
      return '一对';
    case 2:
      return '两对';
    case 3:
      return '三条';
    case 4:
      return '顺子';
    case 5:
      return '同花';
    case 6:
      return '葫芦';
    case 7:
      return '四条';
    case 8:
      return d[1] === 14 ? '皇家同花顺' : '同花顺';
  }
}
export function describe(hole, board) {
  if (board.length >= 3) return handName(best7(hole.concat(board)));
  if (rankOf(hole[0]) === rankOf(hole[1])) return '一对';
  return suitOf(hole[0]) === suitOf(hole[1]) ? '同花' : '高牌';
}
export function equity(hole, board, nOpp, iters) {
  if (nOpp <= 0) return 1;
  const used = new Uint8Array(52);
  hole.concat(board).forEach(c => (used[c] = 1));
  const rest = [];
  for (let c = 0; c < 52; c++) if (!used[c]) rest.push(c);
  const needB = 5 - board.length,
    need = needB + 2 * nOpp;
  let won = 0;
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < need; k++) {
      const j = k + Math.floor(Math.random() * (rest.length - k));
      const t = rest[k];
      rest[k] = rest[j];
      rest[j] = t;
    }
    const b = board.slice();
    for (let k = 0; k < needB; k++) b.push(rest[k]);
    const my = best7([hole[0], hole[1]].concat(b));
    let ties = 0,
      lost = false;
    for (let o = 0; o < nOpp; o++) {
      const v = best7([rest[needB + 2 * o], rest[needB + 2 * o + 1]].concat(b));
      if (v > my) {
        lost = true;
        break;
      }
      if (v === my) ties++;
    }
    if (!lost) won += 1 / (ties + 1);
  }
  return won / iters;
}

export const cardTxt = c => rankStr(rankOf(c)) + SUITS[suitOf(c)];
