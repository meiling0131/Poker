// Bot decisions in set spots, run headless (see tools/headless.js): a pair on the board is everyone's, a four-flush
// board scares a lone pair, a stack that is all but in calls an all-in, and the bigger stack's All in stops at what
// the other player can call. Then a few hundred hands of all six: every action is legal, and each plays like itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { deal } from './by-hand.js';
import { cards } from './helpers.js';
const state = await import('../js/state.js');
const { enterBots } = await import('../js/modes.js');
const { botDecide, kindOf, prizeOf } = await import('../js/bots.js');
const { choices, handAt, look, startPlace } = await import('../js/strategy.js');
const { castStraddle, castVote, doAction, proceed, setBrain, startHand } = await import('../js/engine.js');
const { handFields, maxRaiseTo, minRaiseTo, canRaise } = await import('../js/table.js');
const { tidyTarget } = await import('../js/chips.js');
const { BETTING, BOT } = await import('../js/config.js');

// The same cards and the same choices on every run (CHANCE=2 for others): no test here should depend on luck
let seed = Number(process.env.CHANCE) || 1;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
};
crypto.getRandomValues = a => {
  for (let k = 0; k < a.length; k++) a[k] = Math.random() * 2 ** 32;
  return a;
};

// Seat 0 (you) against one bot; everyone else is out. `you` and `bot` give each player's bet this round,
// chips behind and total in the hand; the bot is the one to act.
function spot({ bot, hole, board = '', you, me, raises, youHist = [], botHist = [] }) {
  const S = state.S,
    bd = board ? cards(board) : [];
  S.seats.forEach(p => Object.assign(p, handFields(), { stack: 1000, chips: tidyTarget(1000) }));
  const h = S.seats[0],
    b = S.seats[bot];
  Object.assign(h, {
    inHand: true,
    bet: you.bet,
    stack: you.stack,
    total: you.total,
    allIn: you.stack === 0,
    hist: youHist,
  });
  Object.assign(b, { inHand: true, bet: me.bet, stack: me.stack, total: me.total, hist: botHist });
  h.chips = tidyTarget(h.stack);
  b.chips = tidyTarget(b.stack);
  Object.assign(S, {
    board: bd,
    street: ['preflop', '', '', 'flop', 'turn', 'river'][bd.length],
    currentBet: Math.max(you.bet, me.bet),
    minRaise: Math.max(2, Math.abs(you.bet - me.bet)),
    raises,
    fullRaiseId: 1,
    dealer: 0,
    sbPos: 0,
    bbPos: bot,
    pfAgg: 0,
    prevAgg: 0,
    curAgg: 0,
    actor: bot,
    hand: 99,
  });
  const H = [];
  H[0] = cards('2c 3d');
  H[bot] = cards(hole);
  state.setH(H);
  return b;
}
const bots = () => state.S.seats.map((p, i) => ({ p, i })).filter(({ p }) => p.kind === 'bot');
function tally(bot, setup, n) {
  const out = { fold: 0, call: 0, raise: 0 };
  for (let k = 0; k < n; k++) {
    const b = spot({ bot, ...setup });
    const d = botDecide(b, bot);
    out[d.type === 'check' ? 'call' : d.type]++;
  }
  return out;
}

test('a stack that is all but in calls an all-in: 20 behind against 2000', () => {
  state.setSPEED(0);
  enterBots('practice');
  // before the flop: the bot 3-bet to 180 and has 20 left; you move in
  const pre = {
    hole: '7h 2d',
    you: { bet: 2000, stack: 0, total: 2000 },
    me: { bet: 180, stack: 20, total: 180 },
    raises: 4,
    youHist: [
      { s: 0, t: 'raise', r: 1, to: 6 },
      { s: 0, t: 'raise', r: 3, to: 2000 },
    ],
    botHist: [{ s: 0, t: 'raise', r: 2, to: 180 }],
  };
  // on the flop: 100 each before it, the bot bet 80 of its last 100; you raise all in
  const flop = {
    hole: '8s 8d',
    board: 'Kd 7c 2s',
    you: { bet: 2000, stack: 0, total: 2100 },
    me: { bet: 80, stack: 20, total: 180 },
    raises: 2,
    youHist: [
      { s: 0, t: 'raise', r: 1, to: 6 },
      { s: 3, t: 'raise', r: 1, to: 2000 },
    ],
    botHist: [
      { s: 0, t: 'call', r: 2, to: 6 },
      { s: 3, t: 'raise', r: 0, to: 80 },
    ],
  };
  for (const { p, i } of bots()) {
    for (const [name, setup] of [
      ['preflop', pre],
      ['flop', flop],
    ]) {
      const t = tally(i, setup, 12);
      assert.equal(
        t.fold,
        0,
        `${p.name} ${name}: 20 into a pot of 2000 is always called (${JSON.stringify(t)})`,
      );
    }
  }
});

