// Your buttons at a practice table, run headless (see tools/headless.js): what a call, the raise slider and chips pushed
// by hand put in when the stack holds only 25s, the second tap before Fold and All in, what is chosen ahead of the
// turn, 整理, and how your own action shows at once at a table the server deals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { proceed, startHand, doAction } = await import('../js/engine.js');
const actions = await import('../js/actions.js');
const state = await import('../js/state.js');
const { BETTING } = await import('../js/config.js');
const { csum, tidied } = await import('../js/chips.js');
const { canRaise, maxRaiseTo, minRaiseTo, myTurn } = await import('../js/table.js');
state.view.renderHero = () => {}; // no page to draw on

// Play the bots' turns until it is yours and `ok` holds; check whenever that is free and `ok` doesn't hold yet.
async function myDecision(ok) {
  for (let guard = 0; guard < 2e5; guard++) {
    await null;
    const S = state.S,
      me = S.seats[0];
    if (myTurn()) {
      if (ok(me, S)) return me;
      doAction(me, S.currentBet > me.bet ? 'fold' : 'check');
      proceed();
      continue;
    }
    if (S.street === 'done' || S.street === 'idle') {
      if (me.stack === 0) me.qBuy = 1;
      await startHand();
      continue;
    }
    if (S.runout && S.runout.stage === 'vote') {
      for (const i of S.runout.voters) S.runout.votes[i] = 1;
    }
    if (!runNextTimer()) break;
  }
  throw new Error('never got the decision');
}
// a stack of 25s only (pots won in 25s), nothing small to make change with
const allTwentyFives = me => {
  me.stack = 200;
  me.chips = { 1: 0, 5: 0, 10: 0, 25: 8 };
};

test('Call goes in at once; with only 25s it takes change back and does not raise to 25', async () => {
  state.setSPEED(0);
  enterBots('practice');
  state.S.seats[0].qBuy = 1;
  await startHand();
  const me = await myDecision(
    (p, S) => BETTING.includes(S.street) && S.currentBet - p.bet > 0 && S.currentBet - p.bet < 25,
  );
  allTwentyFives(me);
  const S = state.S,
    cur = S.currentBet,
    before = me.bet;
  actions.callNow();
  assert.equal(me.bet, cur, 'matched the bet');
  assert.equal(S.currentBet, cur, 'nobody raised');
  assert.equal(me.stack, 200 - (cur - before));
  assert.equal(csum(me.chips), me.stack, 'the change came back as chips');
});

test('the raise slider raises to its amount with 25s, not to the chips it picked', async () => {
  const me = await myDecision((p, S) => BETTING.includes(S.street) && canRaise(p) && minRaiseTo(p) <= 37);
  allTwentyFives(me);
  const S = state.S;
  actions.openSizer();
  assert.equal(actions.RAISE_AT, minRaiseTo(me), 'it opens at the least');
  actions.setRaiseAt(37);
  assert.equal(csum(state.PUSH), 50, 'two 25s lie in front of you');
  const b = actions.pushedBet(me);
  assert.deepEqual([b.type, b.to, b.change], ['raise', 37, 50 - (37 - me.bet)]);
  actions.placeBet();
  assert.equal(me.bet, 37);
  assert.equal(S.currentBet, 37);
  assert.equal(csum(me.chips), me.stack);
});

test('chips you push yourself are the bet: two 25s raise to 50', async () => {
  const me = await myDecision(
    (p, S) => BETTING.includes(S.street) && canRaise(p) && minRaiseTo(p) <= 50 && p.bet === 0,
  );
  allTwentyFives(me);
  actions.pushChip(25);
  assert.ok(actions.sizerIsOpen(), 'the first chip opens the sizer');
  actions.pushChip(25);
  const b = actions.pushedBet(me);
  assert.deepEqual([b.type, b.to, b.change], ['raise', 50, 0]);
  actions.placeBet();
  assert.equal(me.bet, 50);
});

test('chips past a call but short of a raise are a call with change; taking the last one back closes the sizer', async () => {
  const me = await myDecision(
    (p, S) =>
      BETTING.includes(S.street) &&
      S.currentBet - p.bet > 0 &&
      S.currentBet - p.bet < 25 &&
      minRaiseTo(p) > p.bet + 25,
  );
  allTwentyFives(me);
  const S = state.S,
    toCall = S.currentBet - me.bet,
    cur = S.currentBet;
  actions.pushChip(25);
  actions.pushChip(25, -1);
  assert.equal(actions.sizerIsOpen(), false);
  actions.pushChip(25);
  const b = actions.pushedBet(me);
  assert.deepEqual([b.type, b.amount, b.change], ['call', toCall, 25 - toCall]);
  actions.placeBet();
  assert.equal(me.bet, cur);
  assert.equal(S.currentBet, cur);
});

