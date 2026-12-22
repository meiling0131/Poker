// People for seat 0 of the bench, as scripts. Nobody plays perfectly, and each of these is a kind of player one meets;
// the last few only try to exploit the bots, and should lose as well.
import { best7, rankOf } from '../../js/cards.js';
import { H, S } from '../../js/state.js';
import { draws, startPlace } from '../../js/strategy.js';
import { canRaise, live, maxRaiseTo, minRaiseTo, potTotal } from '../../js/table.js';

const chance = x => Math.random() < x;
const call = { type: 'call' },
  check = { type: 'check' },
  fold = { type: 'fold' };
const raise = (p, to) =>
  canRaise(p)
    ? { type: 'raise', to: Math.min(maxRaiseTo(p), Math.max(minRaiseTo(p), Math.round(to))) }
    : call;
const allIn = p => raise(p, maxRaiseTo(p));
const kind = cards => Math.floor(best7(cards) / 16 ** 5);

// what a person looks at
function see(p) {
  const hole = H[0],
    toCall = Math.max(0, S.currentBet - p.bet),
    pot = potTotal(),
    n = S.seats.length,
    seat = (n - S.dealer) % n; // 0 the button, 1 and 2 the blinds, n-1 the cutoff
  const v = {
    p,
    toCall,
    top: x => startPlace(hole) <= x, // among the best x of all starting hands
    late: seat <= 1 || seat >= n - 2,
    steal: seat <= 1 || seat === n - 1,
    seat,
    price: toCall / Math.max(1, pot - toCall), // the bet as a share of the pot before it
    rivals: live().length - 1,
    raised: S.raises >= 2,
    street: S.board.length,
    pot: x => raise(p, S.currentBet + (pot + toCall) * x),
    pass: toCall ? fold : check,
    stay: toCall ? call : check,
  };
  if (!v.street) return v;
  const d = draws(hole, S.board);
  return { ...v, hand: made(hole, S.board), draw: v.street < 5 && (d.flush || d.open), gutshot: v.street < 5 && d.gutshot, kind: kind(hole.concat(S.board)) }; // prettier-ignore
}
// how good the hand is on this board, counting only what the two cards add to it: 0.5 nothing, 1 ace high, 2 a middle
// pair, 3 top pair or better, 4 two pair, 5 a straight or more
function made(hole, board) {
  const score = kind(hole.concat(board)),
    ranks = board.map(rankOf),
    mine = hole.map(rankOf),
    times = r => ranks.filter(x => x === r).length,
    top = Math.max(...ranks);
  if (score >= 4 && (board.length < 5 || best7(hole.concat(board)) > best7(board))) return 5;
  const pocket = mine[0] === mine[1],
    hits = pocket ? [mine[0]] : mine.filter(r => ranks.includes(r));
  if (hits.some(r => times(r) + (pocket ? 2 : 1) >= 3)) return 4.5;
  if (!pocket && hits.length === 2) return 4;
  if (!hits.length) return mine.includes(14) ? 1 : 0.5;
  const pair = hits[0],
    kicker = mine[0] === pair ? mine[1] : mine[0];
  if (pair > top) return 3.5;
  if (pair === top) return kicker >= 11 ? 3.2 : 2.8;
  return pair >= [...new Set(ranks)].sort((a, b) => b - a)[1] ? 2.2 : 1.8;
}

