// Cards, fair shuffling, hand evaluation. No DOM, no state.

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
//
// Ranks are kept as bits, one set per suit (bit 0 = 2 … bit 12 = ace), and everything a set can say is looked up:
// the bots value millions of hands.
const SETS = 1 << 13;
const SIZE = new Uint8Array(SETS), // how many ranks
  HIGH = new Uint8Array(SETS), // the highest, 2–14
  RUN = new Uint8Array(SETS), // the top card of the highest five in a row, or 0; the ace also plays low
  FIVE = new Int32Array(SETS); // the five highest as base-16 digits
for (let m = 1; m < SETS; m++) {
  SIZE[m] = SIZE[m >> 1] + (m & 1);
  HIGH[m] = 33 - Math.clz32(m);
  const low = (m << 1) | (m >> 12); // bit 0 = the ace as a one
  for (let top = 14; top >= 5 && !RUN[m]; top--) if (((low >> (top - 5)) & 31) === 31) RUN[m] = top;
  for (let r = 14, n = 5; n; r--)
    if (r < 2 || (m >> (r - 2)) & 1) {
      FIVE[m] = FIVE[m] * 16 + (r < 2 ? 0 : r); // fewer than five: zeros at the end
      n--;
    }
}
const bit = r => 1 << (r - 2);
// the value of the best five cards among those held, given as the ranks of each suit (five to seven cards)
export function valueOf(a, b, c, d) {
  // five of a suit: a straight flush or a flush (seven cards can't also hold a full house or four of a kind)
  const suited = SIZE[a] > 4 ? a : SIZE[b] > 4 ? b : SIZE[c] > 4 ? c : SIZE[d] > 4 ? d : 0;
  if (suited) return RUN[suited] ? 0x800000 | (RUN[suited] << 16) : 0x500000 | FIVE[suited];
  const all = a | b | c | d,
    two = (a & b) | (c & d) | ((a | b) & (c | d)); // ranks held at least twice
  if (!two) return RUN[all] ? 0x400000 | (RUN[all] << 16) : FIVE[all];
  const three = (a & b & (c | d)) | (c & d & (a | b));
  if (three) {
    const four = a & b & c & d;
    if (four) return 0x700000 | (HIGH[four] << 16) | (HIGH[all & ~four] << 12);
    const t = HIGH[three],
      pair = two & ~bit(t);
    if (pair) return 0x600000 | (t << 16) | (HIGH[pair] << 12);
    if (RUN[all]) return 0x400000 | (RUN[all] << 16);
    return 0x300000 | (t << 16) | ((FIVE[all & ~bit(t)] >> 4) & 0xff00);
  }
  if (RUN[all]) return 0x400000 | (RUN[all] << 16);
  const p = HIGH[two],
    more = two & ~bit(p);
  if (!more) return 0x100000 | (p << 16) | ((FIVE[all & ~bit(p)] >> 4) & 0xfff0);
  const q = HIGH[more];
  return 0x200000 | (p << 16) | (q << 12) | (HIGH[all & ~bit(p) & ~bit(q)] << 8);
}
// the value of the best five-card hand in 5, 6 or 7 cards (-1 for fewer than five)
export function best7(cs) {
  if (cs.length < 5) return -1;
  let a = 0,
    b = 0,
    c = 0,
    d = 0;
  for (const x of cs) {
    const r = 1 << (x % 13);
    if (x < 13) a |= r;
    else if (x < 26) b |= r;
    else if (x < 39) c |= r;
    else d |= r;
  }
  return valueOf(a, b, c, d);
}
// cards as valueOf takes them: the ranks of each suit
export const suits = cards => {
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
export const cardTxt = c => rankStr(rankOf(c)) + SUITS[suitOf(c)];
