// 抓位, the straddle: whoever comes after the big blind is asked before each hand is dealt, and never has to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, runNextTimer } from '../tools/headless.js';
import { act, deal, sitDown } from './by-hand.js';
const { castStraddle, castVote, doAction, proceed, setBrain, startHand } = await import('../js/engine.js');
const { botDecide } = await import('../js/bots.js');
const { BOT, BOT_PLAYERS } = await import('../js/config.js');
const state = await import('../js/state.js');
const { bookKey, canRaise, maxRaiseTo, minRaiseTo, myTurn, nextSeat } = await import('../js/table.js');
const { csum, tidyTarget } = await import('../js/chips.js');
const { adjustMoney } = await import('../js/actions.js');

const S = () => state.S,
  YOU = 0;
const ON = { straddle: true },
  first = { dealer: 4 }; // the small blind in seat 5, the big one in seat 6, and then you
const asks = () => (S().ask && !('yes' in S().ask) ? S().ask.key : null);
const mine = () => S().seats.find(p => p.kind === 'human');
// everybody folds until the hand is over
function foldOut() {
  while (S().street !== 'done') act(S().seats[S().actor]?.bet < S().currentBet ? 'fold' : 'check');
}

test('you come after the big blind: the hand waits for your answer, and nothing is put in or dealt before it', async () => {
  await deal(ON, first);
  assert.equal(asks(), bookKey(S().seats[YOU]));
  assert.equal(S().street, 'idle');
  assert.equal(S().hand, 0);
  assert.ok(S().seats.every(p => p.stack === 200 && !p.bet));
  assert.ok(state.H.every(h => !h.length));
  assert.equal(S().nextAt, 0, 'no clock runs meanwhile');
  castStraddle(3, true);
  assert.equal(asks(), bookKey(S().seats[YOU]), 'nobody else can say it for you');
  castStraddle(YOU, true);
  const { seats } = S();
  assert.deepEqual([S().hand, S().street], [1, 'preflop']);
  assert.deepEqual([S().dealer, S().sbPos, S().bbPos, S().strPos], [4, 5, 6, YOU]);
  assert.deepEqual([seats[5].total, seats[6].total, seats[YOU].total, S().currentBet], [1, 2, 4, 4]);
  assert.equal(seats[YOU].last, '抓位 4');
  assert.equal(S().actor, 1);
  assert.equal(S().ask, null);
});

test('no: an ordinary hand, and you are the first to act', async () => {
  await deal(ON, first);
  castStraddle(YOU, false);
  assert.deepEqual([S().hand, S().street, S().strPos], [1, 'preflop', -1]);
  assert.deepEqual([S().currentBet, S().actor, S().seats[YOU].bet], [2, YOU, 0]);
  assert.equal(S().ask, null);
});

test('no answer: the bots have time, and the question stays until there is one', async () => {
  await deal(ON, first);
  const { turn } = S(),
    stays = () =>
      assert.deepEqual([asks(), S().turn, S().street, S().hand], [bookKey(S().seats[YOU]), turn, 'idle', 0]);
  advance(3600e3);
  await null;
  stays();
  await adjustMoney(200); // more chips in the meantime change nothing about it
  advance(3600e3);
  await null;
  stays();
  castStraddle(YOU, true);
  assert.deepEqual([S().hand, S().strPos, S().seats[YOU].bet], [1, YOU, 4]);
});

test('between two hands you are asked while the last one is still on the table; going on without a word says no', async () => {
  for (const say of [true, false, null]) {
    await deal(ON, { dealer: 3 });
    assert.equal(S().ask, null, 'this one is for a bot to choose');
    const { hand } = S();
    foldOut();
    assert.equal(asks(), bookKey(S().seats[YOU]));
    assert.equal(S().nextAt, 0, 'the table waits for you as ever');
    const stacks = S().seats.map(p => p.stack);
    if (say == null) await startHand();
    else castStraddle(YOU, say);
    assert.equal(S().hand, hand + 1, 'one press, and it is dealt');
    assert.equal(S().strPos, say ? YOU : -1);
    assert.equal(S().seats[YOU].stack, stacks[YOU] - (say ? 4 : 0));
    foldOut();
    assert.equal(S().ask, null, 'the next hand asks a bot');
    await null;
  }
});

