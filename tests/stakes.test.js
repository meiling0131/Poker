// Every stake has chips of its own (js/settings.js, js/chips.js). Whole hands with all of them: you by your own buttons,
// the slider and chips pushed one by one, the bots by themselves, the squid game's fines and the straddle on top. After
// every single step each stack and each bet has to be what its chips come to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { DV, STEP, UNIT, csum, tidyTarget } from '../js/chips.js';
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { castVote, doAction, proceed, resumeTurn, startHand } = await import('../js/engine.js');
const actions = await import('../js/actions.js');
const state = await import('../js/state.js');
const { PRESETS, applyPreset } = await import('../js/settings.js');
const { canRaise, maxRaiseTo, myTurn } = await import('../js/table.js');
state.view.renderHero = () => {}; // no page to draw on

const S = () => state.S,
  me = () => S().seats.find(p => p.kind === 'human'),
  rnd = n => Math.floor(Math.random() * n),
  small = PRESETS.map((p, i) => [`${p.sb}/${p.bb}`, i]);
const bought = () => Object.values(S().book).reduce((a, b) => a + b.in - b.out, 0);

function check() {
  const live = !['idle', 'done'].includes(S().street),
    all = [S().potChips, ...S().seats.flatMap(p => [p.chips, p.betChips])];
  let inPot = 0;
  for (const p of S().seats) {
    assert.equal(csum(p.chips), p.stack, 'a stack is its chips');
    if (live) assert.equal(csum(p.betChips), p.bet, 'and so is a bet');
    assert.ok(p.stack % UNIT === 0 && p.bet % UNIT === 0);
    inPot += p.total;
  }
  if (live) {
    const bets = S().seats.reduce((a, p) => a + p.bet, 0);
    assert.equal(csum(S().potChips) + bets, inPot, 'and the pot');
  }
  for (const c of all)
    for (const d in c) {
      assert.ok(Number.isInteger(c[d]) && c[d] >= 0, JSON.stringify(c));
      if (c[d]) assert.ok(DV.includes(Number(d)) || (DV.at(-1) === 2 && d === '1'), JSON.stringify(c));
    }
}
// your turn: any of the ways there are to play it
function play() {
  const p = me(),
    how = rnd(8);
  if (how < 3 || !canRaise(p)) actions.callNow();
  else if (how < 5) {
    actions.openSizer();
    const stops = actions.raiseStops(p),
      to = rnd(4) ? actions.amountAt(stops, Math.random()) : stops[rnd(stops.length)].v;
    for (const s of stops.slice(1, -1)) assert.equal(s.v % STEP, 0, 'the slider stops at round amounts');
    actions.setRaiseAt(to);
    assert.equal(actions.RAISE_AT, to);
    assert.ok(csum(state.PUSH) >= to - p.bet && DV.every(d => state.PUSH[d] <= p.chips[d]));
    const { type, to: said } = actions.pushedBet(p);
    assert.deepEqual([type, said], ['raise', to]);
    actions.placeBet();
    if (actions.pendingIsCurrent()) actions.confirmAction();
    assert.equal(p.bet, to);
    return;
  } else if (how < 7) {
    for (let k = 1 + rnd(9); k; k--) {
      const has = DV.filter(d => p.chips[d] > (actions.sizerIsOpen() ? state.PUSH[d] : 0));
      if (has.length) actions.pushChip(has[rnd(has.length)]);
    }
    if (actions.pushedBet(p).type) actions.placeBet();
    else actions.fold();
  } else if (rnd(2)) {
    actions.openSizer();
    actions.setRaiseAt(Infinity);
    assert.equal(actions.RAISE_AT, maxRaiseTo(p), 'all in is the whole stack, to the last chip');
    actions.placeBet();
  } else actions.fold();
  if (actions.pendingIsCurrent()) actions.confirmAction();
}
async function playHand() {
  if (me().stack === 0) me().qBuy = 1;
  const { hand } = S();
  if (S().ask && rnd(4)) actions.straddle(rnd(2) > 0);
  else await startHand();
  while (S().hand === hand) {
    await null;
    // the deal waits for you to say whether you straddle
    if (S().street === 'idle' && S().ask) actions.straddle(rnd(2) > 0);
    else assert.ok(runNextTimer());
  }
  for (const p of S().seats)
    if (![1, 3].includes(p.stack))
      assert.ok(!(p.chips[1] > 0) || DV.includes(1), 'nothing loose to start with');
  check();
  for (let guard = 0; guard < 1e5 && S().street !== 'done'; guard++) {
    await null;
    const R = S().runout,
      m = S().seats.indexOf(me());
    if (R?.stage === 'vote' && R.voters.includes(m) && !R.votes[m]) castVote(m, 1 + rnd(2));
    else if (myTurn()) play();
    else assert.ok(runNextTimer());
    check();
  }
  assert.equal(
    S().seats.reduce((a, p) => a + p.stack, 0),
    bought(),
    'no chip appears or is lost',
  );
}
for (const [name, i] of small)
  test(`${name}: two hundred hands, and every stack, bet and pot is what its chips come to`, async () => {
    applyPreset(i);
    state.setSPEED(0);
    enterBots('practice');
    S().rules = { squid: true, straddle: true };
    let odd = 0,
      straddled = 0;
    for (let n = 0; n < 200; n++) {
      await playHand();
      if (S().strPos >= 0) straddled++;
      odd += S().seats.filter(p => p.stack % STEP).length;
      if (rnd(3) === 0) actions.tidy();
    }
    assert.ok(straddled > 10);
    if (i === 1)
      assert.ok(odd > 50, 'at 2/5 stacks are any number'); // so the loose ones have been there as well
    else assert.equal(odd, 0);
  });

