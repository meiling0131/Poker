// The table's sound after a phone has been elsewhere (js/fx.js). iOS stops the page's audio whenever another app, a call
// or the lock screen takes over, and does not start it again: the page has to.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../tools/headless.js';

const on = {};
document.addEventListener = (type, f) => (on[type] ||= []).push(f);
globalThis.addEventListener = document.addEventListener;
const fire = type => (on[type] || []).forEach(f => f({ type }));
const turn = () => new Promise(r => setImmediate(r));
const tap = async () => {
  for (const t of ['pointerdown', 'pointerup', 'touchend', 'click']) fire(t);
  await turn();
};
document.visibilityState = 'visible';
let made = [],
  played = [],
  startsAs = 'running';
globalThis.AudioContext = class {
  constructor() {
    this.state = 'suspended';
    this.stands = false;
    this.asked = 0;
    this.wakes = true;
    made.push(this);
  }
  get currentTime() {
    return this.state === 'running' && !this.stands ? performance.now() / 1000 : 1;
  }
  async resume() {
    this.asked++;
    if (this.wakes) this.state = startsAs;
  }
  async close() {
    this.state = 'closed';
  }
  get sampleRate() {
    return 8000;
  }
  createBuffer(ears, length) {
    const made = Array.from({ length: ears }, () => new Float32Array(length));
    return { getChannelData: i => made[i] };
  }
  decodeAudioData(bytes, ok) {
    ok({ bytes });
  }
  createGain() {
    return { gain: { value: 1 }, connect: x => x };
  }
  createBufferSource() {
    return { connect: x => x, playbackRate: { value: 1 }, start: () => played.push(this) };
  }
};
let fetched = [],
  online = false;
globalThis.fetch = async file => {
  fetched.push(file);
  return { ok: online, status: online ? 200 : 503, arrayBuffer: async () => new ArrayBuffer(8) };
};
const { sfx, AC, setSOUND } = await import('../js/fx.js');
const fx = await import('../js/fx.js');
setSOUND(true);
beforeEach(async () => {
  played = [];
  startsAs = 'running';
  document.visibilityState = 'visible';
});

test('nothing sounds before the page is touched; the first tap starts it', async () => {
  sfx('check');
  assert.equal(AC, null);
  await tap();
  assert.equal(made.length, 1);
  assert.equal(fx.AC.state, 'running');
  advance(100); // they are made one after another
  sfx('check');
  assert.equal(played.length, 1);
});

test('the recording of the chips is fetched on a tap, again if that failed, and then never more', async () => {
  assert.deepEqual([...new Set(fetched)], ['sounds/bet.mp3']);
  sfx('bet');
  assert.equal(played.length, 0, 'not there yet');
  online = true;
  await tap();
  sfx('bet');
  assert.equal(played.length, 1);
  fetched = [];
  await tap();
  assert.deepEqual(fetched, []);
});

test('back from another app the sound comes back, by itself or with the next tap', async () => {
  for (const state of ['interrupted', 'suspended']) {
    const ac = fx.AC;
    document.visibilityState = 'hidden';
    fire('visibilitychange');
    ac.state = state;
    document.visibilityState = 'visible';
    fire('visibilitychange');
    await turn();
    assert.equal(ac.state, 'running', `${state}: on coming back`);
    ac.state = state; // iOS may want a tap for it
    await tap();
    assert.equal(ac.state, 'running', `${state}: on a tap`);
    played = [];
    sfx('check');
    assert.equal(played.length, 1);
  }
});

test('an audio context that never starts again, or says it runs while its clock stands still, is replaced', async () => {
  for (const broken of ['stuck', 'dead']) {
    const ac = fx.AC;
    if (broken === 'stuck') ac.stands = true;
    else {
      ac.state = 'interrupted';
      ac.wakes = false;
    }
    fire('visibilitychange');
    await tap();
    advance(1000);
    await tap();
    assert.notEqual(fx.AC, ac, `${broken}: a new one`);
    assert.equal(ac.state, 'closed');
    played = [];
    sfx('check'); // the sounds already made still play
    assert.deepEqual(played, [fx.AC]);
    advance(1000);
    await tap();
    assert.equal(made.at(-1), fx.AC, 'and that one is kept');
  }
});

test('sounds asked for while the audio is stopped do not all play when it starts again', async () => {
  const ac = fx.AC;
  ac.state = 'interrupted';
  ac.wakes = false;
  for (let i = 0; i < 20; i++) sfx('bet');
  await turn();
  ac.wakes = true;
  ac.state = 'running';
  await turn();
  assert.equal(played.length, 0);
});
