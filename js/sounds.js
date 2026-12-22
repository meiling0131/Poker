// The table's sounds. They are made here, by code, like the pictures: there are no files. Wood, felt and paper, touched
// softly in a small room. Nothing begins with a click, nothing is shrill, and they are all about as loud as each other
// (tests/sounds.test.js measures them).
const TAU = 2 * Math.PI;

// the same dice every time, so a sound is the same on every phone
let seed = 1;
const dice = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const near = (x, by) => x * (1 + by * (2 * dice() - 1));

// ---- what a sound is made of. All of it is added to `out`, from `at` seconds on ----
// Something struck: tones that die away, each [times hz, how loud, seconds until it is gone]. `soft`: how long the touch
// itself takes; the longer, the rounder.
function strike(out, rate, at, hz, level, tones, soft) {
  const from = Math.round(at * rate),
    rise = Math.max(1, Math.round(soft * rate));
  for (const [times, loud, secs] of tones) {
    const w = (TAU * hz * times) / rate,
      fall = 10 ** (-3 / (secs * rate)),
      end = Math.min(out.length, from + Math.round(1.3 * secs * rate));
    let gain = level * loud;
    for (let i = from; i < end; i++) {
      const k = i - from;
      out[i] += Math.sin(w * k) * gain * (k < rise ? 0.5 - 0.5 * Math.cos((Math.PI * k) / rise) : 1);
      gain *= fall;
    }
  }
}
// Something rubbed: air between `low` and `high` Hz that swells and dies within `secs`; `peak`: where in it, 0 to 1.
function rub(out, rate, at, secs, level, low, high, peak = 0.3) {
  const from = Math.round(at * rate),
    n = Math.round(secs * rate),
    a = 1 - Math.exp((-TAU * high) / rate),
    b = 1 - Math.exp((-TAU * low) / rate);
  let x = 0,
    y = 0,
    z = 0,
    deep = 0;
  for (let k = 0; k < n && from + k < out.length; k++) {
    x += (2 * dice() - 1 - x) * a;
    y += (x - y) * a;
    z += (y - z) * a;
    deep += (z - deep) * b;
    const t = k / n,
      s = t < peak ? t / peak : (1 - t) / (1 - peak);
    out[from + k] += (z - deep) * level * s * s * (3 - 2 * s);
  }
}
// The room: small, with curtains. Six echoes go round in it, darker each time, a little different at each ear.
function room(dry, rate, wet, secs) {
  return [0, 1].map(ear => {
    const n = dry.length,
      far = new Float32Array(n);
    for (const ms of [22.9, 25.7, 28.9, 32.3, 36.1, 39.7]) {
      const d = Math.round(((ms + 0.7 * ear) * rate) / 1000),
        line = new Float32Array(d),
        back = 10 ** ((-3 * d) / rate / secs),
        dark = 1 - Math.exp((-TAU * 1800) / rate);
      let low = 0;
      for (let i = 0, k = 0; i < n; i++, k = k + 1 === d ? 0 : k + 1) {
        const y = line[k];
        low += (y - low) * dark;
        line[k] = dry[i] + low * back;
        far[i] += low;
      }
    }
    for (const ms of [8.9, 5.3, 1.9]) {
      const d = Math.round(((ms + 0.4 * ear) * rate) / 1000),
        line = new Float32Array(d);
      for (let i = 0, k = 0; i < n; i++, k = k + 1 === d ? 0 : k + 1) {
        const y = line[k] - 0.5 * far[i];
        line[k] = far[i] + 0.5 * y;
        far[i] = y;
      }
    }
    const end = Math.round(0.06 * rate);
    for (let i = 0; i < n; i++) far[i] = (dry[i] + far[i] * wet) * Math.min(1, (n - 1 - i) / end);
    return far;
  });
}

