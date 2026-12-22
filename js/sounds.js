// The table's sounds. They are made here, by code, like the pictures: wood, felt, paper and clay, touched softly in a
// small room. Nothing is shrill, and they are all about as loud as each other (tests/sounds.test.js measures them).
// Only the chips of a bet are a recording (sounds/bet.mp3, played by fx.js).
const TAU = 2 * Math.PI;

// the same dice every time, so a sound is the same on every phone
let seed = 1;
const dice = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const near = (x, by) => x * (1 + by * (2 * dice() - 1));

// ---- what a sound is made of. All of it is added to `out`, from `at` seconds on ----
// A note: tones that die away, each [times hz, how loud, seconds until it is gone]. `soft`: how long the touch itself
// takes; the longer, the rounder.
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
// A thing that is hit: a table, a card, a chip. It has a great many tones, so that none of them is heard as a note: from
// `low` Hz up one about every `every` Hz, fainter above `dull` Hz, and the higher, the sooner it is gone (after
// `ring` / hz seconds, `most` at the most).
function hit(out, rate, at, level, { low, every, dull, ring, most, soft }) {
  const tones = [];
  let sum = 0;
  for (let hz = near(low, 0.1); hz < Math.min(4 * dull, 0.45 * rate); hz += every * (0.4 + 1.2 * dice())) {
    const loud = ((0.4 + 0.6 * dice()) * (dice() < 0.5 ? -1 : 1)) / (1 + (hz / dull) ** 2.5);
    tones.push([hz, loud, Math.min(most, ring / hz)]);
    sum += loud * loud;
  }
  strike(out, rate, at, 1, level / Math.sqrt(sum), tones, soft);
}
// A thing that slides: the felt brushes it thousands of times a second, and what is heard is the thing itself, its few
// broad `tones` [hz, how loud], duller the slower it goes (nothing much above `slow` to `fast` Hz). It is fastest at
// `peak` of its `secs`, 0 to 1.
function slide(out, rate, at, secs, level, { tones, slow, fast, peak }) {
  const from = Math.round(at * rate),
    n = Math.round(secs * rate),
    often = 3000 / rate,
    parts = tones.map(([hz, loud]) => {
      const g = Math.tan(Math.PI * Math.min(0.45, hz / rate));
      return { g, loud, d: 1 / (1 + g / 2 + g * g), a: 0, b: 0 };
    });
  let x = 0,
    y = 0;
  for (let k = 0; k < n && from + k < out.length; k++) {
    const t = k / n,
      speed = t < peak ? Math.sin((Math.PI * t) / peak / 2) ** 2 : ((1 - t) / (1 - peak)) ** 1.55,
      brush = 0.25 * (2 * dice() - 1) + (dice() < often ? (0.75 * (2 * dice() - 1)) / Math.sqrt(often) : 0);
    let heard = 0;
    // each tone: a band pass (state variable filter)
    for (const p of parts) {
      const high = (brush - (0.5 + p.g) * p.a - p.b) * p.d,
        band = p.g * high + p.a;
      p.a = p.g * high + band;
      p.b += 2 * p.g * band;
      heard += band * p.loud;
    }
    const open = 1 - Math.exp((-TAU * (slow + (fast - slow) * speed)) / rate);
    x += (heard - x) * open;
    y += (x - y) * open;
    out[from + k] += y * level * speed;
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
const WOOD = { low: 130, every: 46, dull: 820, ring: 46, most: 0.13, soft: 0.0009 },
  FELT = { low: 130, every: 40, dull: 560, ring: 22, most: 0.055, soft: 0.0022 },
  PAPER = { low: 900, every: 200, dull: 2500, ring: 11, most: 0.018, soft: 0.0005 },
  CLAY = { low: 1420, every: 590, dull: 3000, ring: 50, most: 0.02, soft: 0.0005 };
const CARD = [
    [1220, 1],
    [2430, 0.32],
    [4580, 0.1],
  ],
  STACK = [
    [330, 1],
    [800, 0.5],
  ];
// a chip on another chip, no two alike
const chip = (out, rate, at, level) => hit(out, rate, at, level, { ...CLAY, low: near(CLAY.low, 0.14) });
// a stack pushed over: it slides, and `n` chips knock together, most of them in the middle of `secs`
function push(out, rate, secs, n, level) {
  slide(out, rate, 0, secs, level, { tones: STACK, slow: 450, fast: 1500, peak: 0.45 });
  for (let k = 0; k < n; k++) chip(out, rate, (secs * (dice() + dice())) / 2, near(level, 0.5));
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

// name → [which throw of the dice, seconds, how much of the room is in it, how long it lingers there, what happens]
const SOUNDS = {
  // your turn
  turn: [
    20,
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
    21,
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
    22,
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
  // two knocks on the table
  check: [
    23,
    0.5,
    0.1,
    0.3,
    (o, r) => {
      hit(o, r, 0, 0.32, WOOD);
      hit(o, r, 0.12, 0.37, WOOD);
    },
  ],
  // the whole stack pushed over
  allin: [
    25,
    0.9,
    0.12,
    0.4,
    (o, r) => {
      push(o, r, 0.46, 20, 0.23);
      hit(o, r, 0.46, 0.04, FELT);
      chip(o, r, 0.465, 0.38);
      chip(o, r, 0.545, 0.19);
    },
  ],
  // two cards sliding away, one just behind the other
  fold: [
    26,
    0.46,
    0.08,
    0.3,
    (o, r) => {
      for (const [at, level] of [
        [0, 0.24],
        [0.036, 0.2],
      ])
        slide(o, r, at, 0.265, level, { tones: CARD, slow: 1200, fast: 2600, peak: 0.43 });
      hit(o, r, 0.29, 0.007, PAPER);
    },
  ],
  // one card dealt
  deal: [
    27,
    0.3,
    0.08,
    0.25,
    (o, r) => {
      slide(o, r, 0, 0.1, 0.31, { tones: CARD, slow: 1000, fast: 4500, peak: 0.42 });
      hit(o, r, 0.076, 0.046, PAPER);
    },
  ],
  // a card turned over in the middle
  card: [
    28,
    0.36,
    0.08,
    0.25,
    (o, r) => {
      slide(o, r, 0, 0.113, 0.375, { tones: CARD, slow: 1100, fast: 5700, peak: 0.42 });
      hit(o, r, 0.087, 0.16, PAPER);
      hit(o, r, 0.087, 0.02, FELT);
    },
  ],
  // the pot goes to whoever won it
  pot: [
    29,
    0.7,
    0.12,
    0.4,
    (o, r) => {
      push(o, r, 0.32, 13, 0.2);
      hit(o, r, 0.33, 0.016, FELT);
      chip(o, r, 0.335, 0.26);
    },
  ],
};
export const NAMES = Object.keys(SOUNDS);
// these are music and stay in tune; the others never fall twice in quite the same way (fx.js)
export const TUNED = new Set(['turn', 'twice', 'bank']);
// one sound, as the samples for the left and the right ear
export function makeSound(name, rate) {
  const [dealt, secs, wet, linger, play] = SOUNDS[name],
    dry = new Float32Array(Math.round(secs * rate));
  seed = dealt;
  play(dry, rate);
  return room(dry, rate, wet, linger);
}