test('Fold and All in ask once more; 取消 leaves you in the hand', async () => {
  let me = await myDecision((p, S) => BETTING.includes(S.street) && S.currentBet > p.bet);
  actions.fold();
  assert.ok(actions.pendingIsCurrent(), 'Fold waits for the second tap');
  assert.equal(me.folded, false);
  actions.cancelAction();
  assert.equal(me.folded, false);
  actions.fold();
  actions.confirmAction();
  assert.equal(me.folded, true);

  me = await myDecision((p, S) => BETTING.includes(S.street) && canRaise(p) && p.stack > 0);
  const bet = me.bet;
  actions.openSizer();
  actions.setRaiseAt(Infinity);
  const most = maxRaiseTo(me);
  assert.deepEqual([actions.RAISE_AT, actions.pushedBet(me).allIn], [most, true]);
  actions.placeBet();
  assert.ok(actions.pendingIsCurrent(), 'All in waits for the second tap');
  assert.equal(me.bet, bet, 'nothing went in yet');
  actions.confirmAction();
  assert.equal(me.bet, most);
});

test('a call that takes your whole stack asks once more', async () => {
  const me = await myDecision((p, S) => BETTING.includes(S.street) && S.currentBet - p.bet > 1);
  me.stack = 1;
  me.chips = { 1: 1, 5: 0, 10: 0, 25: 0 };
  actions.callNow();
  assert.ok(actions.pendingIsCurrent());
  assert.equal(me.allIn, false);
  actions.confirmAction();
  assert.equal(me.allIn, true);
  assert.equal(me.stack, 0);
});

test('chosen ahead: with a bet to match, the button says so, and it is dropped if the bet changes', async () => {
  const me = await myDecision(
    (p, S) => BETTING.includes(S.street) && S.currentBet > p.bet && p.stack > S.currentBet,
  );
  const S = state.S,
    n = S.currentBet - me.bet;
  assert.deepEqual(
    actions.preOptions(me).map(o => o.label),
    ['弃牌', `跟注 ${n}`, '跟任何注'],
    'never "过牌" for something that calls',
  );
  const actor = S.actor;
  S.actor = -1;
  actions.setPre('call');
  S.currentBet += 10;
  actions.runPre();
  assert.equal(actions.PRE, null);
  S.currentBet = me.bet;
  assert.deepEqual(
    actions.preOptions(me).map(o => o.label),
    ['过牌/弃牌', '过牌', '跟任何注'],
  );
  // 过牌 for the next street, chosen while this one's bet is matched: it still stands when that street opens
  const { bet } = me;
  actions.setPre('call');
  me.bet = S.currentBet = 0;
  actions.runPre();
  assert.equal(actions.PRE.kind, 'call');
  actions.setPRE(null);
  me.bet = bet;
  S.currentBet = me.bet + n;
  S.actor = actor;
});

test('the slider: even stops, exact at each, whole chips between, and there and back', async () => {
  const me = await myDecision((p, S) => BETTING.includes(S.street) && canRaise(p) && p.stack > 60);
  const stops = actions.raiseStops(me),
    last = stops.length - 1;
  assert.equal(stops[0].v, minRaiseTo(me));
  assert.equal(stops[last].v, maxRaiseTo(me));
  assert.ok(stops.every((s, i) => !i || s.v > stops[i - 1].v));
  stops.forEach((s, i) => {
    assert.equal(actions.amountAt(stops, i / last), s.v);
    assert.equal(actions.atOf(stops, s.v), i / last);
  });
  let was = 0;
  for (let k = 0; k <= 200; k++) {
    const v = actions.amountAt(stops, k / 200);
    assert.ok(Number.isInteger(v) && v >= was, `${v} after ${was}`);
    was = v;
  }
  const one = [{ k: 'min', v: 9 }];
  assert.deepEqual([actions.amountAt(one, 0.7), actions.atOf(one, 9)], [9, 0], 'nothing to choose');
});

test('整理 works in the middle of a hand, on your turn too, and puts the picked chips back', async () => {
  const me = await myDecision((p, S) => BETTING.includes(S.street) && p.stack > 0);
  allTwentyFives(me);
  actions.pushChip(25);
  assert.ok(csum(state.PUSH) > 0, 'chips picked');
  await actions.tidy();
  assert.equal(csum(state.PUSH), 0, 'picked chips went back');
  assert.deepEqual(me.chips, tidied({ 1: 0, 5: 0, 10: 0, 25: 8 }));
  assert.equal(csum(me.chips), 200);
  assert.ok(myTurn(), 'still your turn');
});

test('at a table the server deals, your action shows at once and goes out with the turn it was played on', async () => {
  const me = await myDecision(
    (p, S) => BETTING.includes(S.street) && S.currentBet > p.bet && p.stack > S.currentBet - p.bet,
  );
  const S = state.S,
    turn = S.turn,
    hand = S.hand,
    cur = S.currentBet,
    stack = me.stack,
    bet = me.bet;
  const sent = [];
  const realRef = state.myRef;
  state.setmyRef({
    update: async v => {
      sent.push(v);
    },
  });
  state.M.host = false;
  try {
    actions.callNow();
    assert.deepEqual(
      sent.map(v => [v.act.type, v.act.turn, v.act.hand]),
      [['call', turn, hand]],
      'sent once, for the turn it was played on',
    );
    assert.equal(me.bet, cur, 'the call is on the table already');
    assert.equal(me.stack, stack - (cur - bet), 'and out of the stack');
    assert.equal(S.actor, -1, 'nobody is to act until the server says who');
    assert.equal(myTurn(), false);
    actions.callNow();
    assert.equal(sent.length, 1, 'a second tap sends nothing');
  } finally {
    state.M.host = true;
    state.setmyRef(realRef);
  }
});
