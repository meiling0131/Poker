// Every player has a face: the one they chose, or always the same one (js/ui/faces.js). What they send is drawn too.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BOT, BOT_PLAYERS } from '../js/config.js';
import { EMOJIS } from '../js/talk.js';
import {
  COLOURS,
  REACTS,
  WHO,
  faceDefs,
  facesFrom,
  handsHTML,
  lookOf,
  mugHTML,
  thingDefs,
  turingDefs,
} from '../js/ui/faces.js';

const DEFS = faceDefs() + thingDefs() + turingDefs(),
  IDS = [...DEFS.matchAll(/ id="([\w-]+)"/g)].map(m => m[1]),
  // what a picture is made of, by the id of its drawing
  uses = html => [...html.matchAll(/href="#([\w-]+)"/g)].map(m => m[1]);
afterEach(() => facesFrom(k => k));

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
    assert.ok(WHO.includes(who) && IDS.includes(`face-${who}`), `${k} → ${who}`);
    assert.match(mugHTML(k), /--c:#[0-9a-f]{6};--c2:#[0-9a-f]{6}/, k);
    seen.add(who + i);
  }
  // and strangers rarely look alike: every head comes up in every colour
  assert.equal(seen.size, WHO.length * COLOURS.length);
});
test('the same player always looks the same, and no two bots look alike', () => {
  assert.deepEqual(lookOf('uf52jfv39vpexrbh'), lookOf('uf52jfv39vpexrbh'));
  const bots = BOT_PLAYERS.map(b => lookOf(b.id));
  assert.equal(new Set(bots.map(l => l[0])).size, bots.length);
  assert.equal(new Set(bots.map(l => l[1])).size, bots.length);
});
test('a chosen face is the one shown; anything that is not a face is as if nothing was chosen', () => {
  const own = lookOf('uplayer');
  for (const who of WHO)
    for (let i = 0; i < COLOURS.length; i++) {
      facesFrom(k => (k === 'uplayer' ? who + i : k));
      assert.deepEqual(lookOf('uplayer'), [who, i]);
    }
  for (const junk of ['', undefined, null, 'hat', 'hat8', 'hat12', 'nobody3', '"><b>', 'turing0']) {
    facesFrom(k => (k === 'uplayer' && junk) || k);
    const [who, i] = lookOf('uplayer');
    assert.ok(WHO.includes(who) && COLOURS[i], `${junk} → ${who}`);
    assert.doesNotMatch(mugHTML('uplayer'), /undefined|<b>/);
    if (!junk) assert.deepEqual([who, i], own);
  }
});
test('Turing’s face is his alone', () => {
  assert.equal(lookOf(BOT.TURING)[0], 'turing');
  assert.ok(!WHO.includes('turing'));
  assert.notEqual(lookOf('turing0')[0], 'turing');
  assert.deepEqual(uses(mugHTML(BOT.TURING, { body: 'turing-body' })), ['turing-body', 'face-turing']);
  assert.deepEqual(uses(handsHTML(true)), ['turing-hands']);
  assert.deepEqual(uses(handsHTML(false)), [], 'no cards, no hands');
});
test('everything that can be sent has a drawing, and is drawn in the sender’s own face or by itself', () => {
  assert.deepEqual(Object.keys(REACTS).sort(), [...EMOJIS].sort());
  for (const key of [...BOT_PLAYERS.map(b => b.id), 'uplayer'])
    for (const e of EMOJIS) {
      const { mood, thing } = REACTS[e],
        html = mugHTML(key, { sends: e });
      if (thing) assert.deepEqual(uses(html), [`do-${thing}`]);
      else {
        assert.deepEqual(uses(html), [`face-${lookOf(key)[0]}`]);
        assert.ok(html.includes(`--${mood}:inline`), e);
        assert.ok(DEFS.includes(`var(--${mood},none)`), `${e}: ${mood} is not in the drawings`);
      }
    }
});
test('nothing is left out of a drawing, and every one has a name of its own', () => {
  assert.doesNotMatch(DEFS, /undefined|NaN/);
  assert.equal(new Set(IDS).size, IDS.length);
  const used = new Set(uses(DEFS));
  for (const id of used) assert.ok(IDS.includes(id), id);
});
