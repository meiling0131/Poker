// Speech bubbles go where they hide least, once the table and your hand are both on screen. The same moment starts the
// animations (anim.js): both measure the page, so they wait for the end of a redraw instead of measuring twice.
import { after } from './anim.js';

let HOLD = 0,
  OWED = false;
export function settle() {
  if (HOLD) {
    OWED = true;
    return;
  }
  OWED = false;
  placeBubbles();
  after();
}
export function drawAll(f) {
  HOLD++;
  try {
    f();
  } finally {
    HOLD--;
  }
  if (!HOLD && OWED) settle();
}

// What a bubble should leave visible, and how much it matters per pixel covered; outside the table counts 6.
const KEEP = [
  [':is(.seat,.me) .mug', 5],
  ['.card.face', 5],
  ['.stk', 4],
  ['.pot', 3],
  ['.catch>*', 3],
  ['.won', 4],
  ['.bet', 3],
  ['.nm', 2],
  ['.card.back', 0.4],
];
const cover = (a, r) =>
  Math.max(0, Math.min(a.r, r.right) - Math.max(a.l, r.left)) *
  Math.max(0, Math.min(a.b, r.bottom) - Math.max(a.t, r.top));
const TAIL = 7,
  SPOT = new Map();
// It goes beside the speaker, over their own face-down cards, above or below them (what you send: above your face or
// beside it, or else above your cards), whichever covers least, and keeps its place while that is no worse, so it
// doesn't hop about.
// Everything is measured first and changed after: a measurement that follows a change lays the page out again.
function placeBubbles() {
  const stage = document.getElementById('stage');
  if (!stage || !stage.querySelector('.bubble')) return;
  const box = stage.getBoundingClientRect(),
    keep = [];
  for (const [sel, w] of KEEP)
    for (const el of stage.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) keep.push({ el, r, w });
    }
  const placed = [],
    changes = [];
  for (const b of stage.querySelectorAll('.bubble')) {
    const me = b.classList.contains('mine'),
      seat = stage.querySelector(me ? '#meSeat .me' : `.seat[data-i="${b.dataset.seatOf}"]`);
    if (!seat) continue;
    const s = seat.getBoundingClientRect(),
      face = seat.querySelector('.mug').getBoundingClientRect(),
      hand = me && seat.querySelector('.hc').getBoundingClientRect(),
      w = b.offsetWidth,
      h = b.offsetHeight,
      cx = (face.left + face.right) / 2,
      cy = (face.top + face.bottom) / 2,
      at = b.parentElement.getBoundingClientRect();
    // above or below: centred on the speaker, or reaching out to one side with the tail still on them
    const across = (y, t, ax = cx) => [ax - w / 2, ax - 20, ax + 20 - w].map(x => ({ x, y, t, ax }));
    const spots = me
      ? [
          ...across(face.top - TAIL - h, 'down'),
          { x: face.left - TAIL - w, y: cy - h / 2, t: 'right', ay: cy },
          // away from the face: only when there is much in the way there
          ...across(hand.top - TAIL - h, 'down', (hand.left + hand.right) / 2).map(o => ({
            ...o,
            far: w * h,
          })),
        ]
      : [
          { x: face.right + TAIL, y: cy - h / 2, t: 'left', ay: cy },
          { x: face.left - TAIL - w, y: cy - h / 2, t: 'right', ay: cy },
          ...across(face.top - TAIL - h, 'down'),
          ...across(s.bottom + TAIL, 'up'),
        ];
    // the speaker's own face-down cards may be covered, nothing else of theirs
    const own = g => g.w < 1 && seat.contains(g.el);
    for (const o of spots) {
      // slide along the table's edge rather than over it
      if (o.ax != null) o.x = Math.max(box.left + 6, Math.min(box.right - 6 - w, o.x));
      else o.y = Math.max(box.top + 2, Math.min(box.bottom - 2 - h, o.y));
      const R = { l: o.x, t: o.y, r: o.x + w, b: o.y + h };
      o.cost = 6 * (w * h - cover(R, box)) + (o.far || 0);
      for (const g of keep) if (!own(g)) o.cost += g.w * cover(R, g.r);
      for (const q of placed) o.cost += 5 * cover(R, q);
    }
    let k = 0;
    spots.forEach((o, j) => {
      if (o.cost < spots[k].cost) k = j;
    });
    const key = b.dataset.bubbleUntil + '|' + b.dataset.seatOf,
      was = SPOT.get(key);
    if (was != null && spots[was].cost <= spots[k].cost + 50) k = was;
    SPOT.delete(key);
    SPOT.set(key, k);
    if (SPOT.size > 40) SPOT.delete(SPOT.keys().next().value);
    const o = spots[k],
      tail =
        o.ax != null
          ? ['--tx', Math.max(12, Math.min(w - 12, o.ax - o.x))]
          : ['--ty', Math.max(10, Math.min(h - 10, o.ay - o.y))];
    changes.push(() => {
      b.style.left = Math.round(o.x - at.left) + 'px';
      b.style.top = Math.round(o.y - at.top) + 'px';
      b.dataset.tail = o.t;
      b.style.setProperty(tail[0], Math.round(tail[1]) + 'px');
    });
    placed.push({ left: o.x, top: o.y, right: o.x + w, bottom: o.y + h });
  }
  for (const f of changes) f();
}
// a turned phone moves everything: the bubbles, and where the chips fly from
if (typeof window !== 'undefined') window.addEventListener('resize', settle);