test("a pair on the board is everyone's: ace high folds to a big river bet more than a real pair does", () => {
  enterBots('practice');
  const river = hole => ({
    hole,
    board: '9s 9d Kc 4h 2s',
    you: { bet: 100, stack: 800, total: 150 },
    me: { bet: 0, stack: 900, total: 50 },
    raises: 1,
    youHist: [
      { s: 0, t: 'raise', r: 1, to: 6 },
      { s: 3, t: 'check', r: 0, to: 0 },
      { s: 4, t: 'check', r: 0, to: 0 },
      { s: 5, t: 'raise', r: 0, to: 100 },
    ],
    botHist: [
      { s: 0, t: 'call', r: 2, to: 6 },
      { s: 3, t: 'check', r: 0, to: 0 },
      { s: 4, t: 'check', r: 0, to: 0 },
    ],
  });
  let ace = 0,
    king = 0,
    n = 0;
  for (const { i } of bots()) {
    const a = tally(i, river('Ah 7d'), 15),
      k = tally(i, river('Kh 7d'), 15);
    ace += a.call + a.raise;
    king += k.call + k.raise;
    n += 15;
  }
  assert.ok(
    ace / n < 0.5,
    `ace high on 99K42 calls a pot-sized river bet ${Math.round((ace / n) * 100)}% of the time`,
  );
  assert.ok(king > ace, `kings up calls more often than ace high (${king} vs ${ace} of ${n})`);
});

test('a lone pair on a four-flush board folds a big river bet more than on a dry board', () => {
  enterBots('practice');
  const river = board => ({
    hole: 'Ts 9s',
    board,
    you: { bet: 100, stack: 800, total: 150 },
    me: { bet: 0, stack: 900, total: 50 },
    raises: 1,
    youHist: [
      { s: 0, t: 'raise', r: 1, to: 6 },
      { s: 3, t: 'raise', r: 0, to: 10 },
      { s: 4, t: 'check', r: 0, to: 0 },
      { s: 5, t: 'raise', r: 0, to: 100 },
    ],
    botHist: [
      { s: 0, t: 'call', r: 2, to: 6 },
      { s: 3, t: 'call', r: 1, to: 10 },
      { s: 4, t: 'check', r: 0, to: 0 },
    ],
  });
  let wet = 0,
    dry = 0,
    n = 0;
  for (const { i } of bots()) {
    const w = tally(i, river('Kh Th 6h 2h 3c'), 60),
      d = tally(i, river('Kd Tc 6s 2h 3c'), 60);
    wet += w.call + w.raise;
    dry += d.call + d.raise;
    n += 60;
  }
  assert.ok(
    wet / n < 0.5,
    `second pair on a four-flush board calls a pot-sized river bet ${Math.round((wet / n) * 100)}% of the time`,
  );
  assert.ok(dry > 1.4 * wet, `the same pair calls more on a dry board (${dry} vs ${wet} of ${n})`);
});

test("All in from the bigger stack is the other player's whole stack", () => {
  enterBots('practice');
  const S = state.S,
    bot = bots()[0].i;
  // the bot raised to 180 and has 20 behind; you have 2000
  spot({
    bot,
    hole: 'Ah Kd',
    you: { bet: 2, stack: 2000, total: 2 },
    me: { bet: 180, stack: 20, total: 180 },
    raises: 2,
    botHist: [{ s: 0, t: 'raise', r: 1, to: 180 }],
  });
  S.actor = 0;
  S.currentBet = 180;
  const me = S.seats[0];
  assert.equal(canRaise(me), true);
  assert.equal(maxRaiseTo(me), 200, "as far as the bot's 200 can follow");
  doAction(me, 'raise', me.bet + me.stack);
  assert.equal(me.bet, 200, 'the raise stops at 200');
  assert.equal(me.stack, 2002 - 200, 'the rest stays in front of you');
  assert.equal(me.allIn, false);
  assert.match(me.last, /^全下 200/, 'it still reads All in');
  // with the bot all in for less than the bet, nobody can raise any more
  const b = S.seats[bot];
  b.bet = 200;
  b.stack = 0;
  b.allIn = true;
  assert.equal(canRaise(me), false);
});

