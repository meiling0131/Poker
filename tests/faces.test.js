// Every player has a face, always the same one (js/ui/faces.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_PLAYERS } from '../js/config.js';
import { faceDefs, lookOf, mugHTML } from '../js/ui/faces.js';

const DRAWN = new Set([...faceDefs().matchAll(/id="face-(\w+)"/g)].map(m => m[1]));

test('whoever it is, there is a drawing and a colour for them', () => {
  const seen = new Set(),
    keys = [
      'local',
      '',
      'undefined',
      '小明',
      ...Array.from({ length: 3000 }, (_, i) => 'u' + (i * 7919).toString(36)),
    ];
  for (const k of keys) {
    const [who, i] = lookOf(k);
    assert.ok(DRAWN.has(who), `${k} → ${who}`);
    assert.match(mugHTML(k), /--c:#[0-9a-f]{6};--c2:#[0-9a-f]{6}/, k);
    seen.add(who + i);
  }
  // and strangers rarely look alike: every drawing comes up in every colour
  assert.equal(seen.size, DRAWN.size * 8);
});
test('the same player always looks the same, and no two bots look alike', () => {
  assert.deepEqual(lookOf('uf52jfv39vpexrbh'), lookOf('uf52jfv39vpexrbh'));
  const bots = BOT_PLAYERS.map(b => lookOf(b.id));
  assert.equal(new Set(bots.map(l => l[0])).size, bots.length);
  assert.equal(new Set(bots.map(l => l[1])).size, bots.length);
});
test('a mouth, open eyes and shut ones: nothing is left out of a drawing', () => {
  assert.doesNotMatch(faceDefs(), /undefined|NaN/);
});
