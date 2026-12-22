// The table's sounds, your-turn prompts and keeping the screen awake.
import { M, S, SESSION } from './state.js';
import { mySeat, myTurn } from './table.js';
import { store } from './util.js';

// ---- sounds ----
// sounds/*.mp3, all levelled to the same loudness. They are decoded once into memory, so a sound starts the moment it is
// asked for and can be scheduled ahead to land with an animation.
// SOUND (设置 → 声音) turns every one of them on or off, the prompts included.
const SFX = [
  'notify',
  'notify-allin',
  'notify-bank-complete',
  'check',
  'place-bet',
  'allin',
  'fold-card',
  'card-drop',
  'collect-chips',
];
const BUF = {}; // decoded sounds play on any context, also one made later
let LOADING = false;
export let SOUND = store.get('poker.sfx') !== 'off',
  AC = null;
export function setSOUND(v) {
  SOUND = v;
}
function newContext() {
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
  } catch (e) {
    AC = null;
  }
}
const resume = () => (AC ? Promise.resolve(AC.resume()).catch(() => {}) : Promise.resolve());
function load() {
  if (LOADING || !AC) return;
  LOADING = true;
  for (const n of SFX)
    fetch(`sounds/${n}.mp3`)
      .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
      .then(b => new Promise((ok, no) => AC.decodeAudioData(b, ok, no)))
      .then(buf => {
        BUF[n] = buf;
      })
      .catch(() => {});
}
// Browsers allow audio only once the page has been touched, and phones stop it whenever another app, a call or the lock
// screen takes over: iOS then calls it 'interrupted' (not 'suspended') and leaves it so. Every tap therefore makes sure
// it runs. Sometimes iOS says it runs while its clock stands still, or never starts it again; then the next tap makes a
// new one.
let BROKEN = false;
function touch() {
  if (!AC || BROKEN) {
    if (AC) Promise.resolve(AC.close()).catch(() => {});
    BROKEN = false;
    newContext();
    if (!AC) return;
  }
  if (AC.state !== 'running') resume();
  load();
  const ac = AC,
    at = ac.currentTime;
  setTimeout(() => {
    if (ac === AC && document.visibilityState === 'visible')
      BROKEN = ac.state !== 'running' || ac.currentTime === at;
  }, 600);
}
function front() {
  if (document.visibilityState === 'visible' && AC && AC.state !== 'running') resume();
}
if (typeof document !== 'undefined' && document.addEventListener) {
  // a finger counts as touching the page when it lifts, a mouse when it presses
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown'])
    document.addEventListener(type, touch, { capture: true, passive: true });
  document.addEventListener('visibilitychange', front);
  window.addEventListener('pageshow', front);
  window.addEventListener('focus', front);
}
function play(name, delay) {
  try {
    const src = AC.createBufferSource(),
      g = AC.createGain();
    src.buffer = BUF[name];
    g.gain.value = 0.8;
    src.connect(g).connect(AC.destination);
    src.start(AC.currentTime + Math.max(0, delay) / 1000);
  } catch (e) {}
}
// play a sound now, or `delay` ms from now; nothing before the page has been touched or while it is hidden
let SPY = null;
export function spySfx(f) {
  SPY = f;
} // tests: hear what would play
export function sfx(name, delay = 0) {
  if (!SOUND) return;
  if (SPY) SPY(name, delay);
  if (!AC || !BUF[name] || document.visibilityState !== 'visible') return;
  if (AC.state === 'running') return play(name, delay);
  // stopped: a sound is only worth playing if the audio is back within a moment
  const at = Date.now(),
    ac = AC;
  resume().then(() => {
    const late = Date.now() - at;
    if (ac === AC && ac.state === 'running' && late < 300) play(name, delay - late);
  });
}
// your turn: notify.mp3 + vibration (Android)
export function beep() {
  if (!SOUND) return;
  sfx('notify');
  try {
    if (navigator.vibrate) navigator.vibrate(70);
  } catch (e) {}
}
let ALERTED = '',
  VOTED_ALERT = '';
export function turnAlert() {
  voteAlert();
  if (!myTurn()) return;
  const k = SESSION + '/' + S.hand + '/' + S.turn;
  if (ALERTED === k) return;
  ALERTED = k;
  if (document.visibilityState === 'visible') beep();
}
// all-in: asked to run it once or twice (notify-allin.mp3, instead of notify), once per vote
function voteAlert() {
  const R = S && S.runout,
    m = mySeat();
  if (!R || R.stage !== 'vote' || m < 0 || !R.voters.includes(m) || (R.votes || {})[m]) return;
  const k = SESSION + '/' + S.hand + '/' + R.turn;
  if (VOTED_ALERT === k) return;
  VOTED_ALERT = k;
  sfx('notify-allin');
}

// The screen stays on while you are at a table: a phone that dims mid-hand drops its connection.
let WAKE = null,
  WAKE_BUSY = false;
export async function keepAwake() {
  const want = !!M.mode && document.visibilityState === 'visible';
  if (WAKE_BUSY || !('wakeLock' in navigator) || want === !!WAKE) return;
  WAKE_BUSY = true;
  try {
    if (want) {
      WAKE = await navigator.wakeLock.request('screen');
      WAKE.addEventListener('release', () => {
        WAKE = null;
      });
    } else {
      const w = WAKE;
      WAKE = null;
      await w.release();
    }
  } catch (e) {
  } finally {
    WAKE_BUSY = false;
  }
}
document.addEventListener('visibilitychange', keepAwake);