// The six at one table while you fold everything: what each of them did, and that all of it was legal
async function watch(rules, hands) {
  state.setSPEED(0);
  enterBots('practice');
  const S = state.S,
    n = {};
  S.rules = rules;
  for (const p of S.seats)
    n[p.id || 'you'] = { hands: 0, plays: 0, raises: 0, limps: 0, opens: 0, openTo: 0, acts: 0, bets: 0 };
  setBrain((p, i) => {
    const d = botDecide(p, i),
      toCall = Math.max(0, S.currentBet - p.bet);
    assert.ok(['fold', 'check', 'call', 'raise'].includes(d.type), d.type);
    if (d.type === 'check') assert.equal(toCall, 0, 'a check only when there is nothing to call');
    if (d.type === 'fold' || d.type === 'call') assert.ok(toCall > 0, `${d.type} with nothing to call`);
    if (d.type === 'raise') {
      assert.ok(canRaise(p), 'may raise');
      assert.ok(
        Number.isInteger(d.to) && d.to >= minRaiseTo(p),
        `raises to ${d.to}, at least ${minRaiseTo(p)}`,
      );
    }
    if (S.board.length) {
      n[p.id].acts++;
      if (d.type === 'raise') n[p.id].bets++;
    } else if (S.raises === 1 && toCall) {
      if (d.type === 'call') n[p.id].limps++;
      if (d.type === 'raise') {
        n[p.id].opens++;
        n[p.id].openTo += Math.min(d.to, maxRaiseTo(p)) / 2;
      }
    }
    return d;
  });
  try {
    for (let h = 0; h < hands; h++) {
      for (const p of S.seats) Object.assign(p, { stack: 200, chips: tidyTarget(200) });
      const { hand } = S;
      await startHand();
      while (S.hand === hand) {
        // or once you have said whether you straddle in it
        const you = S.seats.findIndex(p => p.kind === 'human');
        if (S.street === 'idle' && S.ask) castStraddle(you, false);
        else assert.ok(runNextTimer(), 'the hand after new seats comes by itself');
        await null; // startHand is async
      }
      const you = S.seats.findIndex(p => p.kind === 'human'),
        p = S.seats[you];
      for (let k = 0; S.street !== 'done'; k++) {
        assert.ok(k < 2000, 'the hand ends');
        if (S.runout && S.runout.stage === 'vote') castVote(you, 1);
        if (S.actor === you && BETTING.includes(S.street) && !p.folded && !p.allIn) {
          doAction(p, p.bet < S.currentBet ? 'fold' : 'check');
          proceed();
        } else if (!runNextTimer()) break;
      }
      for (const p of S.seats) {
        const c = n[p.id || 'you'];
        c.hands++;
        if (p.vp) c.plays++;
        if (p.pr) c.raises++;
      }
    }
  } finally {
    setBrain(botDecide);
  }
  return n;
}
test('six bots at one table: legal actions only, two tight and four loose, each like itself', async () => {
  const n = await watch({}, 1000);
  const plays = id => n[id].plays / n[id].hands,
    raises = id => n[id].raises / n[id].hands,
    open = id => n[id].openTo / n[id].opens,
    bets = id => n[id].bets / n[id].acts,
    says = JSON.stringify(n);
  const { JOE, SC, ST, TURING, KMETSCH, DWAN } = BOT;
  for (const id of [SC, KMETSCH]) assert.ok(plays(id) < 0.24, `tight: ${id} ${says}`);
  for (const id of [JOE, ST, TURING, DWAN]) assert.ok(plays(id) > 0.21, `loose: ${id} ${says}`);
  assert.ok(raises(SC) < 0.1 && n[SC].limps > 10, `sc limps and hardly ever raises: ${says}`);
  assert.ok(raises(KMETSCH) > 0.6 * plays(KMETSCH), `Kmetsch raises most of what it plays: ${says}`);
  assert.ok(plays(DWAN) > Math.max(plays(TURING), plays(KMETSCH), plays(SC)), `dwan plays the most: ${says}`);
  for (const id of [ST, TURING, KMETSCH, DWAN]) assert.ok(open(JOE) > open(id), `Joe opens biggest: ${says}`);
  for (const id of [JOE, DWAN]) assert.ok(bets(id) > 1.3 * bets(SC), `Joe and dwan bet, sc doesn't: ${says}`);
  for (const id of [JOE, TURING, KMETSCH, DWAN])
    assert.ok(n[id].limps < 0.03 * n[id].hands, `${id} doesn't limp: ${says}`);
});

test('the squid game: with squids to win the bots play many more hands, each still like itself', async () => {
  const off = await watch({}, 400),
    on = await watch({ squid: true, straddle: true }, 400),
    plays = (n, ...ids) => ids.reduce((sum, id) => sum + n[id].plays / n[id].hands, 0) / ids.length,
    all = Object.values(BOT),
    says = JSON.stringify([off, on]);
  const { JOE, SC, ST, TURING, KMETSCH, DWAN } = BOT;
  assert.ok(plays(on, ...all) > 1.2 * plays(off, ...all), says);
  assert.ok(plays(on, JOE, DWAN) > plays(on, ST, TURING), `Joe and dwan play the most: ${says}`);
  assert.ok(plays(on, ST, TURING) > plays(on, SC, KMETSCH), `sc and Kmetsch the least: ${says}`);
  const others = all.filter(id => id !== SC).reduce((sum, id) => sum + on[id].raises, 0) / 5;
  assert.ok(on[SC].raises < 0.65 * others, `sc is timid: ${says}`);
});