const PEOPLE = {
  // folds everything: what the bots make among themselves
  fold: () => fold,
  // loose and passive: sees many flops, calls with any pair or draw, raises only when it is strong
  fish(v) {
    const { p, hand: m, price: f } = v;
    if (!v.street) {
      if (S.raises <= 1) return v.top(0.06) ? raise(p, 7 + Math.random() * 4) : v.top(0.5) || !v.toCall || chance(0.15) ? v.stay : fold; // prettier-ignore
      if (v.top(0.025)) return raise(p, S.currentBet * 3);
      const bb = v.toCall / 2;
      return v.top(bb <= 3 ? 0.42 : bb <= 6 ? 0.28 : bb <= 15 ? 0.13 : 0.05) ? v.stay : v.pass;
    }
    if (!v.toCall) return chance(m >= 4 ? 0.75 : m >= 2.8 ? 0.5 : v.draw ? 0.25 : 0.08) ? v.pot(0.55) : check;
    if (m >= 4.5) return chance(0.45) ? v.pot(0.8) : call;
    if (m >= 2.8) return f <= 1.3 || chance(0.5) ? call : fold;
    if (m >= 1.8 && (f <= 0.55 || (f <= 1 && chance(0.45)))) return call;
    if ((v.draw && f <= 1.05) || (v.gutshot && f <= 0.5)) return call;
    return m >= 1 && f <= 0.4 && chance(0.4) ? call : fold;
  },
  // a sensible regular
  tag(v) {
    const { p, hand: m, price: f } = v;
    if (!v.street) {
      if (S.raises >= 4) return v.top(0.018) ? allIn(p) : v.pass;
      if (S.raises === 3) return v.top(0.025) ? raise(p, S.currentBet * 2.3) : v.top(0.06) && v.toCall < p.stack * 0.2 ? v.stay : v.pass; // prettier-ignore
      if (S.raises === 2) return v.top(0.045) ? raise(p, S.currentBet * 3.2) : v.top(S.currentBet > 10 ? 0.07 : v.late || v.seat === 2 ? 0.2 : 0.13) ? v.stay : v.pass; // prettier-ignore
      return v.top(v.late ? 0.33 : 0.18) ? raise(p, 5 + 2 * S.seats.filter(q => q !== p && q.bet === 2 && !q.last.startsWith('大盲')).length) : v.pass; // prettier-ignore
    }
    if (!v.toCall) {
      if (m >= 2.8) return chance(v.street === 5 && m < 3.2 ? 0.45 : 0.8) ? v.pot(0.66) : check;
      if (v.street === 3 && S.pfAgg === 0 && v.rivals <= 2) return chance(0.6) ? v.pot(0.4) : check;
      if (v.draw && v.rivals <= 2) return chance(0.5) ? v.pot(0.6) : check;
      return v.rivals === 1 && chance(0.16) ? v.pot(0.6) : check;
    }
    if (m >= 4.5) return chance(0.7) ? v.pot(0.9) : call;
    if (m >= 4) return !v.raised && chance(0.5) ? v.pot(0.8) : call;
    if (m >= 2.8)
      return (v.raised && v.street >= 4 ? chance(0.3) : f <= 0.9 || v.street === 3 || chance(0.4))
        ? call
        : fold;
    if (m >= 1.8)
      return (f <= 0.5 && v.street === 3) || (f <= 0.8 && !v.raised && chance(0.35)) ? call : fold;
    if (v.draw) return !v.raised && chance(0.12) ? v.pot(0.8) : f <= 0.7 ? call : fold;
    return fold;
  },
  // steals, bets every flop and keeps firing
  lag(v) {
    const { p, hand: m, price: f } = v;
    if (!v.street) {
      if (S.raises <= 1) return v.top(v.late ? 0.6 : 0.28) ? raise(p, 5.5) : v.pass;
      if (S.raises === 2) return v.top(0.05) || (chance(0.12) && v.top(0.35)) ? raise(p, S.currentBet * 3.2) : v.top(0.24) && v.toCall <= 12 ? v.stay : v.pass; // prettier-ignore
      return v.top(0.03) ? allIn(p) : v.top(0.08) && v.toCall < p.stack * 0.2 ? v.stay : v.pass;
    }
    if (!v.toCall) {
      if (m >= 2.8 || v.draw) return chance(0.85) ? v.pot(0.7) : check;
      const often = v.street === 3 ? (S.pfAgg === 0 ? 0.85 : 0.4) : v.street === 4 ? 0.55 : 0.42;
      return chance(often * [1, 1, 0.6][v.rivals] || often * 0.3)
        ? v.pot(v.street === 3 ? 0.45 : 0.75)
        : check;
    }
    if (m >= 4) return chance(0.7) ? v.pot(0.9) : call;
    if (m >= 2.8) return v.raised && v.street >= 4 && chance(0.5) ? fold : call;
    if (v.draw) return !v.raised && chance(0.3) ? v.pot(0.8) : f <= 0.8 ? call : fold;
    if (m >= 1.8) return f <= 0.7 && chance(0.7) ? call : fold;
    return v.street === 3 && f <= 0.6 && chance(0.2) ? call : !v.raised && chance(0.04) ? v.pot(0.9) : fold;
  },
  // waits for a very good hand
  nit(v) {
    const { p, hand: m } = v;
    if (!v.street) {
      if (S.raises <= 1) return v.top(0.09) ? raise(p, 6) : v.pass;
      return v.top(0.022) ? raise(p, S.currentBet * 3) : v.top(0.06) && v.toCall <= 16 ? v.stay : v.pass;
    }
    if (!v.toCall) return m >= 3.2 ? v.pot(0.66) : check;
    if (m >= 4.5) return v.pot(0.9);
    if (m >= 3.2) return v.raised && v.street > 3 ? fold : call;
    return m >= 2.8 && v.price <= 0.6 ? call : fold;
  },
  // never folds, never raises
  station: v => v.stay,
  // bets or raises three times in four, whatever it holds
  maniac: v => (chance(0.75) ? v.pot(0.5 + Math.random()) : v.stay),

  // ---- only out to exploit the bots ----
  // steals every late pot and bets every street small
  stealer(v) {
    const { p, kind: c, price: f } = v;
    if (!v.street) {
      if (S.raises <= 1) return v.steal || v.top(0.15) ? raise(p, v.seat === 1 ? 6 : 5) : v.pass;
      if (S.raises === 2) return v.top(0.06) ? raise(p, S.currentBet * 3) : v.top(0.15) && v.toCall <= 8 ? v.stay : v.pass; // prettier-ignore
      return v.top(0.03) ? allIn(p) : v.pass;
    }
    const hope = c >= 1 || v.draw || v.gutshot;
    if (!v.toCall) {
      if (v.street === 3) return S.pfAgg === 0 ? v.pot(0.33) : chance(0.5) ? v.pot(0.5) : check;
      return chance(v.street === 4 ? (hope ? 0.8 : 0.6) : c >= 2 ? 0.9 : 0.47) ? v.pot(0.5) : check;
    }
    return c >= 2 || (hope && f <= (v.street < 5 ? 4 : 1.5)) ? call : fold;
  },
  // all in before the flop with a third of all hands
  shover: v => ((v.street ? v.hand >= 2.8 : v.top(0.33)) ? allIn(v.p) : v.pass),
  // all in with everything
  blind: v => allIn(v.p),
  // three hands in ten, then two thirds of the pot on every turn and river nobody has bet
  barreler(v) {
    if (!v.street)
      return v.top(0.3) ? (S.raises <= 1 ? raise(v.p, 6) : v.toCall <= 20 ? v.stay : v.pass) : v.pass;
    if (!v.toCall) return v.street >= 4 || chance(0.5) ? v.pot(0.66) : check;
    return v.kind >= 1 || (v.street === 3 && v.price <= 3) ? call : fold;
  },
  // twice the pot whenever nobody has bet, half of the time with nothing
  overbettor(v) {
    if (!v.street)
      return v.top(0.22) ? (S.raises <= 1 ? raise(v.p, 6) : v.toCall <= 14 ? v.stay : v.pass) : v.pass;
    if (!v.toCall) return v.hand >= 3 || chance(0.3) ? v.pot(2) : check;
    return v.hand >= 2.8 || (v.hand >= 1.8 && v.price <= 0.6) ? call : fold;
  },
};
export const people = Object.fromEntries(Object.entries(PEOPLE).map(([k, f]) => [k, p => f(see(p))]));
// an ordinary evening: mostly weak players, a few regulars
export const EVENING = ['fish', 'tag', 'fish', 'lag', 'tag', 'nit', 'station', 'fish'];
