// What the bots learned (js/strategy.js) and how they learned it (tools/bots) must look at a hand in the same way.
// training-hands.json holds hands played at random by the trainer (tools/bots/hands.cpp), with what it saw at every
// decision; here the real dealer plays them again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runNextTimer } from '../tools/headless.js';
import { cards } from './helpers.js';
const state = await import('../js/state.js');
const engine = await import('../js/engine.js');
const { enterBots } = await import('../js/modes.js');
const { BOT_PLAYERS } = await import('../js/config.js');
const { useStake } = await import('../js/settings.js');
const { bookKey } = await import('../js/table.js');
const { tidyTarget } = await import('../js/chips.js');
const { kindOf } = await import('../js/bots.js');
const { strengthNow } = await import('../js/cards.js');
const { boardKind, choices, classesOf, draws, look, startPlace, strengthLater } =
  await import('../js/strategy.js');

test('the game sees every decision, and pays every hand, the way the training did', async () => {
  const hands = JSON.parse(readFileSync(new URL('./training-hands.json', import.meta.url), 'utf8'));
  state.setSPEED(0);
  enterBots('practice');
  useStake({ sb: 50, bb: 100, buy: 10000 });
  const S = state.S,
    style = [{ n: 0, open: 2.5, big: 5, limps: true }, ...BOT_PLAYERS.map(b => b.style)];
  engine.setBrain(() => assert.fail('the bots are played by the test'));
  let n = 0;
  for (const g of hands) {
    S.seats.forEach((p, i) =>
      Object.assign(p, { stack: g.stacks[i] * 100, chips: tidyTarget(g.stacks[i] * 100) }),
    );
    S.dealerKey = bookKey(S.seats[(g.dealer + 6) % 7]);
    await engine.startHand();
    assert.equal(S.dealer, g.dealer);
    state.setH(g.cards);
    const b = g.board;
    state.setDECK([0, b[4], 0, b[3], 0, b[2], b[1], b[0], 0]); // one card is burned before each street
    for (const [seat, classes, to, took] of g.acts) {
      while (S.actor < 0) runNextTimer();
      clearTimeout(state.TT);
      state.setGEN(state.GEN + 1); // the bot's own timer means nothing now
      const p = S.seats[seat],
        c = look(seat, state.H[seat], q => (q.kind === 'bot' ? kindOf(q) : 0)),
        mine = choices(c, style[seat]),
        at = `hand ${S.hand}, ${S.street}, seat ${seat}`;
      assert.equal(S.actor, seat, at);
      assert.deepEqual(classesOf(c, style[seat]), classes, at);
      mine.forEach((x, k) => {
        assert.equal(x == null, to[k] == null, at);
        if (x != null) assert.ok(Math.abs(x - to[k]) < 0.02 + 0.002 * x, `${at}: ${x} and ${to[k]}`);
      });
      if (took === 0) engine.doAction(p, c.toCall ? 'fold' : 'check');
      else if (took === 1 && c.toCall) engine.doAction(p, 'call');
      else engine.doAction(p, 'raise', Math.round(to[took] * 100));
      engine.proceed();
      n++;
    }
    while (S.street !== 'done') {
      if (S.runout && S.runout.stage === 'vote') engine.castVote(0, 1);
      if (!runNextTimer()) break;
    }
    if (S.board2) continue; // the bots ran it twice
    S.seats.forEach((p, i) => {
      const net = p.stack / 100 - g.stacks[i];
      assert.ok(
        Math.abs(net - g.net[i]) < 0.03,
        `hand ${S.hand}, seat ${i} won ${net}, in the training ${g.net[i]}`,
      );
    });
  }
  assert.ok(n > 300, `${n} decisions`);
});

test('strength: the share of other hands beaten, now and on the river', () => {
  const near = (x, y, d = 0.01) => assert.ok(Math.abs(x - y) < d, `${x} is not about ${y}`);
  assert.equal(strengthNow(cards('As Ks'), cards('Qs Js Ts 2h 2d')), 1, 'a royal flush beats everything');
  near(strengthNow(cards('2c 3d'), cards('Ts 9d 8c 7h 6s')), 0.42, 0.08); // playing the board: ties with most
  near(strengthLater(cards('Ah Ad'), cards('Kd 7c 2s')), 0.89);
  assert.ok(strengthLater(cards('Ah Kh'), cards('Qh 7h 2s')) > strengthNow(cards('Ah Kh'), cards('Qh 7h 2s')), 'a big draw gets better'); // prettier-ignore
  // suits don't matter
  assert.equal(
    strengthLater(cards('Ah Kh'), cards('Qh 7h 2s')),
    strengthLater(cards('Ac Kc'), cards('Qc 7c 2d')),
  );
});

test('boards, draws and starting hands', () => {
  const kind = b => boardKind(cards(b));
  assert.equal(kind('Kh Kd 7c'), 0, 'a high pair');
  assert.equal(kind('Kh 9h 2h'), 2, 'one suit');
  assert.equal(kind('Ah 8d 3c'), 7, 'ace high and dry');
  assert.equal(kind('Ts 9d 8c 7h 2s'), 4, 'four to a straight');
  const d = (h, b) => draws(cards(h), cards(b));
  assert.deepEqual(d('Ah 5h', 'Kh 9h 2s'), { flush: true, nut: true, open: false, gutshot: false });
  assert.deepEqual(d('9c 8d', 'Ts 7h 2s'), { flush: false, nut: false, open: true, gutshot: false });
  assert.equal(d('Ac Kd', 'Qs Jh 2s').gutshot, true, 'only a ten helps');
  assert.equal(d('Ac 2d', 'Kh 9h 4h').flush, false, "the board's three hearts are nobody's draw");
  assert.ok(startPlace(cards('As Ad')) < 0.01);
  assert.ok(startPlace(cards('7h 2d')) > 0.9);
  assert.ok(startPlace(cards('Ah Kh')) < startPlace(cards('Ah Kd')));
});
