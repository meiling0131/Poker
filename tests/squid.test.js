// 鱿鱼游戏 (js/squid.js) and the seat draw after two rounds of it, played by the real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { cards } from './helpers.js';
import { act, deal } from './by-hand.js';
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { castVote, doAction, proceed, startHand } = await import('../js/engine.js');
const state = await import('../js/state.js');
const { bookKey, myTurn, setOnChips } = await import('../js/table.js');
const { csum } = await import('../js/chips.js');
const { best7 } = await import('../js/cards.js');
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
// who won the main pot: on the first board, if there are two
function winners() {
  const shown = S().seats.filter(p => p.sd),
    score = p => best7(p.shown.concat(S().board));
  if (!shown.length) return S().seats.filter(p => p.pots.includes(0));
  const best = Math.max(...shown.map(score));
  return shown.filter(p => score(p) === best);
}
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
    const won = winners(),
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

// Everyone all in before the flop with these cards; the rest of the board comes once, or twice
async function runOut(holes, boards, stacks = {}) {
  await deal({ squid: true }, { seats: holes.length, dealer: holes.length - 1, stacks });
  while (!S().runout) S().actor < 0 ? runNextTimer() : act('raise', 1e6);
  state.setH(holes.map(cards));
  // off the end of the deck: one burnt and three, one burnt and one, one burnt and one
  const come = ([a, b, c, d, e]) => [null, a, b, c, null, d, null, e];
  state.setDECK(boards.flatMap(b => come(cards(b))).reverse());
  S().runout.votes = {};
  for (const i of [...S().runout.voters]) castVote(i, boards.length);
  while (S().street !== 'done') assert.ok(runNextTimer());
  assert.equal(S().board2?.length, boards[1] && 5);
  const { last, more, left } = S().squid;
  return [S().seats.findIndex(p => bookKey(p) === last.k), last.n, more, left];
}
test('run twice, the first board says who takes the squid; a tie on it leaves it for the next hand', async () => {
  const pairs = ['Ah Ad', 'Kh Kd', '2c 2s'],
    aces = '3h 7d 9s Jc 4c',
    kings = 'Kc 7c 9h Js 3s';
  assert.deepEqual(await runOut(pairs, [aces, kings]), [0, 2, 0, 5]);
  assert.deepEqual(await runOut(pairs, [kings, aces]), [1, 2, 0, 5]);
  assert.deepEqual(await runOut(pairs, [kings, aces], { 0: 50 }), [1, 2, 0, 5], 'the main pot too');
  assert.deepEqual(await runOut(pairs, [aces, kings], { 0: 50 }), [0, 2, 0, 5], 'not a side pot');
  const same = ['Ah Kd', 'As Kc', 'Qh Jd'],
    tie = '2c 7d 9s 4c 3h',
    hearts = '2h 7h 9h 4h 3s'; // the first of them has the ace
  assert.deepEqual(await runOut(same, [tie]), [-1, 0, 1, 7], 'once, and a tie');
  assert.deepEqual(await runOut(same, [tie, hearts]), [-1, 0, 1, 7], 'twice, and the first a tie');
  assert.deepEqual(await runOut(same, [hearts, tie]), [0, 2, 0, 5], 'twice, and the second a tie');
  assert.deepEqual(await runOut(same, [hearts]), [0, 2, 0, 5]);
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