test('who straddles acts last before the flop, and everyone has to match it', async () => {
  await deal(ON, first);
  castStraddle(YOU, true);
  const { seats } = S();
  assert.equal(minRaiseTo(seats[1]), 8);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map(() => act('call')),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(S().street, 'preflop');
  assert.equal(S().actor, YOU, 'nothing is missing, and the straddler is asked all the same');
  assert.ok(canRaise(seats[YOU]));
  act('raise', 12);
  for (const i of [1, 2, 3, 4, 5, 6]) assert.equal(act('call'), i);
  while (S().street !== 'flop') runNextTimer();
  assert.equal(S().actor, 5, 'after the flop it goes from the small blind as ever');
  assert.equal(minRaiseTo(seats[5]), 2, 'and a bet can be as small as ever');
  assert.equal(
    seats.reduce((a, p) => a + p.total, 0),
    84,
  );
});

test('everyone folds to it: the straddler takes the blinds, and has not played the hand', async () => {
  await deal(ON, first);
  castStraddle(YOU, true);
  for (const i of [1, 2, 3, 4, 5, 6]) assert.equal(act('fold'), i);
  assert.equal(S().seats[YOU].gw, 5, 'the two blinds, and as much of the straddle as they had called');
  assert.equal(S().seats[YOU].stack, 203);
  assert.equal(S().seats[YOU].vp, false, 'a blind of their own is no hand played');
});

test('three players, a stack that just covers it, one that does not, two players, and the option off', async () => {
  await deal(ON, { seats: 3, dealer: YOU });
  assert.equal(asks(), bookKey(S().seats[YOU]), 'of three it is the button');
  castStraddle(YOU, true);
  assert.deepEqual([S().dealer, S().sbPos, S().bbPos, S().strPos], [YOU, 1, 2, YOU]);
  assert.deepEqual([act('call'), act('call'), S().actor], [1, 2, YOU]);
  await deal(ON, { ...first, stacks: { [YOU]: 4 } });
  castStraddle(YOU, true);
  assert.deepEqual([S().strPos, S().currentBet, S().actor, S().seats[YOU].allIn], [YOU, 4, 1, true]);
  const dealt = why =>
    assert.deepEqual([S().hand, S().street, S().strPos, S().ask], [1, 'preflop', -1, null], why);
  await deal(ON, { ...first, stacks: { [YOU]: 3 } });
  dealt('three chips are not enough');
  await deal(ON, { seats: 2, dealer: YOU });
  dealt('heads up');
  await deal({}, first);
  dealt('off');
  assert.equal(S().actor, YOU);
});

test('the bots choose by themselves: the loose ones like it, the tight ones and Turing never do', async () => {
  setBrain(p => ({ type: p.bet < S().currentBet ? 'fold' : 'check' }));
  try {
    const n = Object.fromEntries(BOT_PLAYERS.map(b => [b.id, { up: 0, yes: 0 }]));
    sitDown(ON);
    for (let h = 0; h < 2100; h++) {
      for (const p of S().seats) Object.assign(p, { stack: 200, chips: tidyTarget(200) });
      await startHand();
      const up = S().seats[nextSeat(S().bbPos, p => p.inHand)];
      if (up.kind === 'bot') {
        n[up.id].up++;
        if (S().strPos >= 0) n[up.id].yes++;
      } else assert.equal(S().strPos, -1);
      assert.ok(S().strPos < 0 || S().seats[S().strPos] === up);
      foldOut();
    }
    const share = id => n[id].yes / n[id].up,
      says = JSON.stringify(n);
    for (const { id } of BOT_PLAYERS) assert.equal(n[id].up, 300);
    for (const id of [BOT.SC, BOT.KMETSCH, BOT.TURING]) assert.equal(n[id].yes, 0, says);
    assert.ok(
      share(BOT.ST) > 0.3 && share(BOT.ST) < share(BOT.JOE) && share(BOT.JOE) < share(BOT.DWAN),
      says,
    );
    assert.ok(share(BOT.DWAN) < 1, 'not even dwan always');
    // on a short stack none of them does
    for (let h = 0; h < 70; h++) {
      for (const p of S().seats) Object.assign(p, { stack: 30, chips: tidyTarget(30) });
      await startHand();
      assert.equal(S().strPos, -1);
      foldOut();
    }
  } finally {
    setBrain(botDecide);
  }
});

