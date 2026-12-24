// Chips as real things (js/chips.js): what a buy-in is made of at every stake, exact payments, change, and tidying up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DV,
  STEP,
  UNIT,
  Z,
  csum,
  exactPick,
  layDown,
  ownChips,
  pickChips,
  takeChips,
  payChips,
  giveFromPot,
  tidyChips,
  tidied,
  addBought,
} from '../js/chips.js';
import { PRESETS, useStake } from '../js/settings.js';

const chips = o => Object.assign(Z(), o);
// the same at every stake; the last one is 1/2, which is what the tests after it play
const everywhere = (name, f) =>
  test(name, () => {
    for (const p of [...PRESETS].reverse()) {
      useStake(p);
      f(p);
    }
  });
// some of each of this table's chips
const some = (most = 9) => Object.fromEntries(DV.map(d => [d, rnd(most + 1)]));

test('every stake has its own four chips, the small blind being one of the smallest', () => {
  const kinds = PRESETS.map(p => {
    useStake(p);
    assert.equal(DV.at(-1), p.sb);
    return [`${p.sb}/${p.bb}`, [...DV].reverse(), UNIT, STEP];
  });
  assert.deepEqual(kinds, [
    ['1/2', [1, 5, 10, 25], 1, 1],
    ['2/5', [2, 5, 25, 50], 1, 5],
    ['5/10', [5, 10, 50, 100], 5, 5],
  ]);
});

everywhere('a buy-in comes in the usual mix, a top-up in the largest chips', ({ buy, chips: mix }) => {
  const p = { stack: 0, chips: Z() };
  addBought(p, buy);
  assert.deepEqual(p.chips, chips(mix));
  assert.equal(csum(p.chips), buy);
  assert.equal(p.stack, buy);
  addBought(p, buy);
  assert.deepEqual(p.chips, chips({ ...mix, [DV[0]]: mix[DV[0]] + buy / DV[0] }));
});

everywhere(
  'made up to a full buy-in, whatever is missing: in this table’s own chips, none of them loose',
  ({ buy }) => {
    for (let stack = UNIT; stack < buy; stack += UNIT) {
      const p = { stack, chips: tidied({ [UNIT]: stack / UNIT }) };
      ownChips(p.chips);
      addBought(p, buy - stack);
      assert.equal(p.stack, buy);
      assert.equal(csum(p.chips), buy);
      assert.deepEqual(Object.keys(p.chips).sort(), Object.keys(Z()).sort(), `${buy - stack} more`);
      assert.ok(Object.values(p.chips).every(n => n >= 0));
    }
  },
);

test('exact payment prefers large chips and finds non-greedy sets', () => {
  assert.deepEqual(exactPick(chips({ 25: 2, 10: 3, 5: 1 }), 55), chips({ 25: 2, 5: 1 }));
  assert.deepEqual(exactPick(chips({ 25: 1, 10: 3 }), 30), chips({ 10: 3 })); // greedy 25 would fail
  assert.equal(exactPick(chips({ 25: 2 }), 30), null);
});

// every way there is, the one with the most large chips first
function anyPick(pool, amt, k = 0) {
  if (!amt) return {};
  if (k === DV.length) return null;
  const d = DV[k];
  for (let n = Math.min(pool[d], Math.floor(amt / d)); n >= 0; n--) {
    const more = anyPick(pool, amt - n * d, k + 1);
    if (more) return { [d]: n, ...more };
  }
  return null;
}
everywhere('fuzz: an exact set is found whenever there is one, with the largest chips possible', () => {
  for (let k = 0; k < 4000; k++) {
    const pool = some(rnd(9)),
      amt = 1 + rnd(csum(pool) + 3),
      best = anyPick(pool, amt);
    assert.deepEqual(exactPick(pool, amt), best && chips(best), JSON.stringify([pool, amt]));
  }
});

