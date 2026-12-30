// The six bots: one strategy they taught themselves (strategy.js), six characters on top.
//
// For every decision the networks say how often to take each of five actions and what each gives up against the best.
// The characters were part of the training: each bot learned to play as well as it can while playing as many hands,
// raising as many and betting as often as its style asks for — two tight ones, Kmetsch aggressive and sc timid, and
// four loose ones, of whom Joe and dwan bet at every chance (tools/bots/policy.h). What is left for here are their
// favourite plays, and only where they cost next to nothing. The bots see what everyone sees: their own cards, the
// board, this hand's actions and the table's statistics. The networks know neither the squid game nor a straddle: here
// a pot counts for what its squids are worth as well, and in strategy.js whoever straddles is the big blind. Heads up
// at the 单挑 practice table Turing plays the strategy it was trained to there (turing.js) and comes here only if that
// fails.
import { STEP } from './chips.js';
import { BOT_STYLE } from './config.js';
import { setBrain } from './engine.js';
import { BB } from './settings.js';
import { nextPot, worth } from './squid.js';
import { H, S } from './state.js';
import { choices, handAt, judge, look, startPlace } from './strategy.js';
import { bookKey, maxRaiseTo, minRaiseTo } from './table.js';
import { botSay } from './talk.js';

// ---- reads ----
// What the table has seen of a player, shrunk toward typical values until there is history. af: raises before the
// flop · vp: plays a hand · agg: bets or raises after the flop · foldBet: folds to a bet after the flop
export function read(q) {
  const st = (S.stats || {})[bookKey(q)] || {},
    share = (n, d, usual, weight) => ((n || 0) + usual * weight) / ((d || 0) + weight);
  return {
    hands: st.h || 0,
    af: share(st.pr, st.h, 0.15, 15),
    vp: share(st.vp, st.h, 0.25, 15),
    agg: share(st.pb, st.pa, 0.35, 15),
    foldBet: share(st.fbf, st.fbo, 0.5, 10),
  };
}
// The kinds of player the training knows: 0 like anyone, 1 calls too much, 2 tight and timid, 3 bets everything,
// 4 loose and aggressive
const KIND = { xuan: 4, hellmuth: 2, st: 4, turing: 0, wangye: 0, dwan: 4 };
export function kindOf(q) {
  if (q.kind === 'bot') return KIND[(BOT_STYLE[q.id] || {}).type] || 0;
  const r = read(q);
  if (r.af > 0.28 || r.agg > 0.55) return 3;
  if (r.vp > 0.3 && r.af < 0.4 * r.vp && r.foldBet < 0.52) return 1;
  if (r.vp < 0.115 || r.foldBet > 0.8) return 2;
  return r.af > 0.17 && r.agg > 0.38 ? 4 : 0;
}

