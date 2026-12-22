// One table for measuring the bots: the real engine, seven seats, and the same deals for the same session number, so
// that two versions of a bot can be compared hand by hand. An all-in before the river is paid its average over the
// cards still to come instead of one run of them, which takes most of the luck out.
import { pathToFileURL } from 'node:url';
import { runNextTimer } from '../headless.js';

const state = await import('../../js/state.js');
const engine = await import('../../js/engine.js');
const table = await import('../../js/table.js');
const { enterBots } = await import('../../js/modes.js');
const { BETTING } = await import('../../js/config.js');
const { tidyTarget } = await import('../../js/chips.js');
const { best7 } = await import('../../js/cards.js');
const { buildPots } = await import('../../js/pots.js');
const NOW = await import('../../js/bots.js');
const { doAction, proceed, startHand, setBrain } = engine;
export const NAMES = ['you', 'Joe', 'sc', 'ST', 'Turing', 'Kmetsch', 'dwan'];
export const BB = 2; // the practice table plays 1/2

// ---- chance: one stream for the cards, one for what the players decide, both set anew for every hand ----
const mix = x => {
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
};
const seedOf = (...a) => a.reduce((h, v) => mix(h ^ (v + 0x9e3779b9 + (h << 6) + (h >>> 2))), 0x12345678);
function stream() {
  let s = 1;
  return {
    seed: (...a) => (s = seedOf(...a)),
    next() {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}
export const DECIDE = stream(),
  CARDS = stream();
Math.random = () => DECIDE.next();
crypto.getRandomValues = a => {
  for (let i = 0; i < a.length; i++) a[i] = Math.floor(CARDS.next() * 4294967296);
  return a;
};

// The bots of this checkout ('now'), or those of a folder made by freeze.js
export async function brain(name) {
  if (name === 'now') return NOW.botDecide;
  return (await import(pathToFileURL(name + '/bots.js').href)).botDecide;
}

// what each player gets back on average when everyone left is all in and cards are still to come
function averagePayout() {
  const S = state.S,
    { H } = state,
    live = S.seats.map((p, i) => i).filter(i => S.seats[i].inHand && !S.seats[i].folded),
    got = new Float64Array(S.seats.length),
    pots = buildPots(S.seats),
    out = new Set([...S.board, ...live.flatMap(i => H[i])]),
    deck = [];
  for (let c = 0; c < 52; c++) if (!out.has(c)) deck.push(c);
  const need = 5 - S.board.length,
    runs = [];
  if (need === 1) for (const c of deck) runs.push([c]);
  else if (need === 2) deck.forEach((x, k) => deck.slice(0, k).forEach(y => runs.push([x, y])));
  else {
    const r = stream();
    r.seed(S.hand, S.board.length, H[live[0]][0]);
    for (let n = 0; n < 300; n++) {
      for (let j = 0; j < need; j++) {
        const k = j + Math.floor(r.next() * (deck.length - j));
        [deck[j], deck[k]] = [deck[k], deck[j]];
      }
      runs.push(deck.slice(0, need));
    }
  }
  for (const run of runs) {
    const board = S.board.concat(run),
      score = live.map(i => best7(H[i].concat(board))),
      of = i => score[live.indexOf(i)];
    for (const pot of pots) {
      const best = Math.max(...pot.elig.map(of)),
        won = pot.elig.filter(i => of(i) === best);
      for (const i of won) got[i] += pot.amount / won.length / runs.length;
    }
  }
  return got;
}

// ---- how a seat plays, in counts ----
const COUNTS = ['hands', 'plays', 'raises', 'limps', 'canLimp', 'opens', 'openBB', 'threeBets', 'canThreeBet', 'bets', 'acts', 'betSize', 'cbets', 'canCbet', 'folds', 'faced', 'riverCalls', 'riverFaced', 'flops']; // prettier-ignore
export const noCounts = () => Object.fromEntries(COUNTS.map(k => [k, 0]));
export function addCounts(a, b) {
  for (const k of COUNTS) a[k] += b[k];
  return a;
}
function count(n, p, i, d) {
  const S = state.S,
    toCall = Math.max(0, S.currentBet - p.bet);
  if (!S.board.length) {
    if (S.raises <= 1) {
      if (toCall) n.canLimp++;
      if (d.type === 'call') n.limps++;
      if (d.type === 'raise') {
        n.opens++;
        n.openBB += Math.min(d.to, table.maxRaiseTo(p)) / BB;
      }
    } else if (S.raises === 2 && toCall) {
      n.canThreeBet++;
      if (d.type === 'raise') n.threeBets++;
    }
    return;
  }
  n.acts++;
  if (d.type === 'raise') {
    n.bets++;
    n.betSize += Math.min(3, (d.to - S.currentBet) / Math.max(1, table.potTotal() + toCall));
  }
  if (S.board.length === 3 && !toCall && S.pfAgg === i && !p.hist.some(a => a.s === 3)) {
    n.canCbet++;
    if (d.type === 'raise') n.cbets++;
  }
  if (!toCall) return;
  n.faced++;
  if (d.type === 'fold') n.folds++;
  if (S.board.length < 5) return;
  n.riverFaced++;
  if (d.type !== 'fold') n.riverCalls++;
}

// ---- playing ----
const KEPT = ['bluffing', 'real', 'bl', 'bh', 'chk']; // what a bot carries from hand to hand
const kept = () => state.S.seats.map(p => KEPT.map(k => p[k]));
const restore = all => state.S.seats.forEach((p, i) => KEPT.forEach((k, j) => (p[k] = all[i][j])));
// Every hand is played by `base` in all seats and by `you` in seat 0. Then, for each group of seats in `groups`, once
// more with `fresh` in those seats, if it would have played anything there differently. Six hands in ten start with
// 100 big blinds each, the rest with anything from 25 to 400. → for every group: the money it made with `base` and the
// difference `fresh` makes, hand by hand, in big blinds, and how it played.
export async function duel({ base, fresh, groups = [], you = null, hands = 200, session = 1 }) {
  globalThis.localStorage.removeItem('poker.stats.bots');
  state.setSPEED(0);
  DECIDE.seed(session, 1);
  CARDS.seed(session, 2);
  enterBots('practice');
  const S = state.S,
    n = S.seats.length,
    turn = new Int32Array(n);
  let h = 0,
    counts = null, // where this pass counts
    fresher = null, // the seats `fresh` plays in this pass
    same = null; // in the first pass: would `fresh` have done the same so far?
  const decide = (p, i) => {
    const at = [session, h, i, turn[i]++];
    DECIDE.seed(...at);
    if (i === 0 && you) return you(p);
    let d;
    if (fresher) d = (fresher.has(i) ? fresh : base)(p, i);
    else {
      const was = kept();
      d = base(p, i);
      if (fresh && same[i]) {
        const now = kept();
        restore(was);
        DECIDE.seed(...at);
        const e = fresh(p, i);
        restore(now);
        const to = x => (x.type === 'raise' ? Math.min(x.to, table.maxRaiseTo(p)) : 0);
        same[i] = e.type === d.type && to(e) === to(d);
      }
    }
    if (counts[i]) count(counts[i], p, i, d);
    return d;
  };
  setBrain(decide);
  async function deal(stacks) {
    turn.fill(0);
    S.hand = h;
    S.dealerKey = table.bookKey(S.seats[(h + n - 1) % n]);
    S.seats.forEach((p, k) => {
      Object.assign(p, { stack: stacks[k], chips: tidyTarget(stacks[k]), qBuy: 0, qCash: 0 });
    });
    CARDS.seed(session, h, 4);
    DECIDE.seed(session, h, 5);
    await startHand();
    let paid = null;
    for (let guard = 0; S.street !== 'done'; guard++) {
      if (guard > 3000) throw new Error('a hand that never ends');
      if (S.runout) {
        paid = averagePayout();
        break;
      }
      const p = S.seats[0];
      if (
        S.actor === 0 &&
        BETTING.includes(S.street) &&
        table.canAct(p) &&
        (!p.acted || p.bet < S.currentBet)
      ) {
        const d = decide(p, 0);
        doAction(p, d.type, d.to);
        proceed();
      } else if (!runNextTimer()) throw new Error('nobody to act');
    }
    const net = S.seats.map((p, k) => (p.stack + (paid ? paid[k] : 0) - stacks[k]) / BB);
    if (paid) {
      S.seats.forEach((p, k) => (p.win = paid[k] > p.total));
      while (S.board.length < 5) S.board.push(state.DECK.pop());
      engine.finish(); // the statistics
    }
    S.seats.forEach((p, k) => {
      const c = counts[k];
      if (!c) return;
      c.hands++;
      if (p.vp) c.plays++;
      if (p.pr) c.raises++;
      if (S.board.length >= 3 && !p.hist.some(a => a.s === 0 && a.t === 'fold')) c.flops++;
    });
    return net;
  }
  const made = Array.from({ length: n }, () => ({ net: new Float64Array(hands), counts: noCounts() })),
    changed = groups.map(() => ({
      before: new Float64Array(hands),
      more: new Float64Array(hands),
      counts: noCounts(),
    }));
  for (h = 0; h < hands; h++) {
    const r = stream();
    r.seed(session, h, 3);
    const even = r.next() < 0.6,
      stacks = S.seats.map(() => BB * (even ? 100 : Math.round(25 * 16 ** r.next())));
    const stats = structuredClone(S.stats || {}),
      was = kept();
    fresher = null;
    same = Array(n).fill(true);
    counts = S.seats.map(noCounts);
    const first = counts,
      net = await deal(stacks),
      after = structuredClone(S.stats),
      then = kept();
    net.forEach((x, k) => {
      made[k].net[h] = x;
      addCounts(made[k].counts, first[k]);
    });
    for (const [g, seats] of groups.entries()) {
      const o = changed[g],
        sum = a => seats.reduce((t, k) => t + a[k], 0);
      o.before[h] = sum(net);
      if (seats.every(k => same[k])) {
        seats.forEach(k => addCounts(o.counts, first[k]));
        continue;
      }
      S.stats = structuredClone(stats);
      restore(was);
      fresher = new Set(seats);
      counts = S.seats.map((p, k) => (fresher.has(k) ? o.counts : null));
      o.more[h] = sum(await deal(stacks)) - sum(net);
    }
    S.stats = after;
    restore(then);
  }
  return { made, changed, hands };
}
export { state, table };
