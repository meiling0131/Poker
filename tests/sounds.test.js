// The table's sounds: how they are made (sounds.js), and which plays when (fx.js sfx, triggered from ui/anim.js), heard
// through a spy while practice hands are played and the table is "drawn" after every change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
globalThis.document.querySelector = () => null;
const { spySfx } = await import('../js/fx.js');
const { NAMES, makeSound } = await import('../js/sounds.js');
const { sync, after } = await import('../js/ui/anim.js');
const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { doAction, proceed, startHand } = await import('../js/engine.js');
const state = await import('../js/state.js');
const { myTurn } = await import('../js/table.js');

test('cards dealt, board cards, every action and the payout each make their sound', async () => {
  const heard = [];
  spySfx(name => heard.push(name));
  state.setSPEED(0);
  enterBots('practice');
  state.S.seats[0].qBuy = 1;
  const draw = () => {
    sync();
    after();
  };
  await startHand();
  draw();
  let hands = 0,
    dealt = 0,
    boardCards = 0,
    actions = { fold: 0, check: 0, chips: 0 };
  const seen = new Map();
  for (let guard = 0; hands < 12 && guard < 2e5; guard++) {
    await null;
    const S = state.S;
    // count what really happened, to compare with what was heard
    if (!seen.has(S.hand)) {
      seen.set(S.hand, { board: 0, hist: S.seats.map(() => 0) });
      dealt += S.seats.filter(p => p.inHand).length * 2;
    }
    const h = seen.get(S.hand);
    boardCards += Math.max(0, S.board.length - h.board);
    h.board = S.board.length;
    S.seats.forEach((p, i) => {
      for (const e of (p.hist || []).slice(h.hist[i]))
        actions[e.t === 'fold' ? 'fold' : e.t === 'check' ? 'check' : 'chips']++;
      h.hist[i] = (p.hist || []).length;
    });
    if (myTurn()) {
      doAction(S.seats[0], 'call');
      proceed();
      draw();
      continue;
    }
    if (S.street === 'done' || S.street === 'idle') {
      hands++;
      if (S.seats[0].stack === 0) S.seats[0].qBuy = 1;
      await startHand();
      draw();
      continue;
    }
    if (!runNextTimer()) break;
    draw();
  }
  spySfx(null);
  const n = name => heard.filter(x => x === name).length;
  assert.ok(hands >= 10, `played ${hands} hands`);
  assert.equal(n('card'), boardCards, 'one per board card');
  assert.equal(n('fold'), actions.fold, 'one per fold');
  assert.equal(n('deal'), dealt, 'one per hole card dealt');
  assert.equal(n('check'), actions.check, 'one per check');
  assert.equal(n('bet') + n('allin'), actions.chips, 'one bet or allin per call or raise');
  assert.ok(Math.abs(n('pot') - hands) <= 1, 'one per hand paid out');
  assert.equal(n('turn') + n('twice'), 0, 'the prompts are not table sounds');
  for (const name of new Set(heard)) assert.ok(NAMES.includes(name), `${name} exists`);
});

test('声音 off silences every sound, prompts included', async () => {
  const { sfx, setSOUND } = await import('../js/fx.js');
  const heard = [];
  spySfx(name => heard.push(name));
  setSOUND(false);
  NAMES.forEach(n => sfx(n));
  setSOUND(true);
  sfx('check');
  spySfx(null);
  assert.deepEqual(heard, ['check']);
});

// Second-order filter, as in ITU-R BS.1770 (48 kHz).
const through = ([b0, b1, b2, a1, a2], xs) => {
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  return xs.map(x => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    return y;
  });
};
const EAR = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1, -2, 1, -1.99004745483398, 0.99007225036621],
];
const ABOVE_2500 = [0.7931813, -1.5863626, 0.7931813, -1.5431211, 0.629604];
const power = xs => xs.reduce((s, x) => s + x * x, 0);
// at its loudest: over 100 ms, both ears together
function loudness(ears) {
  const heard = ears.map(xs => EAR.reduce((ys, f) => through(f, ys), xs)),
    n = 4800;
  let most = 0;
  for (let at = 0; at < heard[0].length; at += 480)
    most = Math.max(most, heard.reduce((s, xs) => s + power(xs.slice(at, at + n)), 0) / n);
  return 10 * Math.log10(most) - 0.691;
}
test('no sound is shrill, none is much louder than the others, and none begins or ends with a click', () => {
  for (const name of NAMES) {
    const ears = makeSound(name, 48000).map(xs => Array.from(xs)),
      loud = loudness(ears);
    assert.ok(loud > -28 && loud < -14, `${name}: ${loud.toFixed(1)}`);
    for (const xs of ears) {
      const high = power(through(ABOVE_2500, xs)) / power(xs);
      assert.ok(high < 0.1, `${name}: ${(100 * high).toFixed(1)}% of it is above 2.5 kHz`);
      assert.ok(Math.max(...xs.map(Math.abs)) < 0.9, `${name} is cut off`);
      assert.ok(Math.abs(xs[0]) < 0.001 && Math.abs(xs.at(-1)) < 0.001, `${name} clicks`);
    }
  }
});