// ---- characters ----
// The five actions (strategy.js): 0 fold or check, 1 call or a bet of a third of the pot, 2 three quarters (or a small
// raise), 3 more than the pot (or a big raise), 4 all in. m.w: how often each; m.loss: what each gives up, in pots.
// lean: `part` of the time it takes action b where it would have been a, but only where b costs at most `limit` of a
// pot more. Checking and betting are often worth nearly the same, so a character may have its way there for next to
// nothing.
function lean(m, a, b, part, limit) {
  if (m.to[a] == null || m.to[b] == null || !(m.loss[b] >= m.loss[a] - limit)) return;
  const x = m.w[a] * part;
  m.w[a] -= x;
  m.w[b] += x;
}
const strong = c => (c.street < 3 ? c.later : c.now);
const checkedBefore = c => c.p.hist.some(a => a.s === S.board.length && a.t === 'check');
const CHARACTER = {
  // Joe, after Tan Xuan: no pot is big enough for him
  xuan(m, c) {
    if (c.toCall) return lean(m, 2, 3, 0.4, 0.04);
    lean(m, 0, 1, 0.6, 0.05);
    lean(m, 1, 2, 0.6, 0.03);
    lean(m, 2, 3, 0.4, 0.03);
  },
  // sc, after Phil Hellmuth: bets just a little with a big hand, and lets go of a big bet
  hellmuth(m, c) {
    if (!c.toCall) for (const k of [3, 2]) lean(m, k, 1, 0.8, 0.05);
    else if (c.size > 0.6 && strong(c) < 0.9) lean(m, 1, 0, 0.5, 0.03);
  },
  // ST, after Zuo "ST" Wang: hard to read — traps a strong hand to check-raise it, bets odd sizes, calls big bets light
  st(m, c) {
    m.size = [0.6, 0.8, 1, 1, 1.25, 1.6][Math.floor(Math.random() * 6)];
    if (c.toCall) {
      if (checkedBefore(c)) for (const a of [1, 0]) lean(m, a, 2, 0.5, 0.07);
      if (c.street === 3) lean(m, 0, 1, 0.5, 0.05);
      return;
    }
    if (strong(c) > 0.86 && !c.last) for (const k of [1, 2, 3]) lean(m, k, 0, 0.5, 0.05);
    else {
      lean(m, 0, 2, 0.4, 0.04);
      lean(m, 0, 1, 0.4, 0.04);
    }
  },
  // Kmetsch, after Wang Ye: bets what it raised with, calls a big hand down and check-raises the river; after a few
  // real hands the same line is a bluff, once or twice. Few mistakes: what it does rarely it does more rarely still
  wangye(m, c) {
    m.sharp = 1.6;
    if (!c.toCall && c.role === 1) lean(m, 0, 2, 0.6, 0.03);
    if (c.others > 1) return;
    if (c.street < 3 && c.toCall && strong(c) > 0.92) for (const k of [2, 3, 4]) lean(m, k, 1, 0.7, 0.06);
    if (c.street < 3) return;
    if (!c.toCall && !c.last && c.now > 0.95 && c.role) for (const k of [1, 2, 3]) lean(m, k, 0, 0.6, 0.06);
    if (c.toCall && c.p.bluffing && c.now < 0.35 && c.kind !== 1 && checkedBefore(c))
      for (const k of [3, 2, 4]) lean(m, 0, k, 0.5, 0.08);
  },
  // dwan, after Tom "durrrr" Dwan: calls a small bet with anything, bets more than the pot with the best hands and the
  // worst
  dwan(m, c) {
    if (c.toCall) {
      if (c.size <= 0.8 && c.street < 3) lean(m, 0, 1, 0.4, 0.03);
      return;
    }
    lean(m, 0, 1, 0.6, 0.05);
    if (c.now > 0.9 || c.now < 0.25) for (const k of [2, 1]) lean(m, k, 3, 0.5, 0.04);
  },
};

// Kmetsch's cycle: three real hands (betting or calling with a strong holding), then up to two bluffs; the mood lasts
// a few hands at most
const REAL_HANDS = 3,
  BLUFFS = 2,
  BLUFF_HANDS = 8;
function bluffCycle(p, d, c) {
  if (p.bluffing) {
    if (d.type === 'raise' && c.street === 3 && c.now < 0.35) {
      p.bl = (p.bl || 0) + 1;
      botSay(p, 'bluff', 0.85);
    }
    if ((p.bl || 0) >= BLUFFS || S.hand - (p.bh || 0) >= BLUFF_HANDS)
      Object.assign(p, { bluffing: false, real: 0, bl: 0 });
    return;
  }
  if (c.street && strong(c) > 0.85 && (d.type === 'raise' || d.type === 'call')) p.real = (p.real || 0) + 1;
  if ((p.real || 0) >= REAL_HANDS) Object.assign(p, { bluffing: true, bh: S.hand });
}

// ---- squids ----
// In the squid game (squid.js) a pot is worth more than its chips: whoever wins it ends the round so much better off than
// if someone else had. To see by how much, the bots play the rest of the round in their heads, again and again, with
// every pot to come going to just anyone.
const TRIES = 200,
  ENDS = new WeakMap(); // S.squid → {hand, keys, ends}: how the round ends for each player, by who wins this hand