test('broke when you were to be asked: bought in again you are, and not once the option is off', async () => {
  await deal(ON, { dealer: 3 });
  while (S().actor !== YOU) act('fold');
  act('fold');
  Object.assign(S().seats[YOU], { stack: 0, chips: tidyTarget(0) });
  foldOut();
  assert.equal(S().ask, null, 'nobody asks who cannot play');
  await adjustMoney(200);
  assert.equal(S().seats[YOU].stack, 200);
  assert.equal(asks(), bookKey(S().seats[YOU]), 'before the next hand');
  const { turn } = S();
  await adjustMoney(200);
  assert.deepEqual([asks(), S().turn], [bookKey(S().seats[YOU]), turn], 'once is enough');
  S().rules = {};
  await adjustMoney(200);
  assert.equal(S().ask, null);
});

test('two hundred hands with the squid game: asked before every hand that is yours to straddle, in new seats too, and what you say is what happens', async () => {
  sitDown({ straddle: true, squid: true });
  const seen = { yes: 0, no: 0, silent: 0, drawn: 0 };
  let k = 0;
  for (let n = 0; n < 200 || !seen.drawn; n++) {
    assert.ok(n < 3000);
    if (mine().stack < 4) mine().qBuy = 1;
    const { hand } = S();
    let said = null,
      drawn = false;
    const answer = () => {
      const i = S().seats.indexOf(mine());
      if (asks() !== bookKey(mine())) return false;
      if (drawn) seen.drawn++;
      said = [true, false, null][k++ % 3];
      seen[said == null ? 'silent' : said ? 'yes' : 'no']++;
      // nothing said: with the last hand still on the table that is a no; before the deal the question stays
      if (said == null && S().street === 'done') return false;
      if (said == null) {
        const { turn } = S();
        advance(60000);
        assert.deepEqual([S().ask, S().street, S().hand], [{ key: bookKey(mine()), turn }, 'idle', hand]);
        said = k % 2 > 0;
      }
      castStraddle(i, said);
      return true;
    };
    if (!answer()) await startHand();
    while (S().hand === hand) {
      if (S().drawn) drawn = true;
      if (said != null || !answer()) assert.ok(runNextTimer());
      await null;
    }
    const you = S().seats.indexOf(mine()),
      up = nextSeat(S().bbPos, p => p.inHand),
      yours = up === you && mine().stack + mine().total >= 4;
    if (yours) assert.equal(S().strPos === you, said === true);
    else assert.equal(said, null, 'asked only when it is yours');
    if (S().strPos >= 0) assert.equal(S().strPos, up);
    for (let guard = 0; S().street !== 'done'; guard++) {
      assert.ok(guard < 1e5);
      await null;
      const R = S().runout;
      if (R?.stage === 'vote' && R.voters.includes(you) && !R.votes[you]) castVote(you, 1);
      else if (myTurn()) {
        const d = guard % 9 ? 'call' : 'raise';
        doAction(mine(), d, d === 'raise' ? maxRaiseTo(mine()) : 0);
        proceed();
      } else if (!runNextTimer()) break;
    }
    const { book, seats } = S();
    assert.equal(
      seats.reduce((a, p) => a + p.stack, 0),
      Object.values(book).reduce((a, b) => a + b.in - b.out, 0) + 1400,
      'no chip appears or is lost',
    );
    assert.ok(seats.every(p => csum(p.chips) === p.stack));
  }
  for (const what in seen) assert.ok(seen[what] > 0, JSON.stringify(seen));
});
