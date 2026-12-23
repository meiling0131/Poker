// The table's sounds, your-turn prompts and keeping the screen awake.
import { M, S, SESSION } from './state.js';
import { mySeat, myTurn } from './table.js';
import { NAMES, TUNED, makeSound } from './sounds.js';
import { store } from './util.js';

// ---- sounds ----
// Made once (sounds.js) and kept, so a sound starts the moment it is asked for and can be scheduled ahead to land with
// an animation. SOUND (设置 → 声音) turns every one of them on or off, the prompts included.
const BUF = {}; // they play on any audio context, also one made later
let MAKING = false,
  FETCHING = false;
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
// one at a time, so that the tap that starts it is answered at once
function makeAll() {
  if (MAKING || !AC) return;
  MAKING = true;
  const ac = AC,
    rate = ac.sampleRate,
    todo = NAMES.slice();
  const next = () => {
    const name = todo.shift(),
      ears = makeSound(name, rate),
      buf = ac.createBuffer(2, ears[0].length, rate);
    ears.forEach((ear, i) => buf.getChannelData(i).set(ear));
    BUF[name] = buf;
    if (todo.length) setTimeout(next, 0);
  };
  setTimeout(next, 0);
}
// the chips of a bet are a recording; without a connection the next tap asks for it again
function fetchBet() {
  if (FETCHING || BUF.bet || !AC) return;
  FETCHING = true;
  fetch('sounds/bet.mp3')
    .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
    .then(b => new Promise((ok, no) => AC.decodeAudioData(b, ok, no)))
    .then(buf => {
      BUF.bet = buf;
    })
    .catch(() => {})
    .then(() => {
      FETCHING = false;
    });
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
  makeAll();
  fetchBet();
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
    // chips and cards never fall twice in quite the same way
    if (!TUNED.has(name)) {
      src.playbackRate.value = 0.94 + 0.12 * Math.random();
      g.gain.value = 0.75 + 0.25 * Math.random();
    }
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
// your turn: two notes, and a shake (Android)
export function beep() {
  if (!SOUND) return;
  sfx('turn');
  try {
    if (navigator.vibrate) navigator.vibrate(70);
  } catch (e) {}
}
let ALERTED = '',
  VOTED_ALERT = '';
export function turnAlert() {
  voteAlert();
  // or the deal waits for you to say whether you straddle
  if (!myTurn() && !(S?.street === 'idle' && S.ask?.key === M.me)) return;
  const k = SESSION + '/' + S.hand + '/' + S.turn;
  if (ALERTED === k) return;
  ALERTED = k;
  if (document.visibilityState === 'visible') beep();
}
// all-in: asked to run it once or twice, once per vote
function voteAlert() {
  const R = S && S.runout,
    m = mySeat();
  if (!R || R.stage !== 'vote' || m < 0 || !R.voters.includes(m) || (R.votes || {})[m]) return;
  const k = SESSION + '/' + S.hand + '/' + R.turn;
  if (VOTED_ALERT === k) return;
  VOTED_ALERT = k;
  sfx('twice');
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
