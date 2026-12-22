// 鱿鱼游戏 (js/squid.js), the seat draw after two rounds of it, and 抓位, the straddle: played by the real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { castVote, doAction, proceed, startHand } = await import('../js/engine.js');
const state = await import('../js/state.js');
const { bookKey, canRaise, minRaiseTo, myTurn, setOnChips } = await import('../js/table.js');
const { csum, tidyTarget } = await import('../js/chips.js');
const { fineNow, leaveFine, nextPot, squidsOf, times, worth } = await import('../js/squid.js');

const S = () => state.S;
const total = () =>
  S().seats.reduce((a, p) => a + p.stack + (S().street === 'done' || S().street === 'idle' ? 0 : p.total), 0);
const bought = () => Object.values(S().book).reduce((a, b) => a + b.in - b.out, 0);
function table(rules) {
  state.setSPEED(0);
  enterBots('practice');
  S().rules = rules;
  S().seats[0].qBuy = 1;
}
const mine = () => S().seats.find(p => p.kind === 'human');
// plays the hand under way to its end: you by `act`, the bots by themselves
async function playOut(act = () => 'call') {
  for (let guard = 0; guard < 1e5 && S().street !== 'done'; guard++) {
    await null;
    const R = S().runout,
      me = S().seats.indexOf(mine());
    if (R && R.stage === 'vote' && R.voters.includes(me) && !R.votes[me]) castVote(me, 1);
    else if (myTurn()) {
      doAction(mine(), act());
      proceed();
    } else if (!runNextTimer()) break;
  }
  assert.equal(S().street, 'done');
}
// true when new seats were drawn first
async function nextHand() {
  if (mine().stack === 0) mine().qBuy = 1;
  const { hand } = S();
  await startHand();
  const drawn = S().hand === hand;
  assert.equal(!!S().drawn, drawn);
  while (S().hand === hand) assert.ok(runNextTimer(), 'the hand after a draw comes by itself'); // (async) startHand
  return drawn;
}

test('what squids are worth, and how many a pot gives', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map(times), [1, 1, 2, 2, 4, 4, 8, 8, 16, 16]);
  assert.deepEqual([0, 1, 2, 3, 5, 7, 9].map(worth), [0, 1, 2, 6, 20, 56, 144]);
  const pot = (left, more = 0) => nextPot({ total: 11, left, more });
  assert.equal(pot(11), 2, 'the first pot gives two');
  assert.equal(pot(11, 1), 3, 'and one more after a split pot');
  assert.equal(pot(9), 1);
  assert.equal(pot(9, 2), 3);
  assert.equal(pot(3), 1, 'which leaves two for the last');
  assert.equal(pot(2), 2);
  assert.equal(pot(1, 0), 1);
  assert.equal(pot(3, 4), 3, 'never more than there are');
});

test('a hundred hands: every squid is won, fines are paid in full, the books balance and the seats are drawn', async () => {
  table({ squid: true });
  const seen = { rounds: 0, draws: 0, splits: 0, fines: 0, early: 0 };
  let pot = 0; // of every hand's own money, what is still inside
  setOnChips((kind, p, amt) => {
    if (kind === 'done') {
      assert.equal(pot, 0, 'what goes into a hand comes out of it');
      return;
    }
    if (kind === 'rebuy') return;
    pot += ['won', 'back', 'prize'].includes(kind) ? -amt : amt;
  });
  let order = '',
    round = 0;
  for (let n = 0; n < 100; n++) {
    const drawn = await nextHand(),
      q = S().squid;
    assert.ok(q, 'there is always a round on');
    if (drawn) {
      seen.draws++;
      assert.equal(q.round, 1, 'two new rounds after a draw');
      const now = S().seats.map(bookKey).join();
      assert.deepEqual(now.split(',').sort(), order.split(',').sort(), 'the same people');
      assert.notEqual(now, order, 'in other seats');
    }
    order = S().seats.map(bookKey).join();
    if (q.left === q.total && !q.more) {
      assert.equal(q.total, 11, 'four more than there are players');
      assert.equal(q.round, round === 1 ? 2 : 1);
      round = q.round;
      assert.ok(S().seats.every(p => squidsOf(p) === 0));
    }
    const gives = nextPot(q),
      had = Object.values(q.got).reduce((a, b) => a + b, 0);
    assert.equal(had, q.total - q.left);
    await playOut();
    const won = S().seats.filter(p => p.pots.includes(0)),
      has = Object.values(q.got).reduce((a, b) => a + b, 0);
    if (won.length === 1) {
      assert.equal(has, had + gives);
      assert.deepEqual(q.last, { k: bookKey(won[0]), n: gives });
    } else {
      seen.splits++;
      assert.equal(has, had);
      assert.equal(
        nextPot(q),
        Math.min(q.left, q.left <= 2 ? q.left : gives + 1),
        'the next pot gives one more',
      );
    }
    const without = S().seats.filter(p => squidsOf(p) === 0);
    assert.equal(q.over, q.left === 0 || without.length <= 1);
    if (q.over) {
      seen.rounds++;
      if (q.left) seen.early++;
      const each = fineNow();
      for (const p of without) {
        seen.fines++;
        if (p.kind === 'bot') assert.equal(p.fine, -each, 'a bot pays all of it');
        else assert.ok(p.fine <= 0 && -p.fine <= each);
      }
      assert.equal(
        S().seats.reduce((a, p) => a + p.fine, 0),
        0,
        'what some pay the others get',
      );
      // each in the proportion of what theirs are worth
      const paid = -without.reduce((a, p) => a + p.fine, 0);
      for (const p of S().seats)
        if (squidsOf(p) > 0)
          assert.ok(Math.abs(p.fine - (paid * 2 * worth(squidsOf(p))) / each) <= without.length, 'its share');
      assert.equal(csum(q.pool), 0);
    } else assert.ok(S().seats.every(p => p.fine === 0));
    assert.equal(total(), bought(), 'no chip appears or is lost');
    assert.ok(S().seats.every(p => csum(p.chips) === p.stack));
  }
  setOnChips(null);
  assert.ok(seen.rounds > 8 && seen.draws > 3 && seen.fines > 8, JSON.stringify(seen));
  assert.ok(seen.draws === Math.floor(seen.rounds / 2) || seen.draws === Math.floor((seen.rounds - 1) / 2));
});