// ---- the things on the table ----
// a chip coming down on another: clay, not glass
function chip(out, rate, at, level) {
  const hz = near(980, 0.16);
  strike(
    out,
    rate,
    at,
    hz,
    level,
    [
      [1, 1, 0.05],
      [1.73, 0.45, 0.034],
      [2.36, 0.2, 0.024],
    ],
    0.001,
  );
  strike(out, rate, at, near(330, 0.1), level * 0.6, [[1, 1, 0.06]], 0.002);
  strike(out, rate, at + near(0.013, 0.3), hz * 1.04, level * 0.3, [[1, 1, 0.03]], 0.001);
  rub(out, rate, at, 0.005, level * 1.6, 900, 3200, 0.2);
}
// a lot of them, pushed: most in the middle of `secs`, no two alike
function chips(out, rate, at, secs, n, level) {
  for (let k = 0; k < n; k++) chip(out, rate, at + (secs * (dice() + dice())) / 2, near(level, 0.5));
}
// something light set down on the felt
function pat(out, rate, at, level) {
  strike(
    out,
    rate,
    at,
    240,
    level,
    [
      [1, 1, 0.07],
      [1.9, 0.75, 0.05],
      [3.2, 0.3, 0.03],
    ],
    0.0025,
  );
  rub(out, rate, at, 0.03, level * 2, 250, 1100, 0.15);
}
// a knuckle on the wood under the felt
function knock(out, rate, at, level) {
  const hz = near(238, 0.04);
  strike(
    out,
    rate,
    at,
    hz,
    level,
    [
      [1, 0.9, 0.1],
      [2.07, 1, 0.075],
      [3.4, 0.8, 0.05],
      [5.1, 0.2, 0.025],
    ],
    0.0016,
  );
  rub(out, rate, at, 0.02, level * 1.4, 300, 1500, 0.1);
}
// a note: a felt mallet on a bar of wood
function note(out, rate, at, hz, level) {
  strike(
    out,
    rate,
    at,
    hz,
    level,
    [
      [1, 1, 0.85],
      [1.0022, 0.45, 0.7],
      [2, 0.09, 0.4],
      [3.93, 0.08, 0.14],
    ],
    0.005,
  );
  rub(out, rate, at, 0.022, level * 0.5, 200, 900, 0.2);
}
// E major, and no two notes so close that they rub against each other
const E4 = 329.63,
  Gs4 = 415.3,
  B4 = 493.88,
  E5 = 659.26,
  Fs5 = 739.99;

// name → [seconds, how much of the room is in it, how long it lingers there, what happens]
const SOUNDS = {
  // your turn
  turn: [
    1.15,
    0.16,
    0.6,
    (o, r) => {
      note(o, r, 0, B4, 0.15);
      note(o, r, 0.13, E5, 0.17);
    },
  ],
  // everybody is all in: once or twice?
  twice: [
    1.4,
    0.18,
    0.7,
    (o, r) => {
      note(o, r, 0, E4, 0.19);
      note(o, r, 0.15, B4, 0.17);
      note(o, r, 0.3, Fs5, 0.16);
    },
  ],
  // the chips are yours, or back in your balance
  bank: [
    1.2,
    0.16,
    0.6,
    (o, r) => {
      chip(o, r, 0, 0.15);
      chip(o, r, 0.07, 0.11);
      note(o, r, 0.13, Gs4, 0.13);
      note(o, r, 0.19, E5, 0.14);
    },
  ],
  check: [
    0.5,
    0.1,
    0.35,
    (o, r) => {
      knock(o, r, 0, 0.32);
      knock(o, r, 0.125, 0.25);
    },
  ],
  // a few chips set down
  bet: [
    0.5,
    0.1,
    0.35,
    (o, r) => {
      pat(o, r, 0, 0.17);
      for (const [at, level] of [
        [0, 0.3],
        [0.047, 0.2],
        [0.071, 0.25],
        [0.132, 0.12],
      ])
        chip(o, r, at, level);
    },
  ],
  // the whole stack pushed over
  allin: [
    1,
    0.12,
    0.45,
    (o, r) => {
      rub(o, r, 0, 0.5, 0.6, 250, 900, 0.5);
      chips(o, r, 0, 0.5, 18, 0.18);
      pat(o, r, 0.5, 0.4);
      chip(o, r, 0.505, 0.23);
      chip(o, r, 0.585, 0.1);
    },
  ],
  // cards sliding away
  fold: [
    0.42,
    0.08,
    0.3,
    (o, r) => {
      rub(o, r, 0, 0.17, 0.8, 500, 1500, 0.35);
      pat(o, r, 0.13, 0.09);
    },
  ],
  // one card dealt
  deal: [
    0.32,
    0.08,
    0.3,
    (o, r) => {
      rub(o, r, 0, 0.075, 0.66, 600, 1800, 0.45);
      pat(o, r, 0.058, 0.09);
    },
  ],
  // a card turned over in the middle
  card: [
    0.42,
    0.1,
    0.35,
    (o, r) => {
      rub(o, r, 0, 0.05, 0.7, 700, 2000, 0.4);
      pat(o, r, 0.045, 0.28);
    },
  ],
  // the pot goes to whoever won it
  pot: [
    0.85,
    0.12,
    0.45,
    (o, r) => {
      rub(o, r, 0, 0.34, 0.45, 250, 900, 0.4);
      chips(o, r, 0, 0.36, 10, 0.17);
      pat(o, r, 0.37, 0.25);
      chip(o, r, 0.375, 0.17);
    },
  ],
};
export const NAMES = Object.keys(SOUNDS);
// these are music and stay in tune; the others never fall twice in quite the same way (fx.js)
export const TUNED = new Set(['turn', 'twice', 'bank']);
// one sound, as the samples for the left and the right ear
export function makeSound(name, rate) {
  const [secs, wet, linger, play] = SOUNDS[name],
    dry = new Float32Array(Math.round(secs * rate));
  seed = 20 + NAMES.indexOf(name);
  play(dry, rate);
  return room(dry, rate, wet, linger);
}