test('takeChips breaks a chip only when no exact set exists', () => {
  const pool = chips({ 25: 2 });
  const out = takeChips(pool, 30);
  assert.deepEqual([out, pool], [chips({ 25: 1, 5: 1 }), chips({ 10: 2 })]);
  const tens = chips({ 10: 3 });
  assert.deepEqual([takeChips(tens, 3), tens], [chips({ 1: 3 }), chips({ 10: 2, 5: 1, 1: 2 })]);
});

test('winning ten 10s keeps ten 10s', () => {
  const p = { stack: 0, chips: Z() },
    pool = chips({ 10: 10 });
  giveFromPot(p, 100, pool);
  assert.deepEqual(p.chips, chips({ 10: 10 }));
  assert.equal(p.stack, 100);
  assert.equal(csum(pool), 0);
});

test('paying with pushed chips returns the change from those chips', () => {
  const p = { chips: chips({ 25: 1, 10: 2 }) };
  const out = payChips(p, 10, chips({ 25: 1 }));
  assert.equal(csum(out), 10);
  assert.deepEqual(p.chips, chips({ 10: 3, 5: 1 })); // both 10s are still there, and 15 came back
});

test('tidy: 白10 红6 蓝6 first, the rest in 绿25', () => {
  const p = { chips: chips({ 25: 8 }) };
  assert.equal(tidyChips(p), true);
  assert.deepEqual(p.chips, chips({ 1: 10, 5: 6, 10: 6, 25: 4 })); // 200 → the buy-in mix
  assert.equal(tidyChips(p), false); // already tidy
  assert.deepEqual(tidied(chips({ 1: 60 })), chips({ 1: 10, 5: 6, 10: 2 })); // many whites merge up
  assert.deepEqual(tidied(chips({ 1: 120 })), chips({ 1: 10, 5: 6, 10: 8 })); // 20 left: two more 10s
  assert.deepEqual(tidied(chips({ 1: 1, 5: 1, 10: 5, 25: 8 })), chips({ 1: 11, 5: 7, 10: 6, 25: 6 })); // 256
  assert.deepEqual(tidied(chips({ 10: 100 })), chips({ 1: 10, 5: 6, 10: 6, 25: 36 })); // 1000
});

everywhere(
  'fuzz: tidy keeps the total, is stable and leaves small chips to bet with',
  ({ buy, chips: mix }) => {
    for (let k = 0; k < 3000; k++) {
      const c = some(1 + rnd(40)),
        t = tidied(c);
      assert.equal(csum(t), csum(c));
      assert.deepEqual(tidied(t), t);
      if (csum(c) >= buy) for (const d of DV.slice(1)) assert.ok(t[d] >= mix[d], JSON.stringify(t));
    }
  },
);

everywhere('fuzz: takeChips always pays the exact amount and conserves value', () => {
  let changed = 0;
  for (let k = 0; k < 4000; k++) {
    const pool = some(1 + rnd(9)),
      was = { ...pool },
      total = csum(pool);
    if (!total) continue;
    const amt = UNIT * (1 + rnd(total / UNIT)),
      exact = exactPick(pool, amt),
      out = takeChips(pool, amt);
    assert.equal(csum(out), amt);
    assert.equal(csum(pool), total - amt);
    assert.ok([...Object.values(pool), ...Object.values(out)].every(n => n >= 0 && Number.isInteger(n)));
    if (exact) assert.deepEqual(out, exact);
    else changed++;
    // a loose 1 only where there is no other way: 1 and 3 can't be made of 2s and 5s
    const odd = DV.at(-1) === 2 && [1, 3].some(n => n === amt || n === total - amt);
    if (DV.at(-1) > 1) assert.equal((out[1] || 0) + (pool[1] || 0) > 0, odd, JSON.stringify([was, amt]));
  }
  assert.ok(changed > 200);
});