test('what a pot is worth beside its chips: the difference its squids make at the end of the round', () => {
  enterBots('practice');
  const S = state.S,
    [you, joe, sc] = S.seats;
  assert.equal(prizeOf(0), 0, 'nothing without the squid game');
  for (const p of S.seats) Object.assign(p, handFields(), { inHand: true });
  // the last two squids: whoever wins this pot ends the round. You and Joe have none, the others are worth 6, 2, 2, 1, 1
  const got = { local: 0, [joe.id]: 0, [sc.id]: 3 };
  S.seats.slice(3).forEach((p, k) => (got[p.id] = [2, 2, 1, 1][k]));
  S.squid = { round: 1, total: 11, left: 2, more: 0, got, over: false };
  const rivals = (...who) => S.seats.forEach(p => (p.folded = !who.includes(p)));
  const about = (i, squids, what) =>
    assert.ok(Math.abs(prizeOf(i) - 2 * squids) < 1e-6, `${what}: ${prizeOf(i)}`);
  rivals(you, joe);
  about(0, 2 + 14, 'against Joe you get his 2, or pay everyone 14');
  about(1, 2 + 14, 'and he you');
  rivals(you, sc);
  about(0, 2 + 26, 'sc would have five, worth 20: 26 to pay');
  about(2, 2 * 20 - 6, 'who gets 20 from two players, or 6 from the one who is left');
  // at the start of a round it is about the same for everyone
  S.squid = { round: 1, total: 11, left: 11, more: 0, got: Object.fromEntries(Object.keys(got).map(k => [k, 0])), over: false }; // prettier-ignore
  rivals(...S.seats);
  const all = S.seats.map((p, i) => prizeOf(i) / 2);
  assert.ok(Math.min(...all) > 5 && Math.max(...all) < 2 * Math.min(...all), all.join());
  S.squid.over = true;
  assert.equal(prizeOf(0), 0, 'nothing once it is settled');
});

test('a hand counts as one so much better: the starting hand nearest to a place', () => {
  for (const hole of ['Ah Ad', 'Kh Qh', 'Kh Qd', '8c 7c', '7h 2d']) {
    const place = startPlace(cards(hole)),
      near = handAt(place);
    assert.notEqual(near[0], near[1]);
    assert.ok(Math.abs(startPlace(near) - place) < 1e-9, hole);
    assert.ok(Math.abs(startPlace(handAt(place / 2)) - place / 2) < 0.01, hole);
  }
});

test('抓位: the bots take the straddle for the big blind, and raise over it by more', async () => {
  await deal({ straddle: true }, { dealer: 4 });
  castStraddle(0, true);
  const S = state.S;
  const seen = i => look(i, state.H[i], kindOf),
    style = { n: 5, open: 3, big: 0 };
  assert.equal(S.currentBet, 4);
  assert.deepEqual(
    [S.strPos, S.bbPos, S.sbPos, S.dealer].map(i => seen(i).seat),
    [6, 5, 5, 0],
  );
  const dealer = seen(S.dealer),
    blind = seen(S.bbPos);
  assert.equal(choices(dealer, style)[1], null, 'who never just calls the blind does not call the straddle');
  assert.equal(choices(blind, style)[1], 2, 'a blind may');
  assert.equal(choices(dealer, style)[2], 4.5, 'three big blinds and a half more');
});

test('reads: how a player has played so far decides what kind of player the bots see', () => {
  enterBots('practice');
  const S = state.S,
    you = S.seats[0],
    read = st => {
      S.stats = { [you.uid]: { h: 200, ...st } };
      return kindOf(you);
    };
  assert.equal(read({ h: 0 }), 0, 'nobody knows a new player');
  assert.equal(read({ vp: 48, pr: 32, pa: 100, pb: 36, fbo: 60, fbf: 27 }), 0, 'an ordinary regular');
  assert.equal(
    read({ vp: 110, pr: 8, pa: 160, pb: 20, fbo: 90, fbf: 20 }),
    1,
    'plays everything, raises nothing',
  );
  assert.equal(read({ vp: 18, pr: 12, pa: 40, pb: 12, fbo: 30, fbf: 20 }), 2, 'waits for a very good hand');
  assert.equal(read({ vp: 170, pr: 120, pa: 200, pb: 130, fbo: 60, fbf: 5 }), 3, 'bets everything');
  assert.equal(read({ vp: 80, pr: 56, pa: 130, pb: 65, fbo: 60, fbf: 24 }), 4, 'loose and aggressive');
});