test('the squid game off: nobody is asked for anything', async () => {
  table({});
  for (let n = 0; n < 12; n++) {
    assert.ok(!(await nextHand()), 'everyone keeps their seat');
    await playOut();
    assert.equal(S().squid, null);
    assert.ok(S().seats.every(p => p.fine === 0));
  }
});

test('getting up without a squid costs what the round has cost so far, and no more than you have', async () => {
  table({ squid: true });
  await nextHand();
  const q = S().squid,
    me = mine();
  assert.equal(leaveFine(me), 0, 'nobody has any yet');
  Object.assign(
    q.got,
    Object.fromEntries(
      S()
        .seats.slice(1, 4)
        .map((p, i) => [bookKey(p), i + 1]),
    ),
  ); // 1, 2 and 3
  q.left = 5;
  assert.equal(leaveFine(me), 2 * (1 + 2 + 6));
  me.stack = 7;
  assert.equal(leaveFine(me), 7);
  q.got[bookKey(me)] = 1;
  assert.equal(leaveFine(me), 0, 'who has one can go');
  q.got[bookKey(me)] = 0;
  S().closing = true;
  assert.equal(leaveFine(me), 0, 'and so can everyone at the end of the day');
});

// Everyone at the table plays by the test. Where: whose turn it is.
async function deal(rules, { stacks = {}, seats = 7, dealer = 5 } = {}) {
  state.setSPEED(0);
  enterBots('practice');
  S().rules = rules;
  S().seats.length = seats;
  S().seats.forEach((p, i) =>
    Object.assign(p, { stack: stacks[i] ?? 200, chips: tidyTarget(stacks[i] ?? 200) }),
  );
  S().dealerKey = bookKey(S().seats[(dealer + seats - 1) % seats]);
  await startHand();
}
function act(type, to) {
  while (S().actor < 0 && S().street !== 'done') runNextTimer();
  clearTimeout(state.TT);
  state.setGEN(state.GEN + 1); // the bots' own timers mean nothing now
  const seat = S().actor;
  doAction(S().seats[seat], type, to);
  proceed();
  return seat;
}

test('抓位: the seat after the big blind puts in two of them and acts last before the flop', async () => {
  await deal({ straddle: true });
  const { seats, sbPos, bbPos, strPos } = S();
  assert.deepEqual([S().dealer, sbPos, bbPos, strPos], [5, 6, 0, 1]);
  assert.deepEqual([seats[6].total, seats[0].total, seats[1].total, S().currentBet], [1, 2, 4, 4]);
  assert.equal(seats[1].last, '抓位 4');
  assert.equal(S().actor, 2, 'the next one is the first to act');
  assert.equal(minRaiseTo(seats[2]), 8);
  assert.deepEqual(
    [2, 3, 4, 5, 6, 0].map(() => act('call')),
    [2, 3, 4, 5, 6, 0],
  );
  assert.equal(S().street, 'preflop');
  assert.equal(S().actor, 1, 'nothing is missing, and the straddler is asked all the same');
  assert.ok(canRaise(seats[1]));
  act('raise', 12);
  for (const i of [2, 3, 4, 5, 6, 0]) assert.equal(act('call'), i);
  while (S().street !== 'flop') runNextTimer();
  assert.equal(S().actor, 6, 'after the flop it goes from the small blind as ever');
  assert.equal(minRaiseTo(seats[6]), 2, 'and a bet can be as small as ever');
  assert.equal(
    seats.reduce((a, p) => a + p.total, 0),
    84,
  );
  assert.ok(!seats[1].vp || seats[1].pr);
});

test('抓位: everyone folds to it; three players; one too short for it; two players', async () => {
  await deal({ straddle: true });
  for (const i of [2, 3, 4, 5, 6, 0]) assert.equal(act('fold'), i);
  assert.equal(S().seats[1].gw, 5, 'the two blinds, and as much of the straddle as they had called');
  assert.equal(S().seats[1].stack, 203);
  assert.equal(S().seats[1].vp, false, 'it is no choice of theirs');
  await deal({ straddle: true }, { seats: 3, dealer: 2 });
  assert.deepEqual([S().dealer, S().sbPos, S().bbPos, S().strPos], [2, 0, 1, 2], 'the button straddles');
  assert.deepEqual([act('call'), act('call'), S().actor], [0, 1, 2]);
  await deal({ straddle: true }, { stacks: { 1: 3 } });
  assert.deepEqual([S().bbPos, S().strPos, S().currentBet, S().actor], [0, -1, 2, 1]);
  await deal({ straddle: true }, { stacks: { 1: 4 } });
  assert.deepEqual([S().strPos, S().currentBet, S().actor, S().seats[1].allIn], [1, 4, 2, true]);
  await deal({ straddle: true }, { seats: 2, dealer: 1 });
  assert.deepEqual([S().strPos, S().currentBet], [-1, 2]);
  await deal({});
  assert.deepEqual([S().strPos, S().currentBet, S().actor], [-1, 2, 1], 'off');
});