test('all in with a stack that is no round number leaves nothing behind', async () => {
  for (const [, i] of small)
    for (const stack of [1002, 1003, 497, 499]) {
      applyPreset(i);
      state.setSPEED(0);
      enterBots('practice');
      S().seats.forEach(p => Object.assign(p, { stack: 2000, chips: tidyTarget(2000) }));
      Object.assign(me(), { stack, chips: tidyTarget(stack) });
      S().dealerKey = me().uid;
      await startHand();
      while (!myTurn()) assert.ok(runNextTimer());
      actions.openSizer();
      actions.setRaiseAt(Infinity);
      assert.equal(actions.RAISE_AT, stack);
      actions.placeBet();
      actions.confirmAction();
      assert.deepEqual([me().bet, me().stack, me().allIn, csum(me().chips)], [stack, 0, true, 0]);
    }
});

test('a table saved before its stakes had chips of their own carries on with the right ones', async () => {
  for (const [, i] of small) {
    applyPreset(i);
    state.setSPEED(0);
    enterBots('practice');
    S().rules = { squid: true };
    me().qBuy = 1;
    await startHand();
    while (!myTurn()) assert.ok(runNextTimer());
    // as it was: 1s, 5s, 10s and 25s at every table
    const was = x => ({
      1: x % 5,
      5: Math.floor((x % 10) / 5),
      10: Math.floor((x % 50) / 10),
      25: 2 * Math.floor(x / 50),
    });
    for (const p of S().seats) {
      p.chips = was(p.stack);
      p.betChips = was(p.bet);
    }
    S().potChips = was(csum(S().potChips));
    S().squid.pool = was(0);
    resumeTurn();
    check();
    actions.callNow();
    check();
    for (let guard = 0; guard < 1e5 && S().street !== 'done'; guard++) {
      await null;
      if (myTurn()) {
        doAction(me(), 'fold');
        proceed();
      } else assert.ok(runNextTimer());
      check();
    }
    for (let n = 0; n < 5; n++) await playHand();
  }
});