test('at 2/5 the small blind takes its 2 back and puts in the whole bet', () => {
  useStake(PRESETS[1]);
  const seat = (bet, more = {}) => ({
      chips: chips({ 2: 9, 5: 11, 25: 5, 50: 6, ...more }),
      betChips: chips(bet),
    }),
    lay = (p, amt, picked) => {
      const all = csum(p.chips) + csum(p.betChips);
      layDown(p, amt, picked);
      assert.equal(csum(p.chips) + csum(p.betChips), all);
      return p.betChips;
    };
  let p = seat({ 2: 1 });
  assert.deepEqual(lay(p, 3), chips({ 5: 1 }), 'completing to 5');
  assert.deepEqual(p.chips, chips({ 2: 10, 5: 10, 25: 5, 50: 6 }));
  assert.deepEqual(lay(seat({ 2: 1 }), 13), chips({ 5: 3 }), 'to 15');
  assert.deepEqual(lay(seat({ 2: 1 }), 10), chips({ 2: 1, 5: 2 }), 'to 12');
  assert.deepEqual(lay(seat({ 5: 1 }), 20), chips({ 25: 1 }), 'the big blind to 25');
  // your own picks for the same: what is pushed, and what comes back
  p = seat({ 2: 1 });
  const push = pickChips(p.chips, 13, p.betChips);
  assert.deepEqual(push, chips({ 5: 3 }));
  assert.deepEqual(lay(p, 13, push), chips({ 5: 3 }), 'and the 2 is back');
  assert.equal(p.chips[2], 10);
  assert.deepEqual(lay(seat({ 2: 1 }), 13, chips({ 5: 1, 2: 4 })), chips({ 2: 5, 5: 1 }), 'as pushed');
  // no 2s left: two 5s are changed, never one
  p = { chips: chips({ 5: 10 }), betChips: Z() };
  assert.deepEqual(lay(p, 12, pickChips(p.chips, 12, p.betChips)), chips({ 5: 2, 2: 1 }));
  assert.deepEqual(p.chips, chips({ 5: 6, 2: 4 }));
  // where it can't be helped a loose 1 stands in, and goes as soon as other chips can take it in
  p = { chips: chips({ 50: 1, 2: 2 }), betChips: Z() };
  lay(p, 51);
  assert.deepEqual(p.chips, { ...chips({ 2: 1 }), 1: 1 });
  ownChips(p.chips);
  assert.deepEqual([csum(p.chips), p.chips[1]], [3, 1], 'three is all there is');
  p.chips[2]++;
  ownChips(p.chips);
  assert.deepEqual(p.chips, chips({ 5: 1 }));
  useStake(PRESETS[0]);
});

everywhere('fuzz: bet after bet, the bet and the stack are always what they should be', () => {
  for (let k = 0; k < 1500; k++) {
    const p = { chips: some(12), betChips: Z() };
    let stack = csum(p.chips),
      bet = 0;
    while (stack > 0) {
      const amt = Math.min(stack, UNIT * (1 + rnd(rnd(4) ? 40 : 400))),
        way = rnd(3),
        picked = way ? (way === 1 ? pickChips(p.chips, amt, p.betChips) : some(3)) : null;
      if (way === 1) assert.ok(csum(picked) >= amt && DV.every(d => picked[d] <= p.chips[d]));
      layDown(p, amt, picked);
      stack -= amt;
      bet += amt;
      assert.deepEqual([csum(p.chips), csum(p.betChips)], [stack, bet]);
      assert.ok([...Object.values(p.chips), ...Object.values(p.betChips)].every(n => n >= 0));
    }
  }
});

everywhere('chips a table does not have are changed for its own', () => {
  for (let k = 0; k < 500; k++) {
    const old = { 1: rnd(15), 5: rnd(9), 10: rnd(9), 25: rnd(20) },
      c = { ...old };
    ownChips(c);
    assert.equal(csum(c), csum(old));
    const strange = Object.keys(c).filter(d => c[d] && !DV.includes(Number(d)));
    if (DV.at(-1) === 1) assert.deepEqual(c, old);
    if (DV.at(-1) === 2) assert.deepEqual(strange, [1, 3].includes(csum(c)) ? ['1'] : []);
    if (DV.at(-1) === 5) assert.equal(c[1] || 0, csum(c) % 5);
  }
});

function rnd(n) {
  return Math.floor(Math.random() * n);
}
