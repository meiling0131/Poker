import { test } from 'node:test';
import assert from 'node:assert/strict';
import { best7, enc, handName, describe, rankOf, suitOf, shuffledDeck, cardTxt } from '../js/cards.js';
import { cards, card } from './helpers.js';

const score = s => best7(cards(s));

test('card encoding', () => {
  assert.equal(rankOf(card('As')), 14);
  assert.equal(suitOf(card('Kh')), 1);
  assert.equal(cardTxt(card('Td')), '10♦');
});

test('hand categories rank in order', () => {
  const ladder = [
    'As Kd 9h 7c 4s 3d 2c', // high card
    'As Ad 9h 7c 4s 3d 2c', // pair
    'As Ad 9h 9c 4s 3d 2c', // two pair
    'As Ad Ah 9c 4s 3d 2c', // trips
    '9s Td Jh Qc Ks 3d 2c', // straight
    'As Ks 9s 7s 4s 3d 2c', // flush
    'As Ad Ah 9c 9s 3d 2c', // full house
    'As Ad Ah Ac 9s 3d 2c', // quads
    '9s Ts Js Qs Ks 3d 2c', // straight flush
  ];
  for (let i = 1; i < ladder.length; i++) assert.ok(score(ladder[i]) > score(ladder[i - 1]), ladder[i]);
});

test('names', () => {
  assert.equal(handName(score('As Ks Qs Js Ts 3d 2c')), '皇家同花顺');
  assert.equal(handName(score('As Ad Ah 9c 9s 3d 2c')), '葫芦');
  assert.equal(handName(score('As 2d 3h 4c 5s 9d Jc')), '顺子'); // the wheel
});

test('wheel loses to a six-high straight', () => {
  assert.ok(score('2s 3d 4h 5c 6s Kd Jc') > score('As 2d 3h 4c 5s Kd Jc'));
});

test('kickers decide equal pairs; the board can play', () => {
  assert.ok(score('As Ad Kh 9c 4s 3d 2c') > score('As Ad Qh 9c 4s 3d 2c'));
  assert.equal(score('2h 3h As Ks Qs Js Ts'), score('4c 5c As Ks Qs Js Ts'));
});

test('preflop description', () => {
  assert.equal(describe(cards('As Ks'), []), '同花');
  assert.equal(describe(cards('9h 9c'), []), '一对');
  assert.equal(describe(cards('Ah Kd'), []), '高牌');
});

test('shuffled deck is a permutation of 52', () => {
  const d = shuffledDeck();
  assert.equal(d.length, 52);
  assert.deepEqual(
    [...d].sort((a, b) => a - b),
    [...Array(52).keys()],
  );
});

// The value of the best five of n cards the slow way, every five-card subset valued on its own: the reference
// that best7 (which reads rank and suit counts directly) must always agree with.
function slowEval5(a, b, c, d, e) {
  const r = [a, b, c, d, e].map(x => (x % 13) + 2).sort((x, y) => y - x);
  const s = Math.floor(a / 13);
  const flush = [b, c, d, e].every(x => Math.floor(x / 13) === s);
  const g = [],
    cn = [];
  for (let i = 0; i < 5;) {
    let j = i;
    while (j < 5 && r[j] === r[i]) j++;
    g.push(r[i]);
    cn.push(j - i);
    i = j;
  }
  const idx = g.map((_, i) => i).sort((x, y) => cn[y] - cn[x] || g[y] - g[x]);
  const G = idx.map(i => g[i]),
    C = idx.map(i => cn[i]);
  let st = 0;
  if (G.length === 5) {
    if (r[0] - r[4] === 4) st = r[0];
    else if (r[0] === 14 && r[1] === 5) st = 5;
  }
  if (st && flush) return enc(8, [st]);
  if (C[0] === 4) return enc(7, G);
  if (C[0] === 3 && C[1] === 2) return enc(6, G);
  if (flush) return enc(5, r);
  if (st) return enc(4, [st]);
  if (C[0] === 3) return enc(3, G);
  if (C[0] === 2 && C[1] === 2) return enc(2, G);
  if (C[0] === 2) return enc(1, G);
  return enc(0, r);
}
function slowBest(cs) {
  let best = -1;
  const n = cs.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) best = Math.max(best, slowEval5(cs[a], cs[b], cs[c], cs[d], cs[e]));
  return best;
}

test('best7 agrees with valuing every five-card subset', () => {
  // the shapes that are easy to get wrong, then a large random sample of 5, 6 and 7 cards
  const tricky = [
    'As 2d 3h 4c 5s',
    'As 2s 3s 4s 5s 9d Jc',
    '2s 3s 4s 5s 6s As Ks',
    'As Ad Ah 9c 9s 9d 2c',
    'As Ad Kh Kc Qs Qd 2c',
    'As Ad Ah Ac Ks Kd Kh',
    '7s 7d 7h 7c 2s 3d 4h',
    'As Ks Qs Js 9s 8s 7s',
    'Ts Js Qs Ks As 9s 8s',
    '2c 3c 4c 5c 7c 8c 6d',
    'As Ad 9h 9c 4s 4d Kc',
    '5s 6d 7h 8c 9s Ts Jd',
    'Ah Kh Qh Jh Th',
    '2s 2d 3h 3c 4s',
    'As Kd Qh Jc 9s',
  ];
  for (const h of tricky) assert.equal(best7(cards(h)), slowBest(cards(h)), h);
  let seed = 7;
  const rnd = n => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let k = 0; k < 30000; k++) {
    const deck = [...Array(52).keys()],
      n = 5 + (k % 3),
      hand = [];
    for (let i = 0; i < n; i++) hand.push(deck.splice(rnd(deck.length), 1)[0]);
    assert.equal(best7(hand), slowBest(hand), hand.join(' '));
  }
});
