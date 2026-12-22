// Engine regression tests, run headless (see tools/headless.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { cards } from './helpers.js';
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { doAction, proceed, startHand, castVote } = await import('../js/engine.js');
const state = await import('../js/state.js');
const { bookKey, myTurn } = await import('../js/table.js');
const { BETTING } = await import('../js/config.js');
const { tidyTarget } = await import('../js/chips.js');

test('after you close a betting round it is no longer your turn (no double action)', async () => {
  state.setSPEED(0);
  enterBots('practice');
  state.S.seats[0].qBuy = 1;
  await startHand();
  let actions = 0;
  for (let guard = 0; state.S.hand <= 40 && guard < 2e5; guard++) {
    await null;
    const S = state.S,
      me = S.seats[0];
    if (S.runout && S.runout.stage === 'vote' && S.runout.voters.includes(0) && !S.runout.votes[0]) {
      castVote(0, 1);
      continue;
    }
    if (myTurn()) {
      doAction(me, 'call');
      proceed();
      actions++;
      // the invariant the bug broke: having acted and matched the bet, you are not asked again
      assert.ok(
        !(myTurn() && me.acted && me.bet === S.currentBet),
        `hand ${S.hand}: still my turn after closing the action`,
      );
      continue;
    }
    if (S.street === 'done' || S.street === 'idle') {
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
  assert.ok(actions > 40, 'played enough of my own actions to exercise the check');
});

test('bots sit by their player id; their book and stats are kept under it', async () => {
  const { BOT_PLAYERS, BOT_NAMES } = await import('../js/config.js');
  const bots = state.S.seats.filter(p => p.kind === 'bot');
  assert.deepEqual(
    bots.map(p => p.id),
    BOT_PLAYERS.map(b => b.id),
  );
  assert.ok(bots.every(p => p.name === BOT_NAMES[p.id]));
  const keys = Object.keys(state.S.book).filter(k => k.startsWith('ubot'));
  assert.ok(keys.length > 0 && keys.every(k => BOT_NAMES[k]));
  assert.ok(!Object.keys(state.S.book).some(k => k.startsWith('bot:')));
});

test("a practice table keeps the database's counts too, for the player cards", async () => {
  for (const [k, st] of Object.entries(state.S.stats)) {
    assert.equal(st.hands, st.h, `${k}: one per hand dealt`);
    assert.equal(st.vpip, st.vp, `${k}: vpip`);
    assert.equal(st.pfr, st.pr, `${k}: pfr`);
    assert.ok(
      st.wsd <= st.wtsd && st.wwsf <= st.saw_flop && st.ats <= st.ats_opp && st.hands_won <= st.hands,
    );
    if (st.biggest_win_amount)
      assert.match(st.biggest_win_hand, /^(([2-9TJQKA][shdc]|NA),){4}([2-9TJQKA][shdc]|NA)$/);
  }
});

test('chips are conserved hand after hand', async () => {
  const S = state.S;
  const onTable = S.seats.reduce((a, p) => a + p.stack + (p.street === 'done' ? 0 : p.total), 0);
  const bought = Object.values(S.book).reduce((a, b) => a + b.in - b.out, 0);
  // mid-hand: stacks plus what is committed this hand equal everything bought in
  assert.equal(
    S.seats.reduce((a, p) => a + p.stack + p.total, 0),
    bought,
  );
  assert.ok(onTable > 0);
});

test('重置: every bot back to one buy-in, your stack untouched; mid-hand it waits for the hand to end', async () => {
  const { requestBotReset } = await import('../js/engine.js');
  const { BUY } = await import('../js/config.js');
  const { csum } = await import('../js/chips.js');
  state.setSPEED(0);
  enterBots('practice');
  state.S.seats[0].qBuy = 1;
  await startHand();
  const playOut = async () => {
    for (let guard = 0; guard < 2e5 && state.S.street !== 'done'; guard++) {
      await null;
      const S = state.S;
      if (S.runout && S.runout.stage === 'vote' && S.runout.voters.includes(0) && !S.runout.votes[0]) {
        castVote(0, 1);
        continue;
      }
      if (myTurn()) {
        doAction(S.seats[0], S.currentBet > S.seats[0].bet ? 'fold' : 'check');
        proceed();
        continue;
      }
      if (!runNextTimer()) break;
    }
    for (let i = 0; i < 1000 && runNextTimer(); i++); // the payout lands a moment after the hand is over
  };
  const S = () => state.S,
    bots = () => S().seats.filter(p => p.kind === 'bot');
  // mid-hand: it waits
  requestBotReset();
  assert.equal(S().resetBots, true, 'a hand is on: the reset waits');
  await playOut();
  const mine = S().seats[0].stack;
  await startHand();
  assert.ok(
    bots().every(p => p.stack + p.total === BUY),
    'each bot starts the next hand with one buy-in',
  );
  assert.equal(
    S().seats.reduce((a, p) => a + p.stack + p.total, 0),
    Object.values(S().book).reduce((a, b) => a + b.in - b.out, 0),
    'the books balance: what each bot had over or under is a 重置 row',
  );
  assert.ok(
    S().ledger.some(r => r.kind === 'reset'),
    'there are 重置 rows',
  );
  assert.equal(S().seats[0].stack + S().seats[0].total, mine, 'your stack is untouched');
  // between hands: at once
  await playOut();
  bots()[0].stack += 300;
  bots()[0].chips[25] += 12;
  S().book[bots()[0].id].in += 300; // a bot that has been winning
  requestBotReset();
  assert.ok(
    bots().every(p => p.stack === BUY && csum(p.chips) === BUY),
    'between hands: every bot is back to one buy-in at once',
  );
  assert.equal(
    S().seats.reduce((a, p) => a + p.stack, 0),
    Object.values(S().book).reduce((a, b) => a + b.in - b.out, 0),
    'chips still add up (between hands, all of them are in the stacks)',
  );
  assert.match(
    S()
      .log.map(l => l.t)
      .join('\n'),
    new RegExp(`机器人重置为 ${BUY}`),
  );
});

test('everyone folds to a bet: the pot won does not count the part of it nobody called', async () => {
  state.setSPEED(0);
  enterBots('practice');
  state.S.seats[0].qBuy = 1;
  await startHand();
  let checked = 0,
    last = 0;
  for (let guard = 0; checked < 15 && guard < 2e5; guard++) {
    await null;
    const S = state.S,
      me = S.seats[0];
    if (S.street === 'done' && last !== S.hand) {
      last = S.hand;
      const said = /赢得 ([\d,]+)，其他玩家弃牌/.exec(S.msg[0] || '');
      if (said) {
        checked++;
        const w = S.seats.find(p => p.win),
          others = S.seats.filter(p => p !== w).map(p => p.total),
          put = others.reduce((a, b) => a + b, 0) + Math.min(w.total, Math.max(...others));
        assert.equal(Number(said[1].replace(/,/g, '')), put, `hand ${S.hand}`);
      }
    }
    if (S.runout && S.runout.stage === 'vote' && S.runout.voters.includes(0) && !S.runout.votes[0])
      castVote(0, 1);
    else if (myTurn()) {
      doAction(me, 'raise', S.currentBet + 40);
      proceed();
    } else if (S.street === 'done' || S.street === 'idle') {
      if (me.stack === 0) me.qBuy = 1;
      await startHand();
    } else if (!runNextTimer()) break;
  }
  assert.equal(checked, 15);
});

// A hand the test plays for everyone, at blinds of 2 and 5. You are the small blind, Joe the big one, then sc and the
// rest; `stacks` and `hands` by seat.
async function deal(stacks, hands, board) {
  state.setSPEED(0);
  enterBots('practice');
  const S = state.S;
  S.seats.forEach((p, i) =>
    Object.assign(p, { stack: stacks[i] ?? 500, chips: tidyTarget(stacks[i] ?? 500) }),
  );
  S.dealerKey = bookKey(S.seats[5]);
  await startHand();
  const b = cards(board),
    used = new Set([...b, ...Object.values(hands).flatMap(cards)]),
    rest = Array.from({ length: 52 }, (_, c) => c).filter(c => !used.has(c));
  state.setH(S.seats.map((_, i) => (hands[i] ? cards(hands[i]) : rest.splice(0, 2))));
  state.setDECK([0, b[4], 0, b[3], 0, b[2], b[1], b[0], 0]); // one card is burned before each street
  return (seat, type, to) => {
    while (S.actor < 0 && S.street !== 'done') runNextTimer();
    clearTimeout(state.TT);
    state.setGEN(state.GEN + 1); // the bots' own timers mean nothing now
    assert.equal(S.actor, seat, `${S.street}: seat ${S.actor} is asked, not ${seat}`);
    doAction(S.seats[seat], type, to);
    proceed();
  };
}
const runOut = () => {
  const S = state.S;
  while (S.street !== 'done') {
    assert.ok(!myTurn(), 'nothing more is asked of you');
    if (S.runout && S.runout.stage === 'vote') castVote(0, 1);
    if (!runNextTimer()) break;
  }
};

test('a side pot the others folded out of is won; only what nobody matched comes back', async () => {
  const act = await deal({ 1: 50 }, { 0: 'Kh Qh', 1: 'As Ad' }, '2c 7d 9s 4h 3c');
  act(2, 'raise', 50);
  for (const i of [3, 4, 5, 6]) act(i, 'fold');
  act(0, 'call');
  act(1, 'call'); // Joe is all in for 50
  act(0, 'raise', 20);
  act(2, 'call');
  act(0, 'raise', 80);
  act(2, 'fold');
  runOut();
  const [me, joe] = state.S.seats;
  assert.equal(joe.gw, 150, 'the main pot');
  assert.equal(me.gw, 40, 'the side pot: 20 each');
  assert.ok(me.win);
  assert.deepEqual(me.pots, [1]);
  assert.equal(me.stack, 500 - 50 - 20 + 40);
  const said = state.S.msg.join('\n');
  assert.match(said, /赢得主池 150 /);
  assert.match(said, /赢得边池1 40，其他玩家弃牌/);
  assert.match(said, /收回未跟注的 80/);
});

test('a big blind too short for the blind: nobody is asked for more than was put in', async () => {
  const act = await deal({ 1: 1 }, { 0: '7h 2c', 1: 'As Ad' }, '3c 8d 9s 4h Jc');
  for (const i of [2, 3, 4, 5, 6]) act(i, 'fold');
  runOut(); // your small blind of 2 covers the 1 already
  const [me, joe] = state.S.seats;
  assert.equal(joe.stack, 2);
  assert.equal(me.stack, 499);
});