function endsOf(q) {
  const was = ENDS.get(q),
    keys = Object.keys(q.got),
    n = keys.length;
  if (was?.hand === S.hand && was.keys.length === n) return was;
  const now = keys.map(k => q.got[k]),
    ends = keys.map(() => new Float64Array(n));
  for (let r = 0; r < TRIES; r++) {
    const luck = Array.from({ length: q.left }, () => Math.floor(Math.random() * n));
    for (let first = 0; first < n; first++) {
      const got = [...now];
      let { left, more } = q,
        without = got.filter(x => !x).length;
      for (let k = first, t = 0; left && (without > 1 || !t); k = luck[t++], more = 0) {
        const gives = nextPot({ total: q.total, left, more });
        if (!got[k]) without--;
        got[k] += gives;
        left -= gives;
      }
      const fine = got.reduce((sum, x) => sum + worth(x), 0);
      got.forEach((x, k) => (ends[first][k] += (x ? without * worth(x) : -fine) / TRIES));
    }
  }
  const all = { hand: S.hand, keys, ends };
  ENDS.set(q, all);
  return all;
}
// what winning this pot is worth to seat i, beside the chips
export function prizeOf(i) {
  const q = S.squid;
  if (!q || q.over) return 0;
  const { keys, ends } = endsOf(q),
    at = p => keys.indexOf(bookKey(p)),
    me = at(S.seats[i]),
    rivals = S.seats.filter((p, k) => k !== i && p.inHand && !p.folded).map(at).filter(k => k >= 0); // prettier-ignore
  if (me < 0 || !rivals.length) return 0;
  const lost = rivals.reduce((sum, k) => sum + ends[k][me], 0) / rivals.length;
  return Math.max(0, ends[me][me] - lost) * S.stakes.bb;
}

// ---- a decision ----
const RARE = 0.04, // what the strategy would do less often than this is noise
  FREE = 0.05, // what gives up more than this part of a pot is done less often, the more it gives up the less
  CARE = 15,
  KEEN = 20; // a prize of so many big blinds, and they play twice as many hands
export function botDecide(p, i) {
  const style = BOT_STYLE[p.id] || BOT_STYLE.ubot00000nailong,
    c = look(i, H[i], kindOf, prizeOf(i)),
    to = choices(c, style);
  // with squids to win everyone plays more hands, each in its own way: a hand counts as one that much better
  if (!c.street && c.prize) c.hole = handAt(startPlace(c.hole) / (1 + c.prize / KEEN));
  const m = { ...judge(c, style, to), to, size: 1, sharp: 1 };
  m.w = m.often;
  // a person seen for only a few hands is still mostly like anyone
  const you =
    c.led >= 0 ? S.seats[c.led] : S.seats.find(q => q !== p && q.kind === 'human' && q.inHand && !q.folded);
  if (c.kind && you && you.kind === 'human') {
    const sure = read(you).hands / (read(you).hands + 30),
      any = judge({ ...c, kind: 0 }, style, to);
    m.w = m.w.map((x, k) => x * sure + any.often[k] * (1 - sure));
    m.loss = m.loss.map((x, k) => (x === -Infinity ? x : x * sure + any.loss[k] * (1 - sure)));
  }
  m.w = m.w.map((x, k) => (x < RARE ? 0 : c.street ? x * Math.exp(CARE * Math.min(0, m.loss[k] + FREE)) : x));
  if (c.street) CHARACTER[style.type]?.(m, c);
  // a call that costs almost nothing against the pot is never a fold
  if (c.toCall && c.odds < 0.1 && (c.street ? strong(c) : 0.3) > 2 * c.odds) lean(m, 0, 1, 1, Infinity);
  const d = act(m, c);
  if (style.type === 'wangye') bluffCycle(p, d, c);
  return d;
}
function act(m, c) {
  const { p, toCall } = c,
    w = m.w.map(x => x ** m.sharp);
  let u = Math.random() * w.reduce((a, x) => a + x, 0),
    k = 0;
  while (k < 4 && (u -= w[k]) >= 0) k++;
  while (k && !w[k]) k--;
  if (k === 0) return { type: toCall ? 'fold' : 'check' };
  if (k === 1 && toCall) return { type: 'call' };
  let to = m.to[k];
  if (c.street && k < 4) to = c.cur + (to - c.cur) * m.size * (0.94 + 0.12 * Math.random()); // not to the chip the same every time
  to = Math.max(minRaiseTo(p), Math.round((to * BB) / STEP) * STEP);
  return { type: 'raise', to: to > p.bet + p.stack * 0.85 ? maxRaiseTo(p) : to }; // the last few chips go in with the raise
}
setBrain(botDecide);
