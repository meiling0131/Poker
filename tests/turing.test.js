// Turing at the 单挑 (heads-up) practice table, run headless with its real WebAssembly engine and blueprints
// (js/turing/): you and Turing alone, Turing plays every one of its actions from the engine (never what the other bots play by),
// the actions are legal, chips are conserved, and its engine takes each finished hand to learn from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runNextTimer } from '../tools/headless.js';
import { cards } from './helpers.js';
const state = await import('../js/state.js');
const { isTuring, loadTuringFrom, turingDecide, turingHandOver } = await import('../js/turing.js');
const { enterHU } = await import('../js/modes.js');
const { botDecide } = await import('../js/bots.js');
const { castVote, doAction, proceed, setBrain, startHand } = await import('../js/engine.js');
const { BETTING } = await import('../js/config.js');
const { myTurn } = await import('../js/table.js');

const read = f => fs.readFileSync(new URL('../js/turing/' + f, import.meta.url));

test('Turing loads its engine and its eleven blueprints', async () => {
  // 20 ms per re-solve (the page gives it a second): the test plays 120 hands on its own clock
  assert.equal(await loadTuringFrom(read('turing.wasm'), read('blueprints.bin'), 20), 11);
});

test('单挑: you and Turing alone; Turing plays from its engine, legally, and chips are conserved', async () => {
  state.setSPEED(0);
  await enterHU(); // the engine is in already: nothing to fetch
  let S = state.S;
  assert.equal(S.hu, true);
  assert.equal(S.seats.length, 2);
  assert.ok(isTuring(S.seats[1]), 'the other seat is Turing');
  let core = 0,
    mine = 0,
    its = 0,
    raises = 0;
  setBrain((p, i) => {
    core++;
    return botDecide(p, i);
  });
  S.seats[0].qBuy = 1;
  await startHand();
  const huge = [];
  const count = () => {
    // chips in, from the blinds on; an all in's size is counted in pots after a call
    const bb = S.stakes.bb,
      paid = S.seats.map((_, i) => (i === S.sbPos ? bb / 2 : bb)),
      deep = Math.min(...S.hstart) >= 40 * bb;
    for (const a of S.acts || []) {
      if (a.k === 1) {
        its++;
        if (a.t === 'raise') raises++;
        const pots = (Math.min(a.tot, S.hstart[0]) - paid[0]) / (2 * paid[0]);
        if (a.t === 'raise' && a.tot >= S.hstart[1] && deep && pots > 4)
          huge.push(`hand ${S.hand}, street ${a.s}: ${Math.round(pots)} pots`);
      } else mine++;
      paid[a.k] = a.tot;
    }
  };
  for (let guard = 0; state.S.hand <= 120 && guard < 4e5; guard++) {
    await null;
    S = state.S;
    const me = S.seats[0];
    if (S.runout && S.runout.stage === 'vote' && S.runout.voters.includes(0) && !S.runout.votes[0]) {
      castVote(0, 1);
      continue;
    }
    if (myTurn()) {
      const r = Math.random();
      doAction(
        me,
        r < 0.12 ? 'fold' : r < 0.75 ? 'call' : 'raise',
        Math.max(S.currentBet * 3, S.stakes.bb * 3),
      );
      proceed();
      continue;
    }
    if (S.street === 'done' || S.street === 'idle') {
      if (S.street === 'done') {
        count();
        assert.equal(turingHandOver(), 0, 'its engine takes the finished hand');
      }
      if (me.stack === 0) me.qBuy = 1;
      await startHand();
      continue;
    }
    if (BETTING.includes(S.street) && S.actor === 0) {
      proceed();
      continue;
    }
    if (!runNextTimer()) break;
  }
  assert.ok(state.S.hand > 100, `played ${state.S.hand} hands`);
  assert.equal(core, 0, 'Turing never fell back to what the other bots play by');
  assert.ok(its > 100 && mine > 100, `Turing acted ${its} times, you ${mine}`);
  assert.ok(raises > 10, 'Turing raises too');
  // you call three times in four: that says nothing of what you do facing a bet of many pots
  assert.ok(huge.length <= 2, `Turing moves in for many pots: ${huge.join('; ')}`);
  const bought = Object.values(state.S.book).reduce((a, b) => a + b.in - b.out, 0);
  assert.equal(
    state.S.seats.reduce((a, p) => a + p.stack + p.total, 0),
    bought,
    'chips are conserved',
  );
});

// a hand of 100 big blinds each at a new 单挑 table: Turing, on the button, limped, both checked down to the river of
// K♠ J♦ 8♣ 5♥ 2♠, and there you bet so many times the pot. What Turing does with `hole`
const RIVER = cards('Ks Jd 8c 5h 2s');
async function facing(pots, hole) {
  await enterHU();
  state.S.seats[0].qBuy = 1;
  await startHand();
  const S = state.S,
    [you, it] = S.seats,
    bb = S.stakes.bb,
    bet = Math.min(99, 2 * pots) * bb;
  Object.assign(S, { board: [...RIVER], street: 'river', sbPos: 1, bbPos: 0, dealer: 1, actor: 1 });
  Object.assign(S, { hstart: [100 * bb, 100 * bb], currentBet: bet, minRaise: bet });
  Object.assign(you, { stack: 99 * bb - bet, bet, total: bb + bet, allIn: bet === 99 * bb });
  Object.assign(it, { stack: 99 * bb, bet: 0, total: bb, allIn: false, actedStreet: false });
  const checks = [1, 2].flatMap(s => [0, 1].map(k => ({ k, s, t: 'check', tot: bb })));
  S.acts = [{ k: 1, s: 0, t: 'call', tot: bb }, { k: 0, s: 0, t: 'check', tot: bb }, ...checks];
  S.acts.push({ k: 0, s: 3, t: 'raise', tot: bb + bet });
  state.H[1] = cards(hole);
  return turingDecide(it, 1).type;
}

test('on the river Turing takes a bet of many pots for a strong hand: a pair of jacks folds, three kings do not', async () => {
  for (const pots of [5, 20, 49.5])
    assert.equal(await facing(pots, 'Jh 3c'), 'fold', `the pair of jacks facing ${pots} pots`);
  for (const pots of [5, 20, 49.5])
    assert.notEqual(await facing(pots, 'Kd Kh'), 'fold', `three kings facing ${pots} pots`);
  // a usual bet is still for its engine to judge
  assert.notEqual(await facing(0.5, 'Jh 3c'), 'fold', 'the pair of jacks facing half the pot');
});
