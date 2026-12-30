// A track with a chip on it to slide an amount: for a raise, and for the bank. A touch anywhere on it moves the chip
// there, which a phone's own slider doesn't do. That slider is still in the page, for the keyboard and screen readers.
import { esc } from '../util.js';

const MOVED = {};
// at: 0 to 1; stops: [{ at, label }] printed over the track; text: what the amount is, in words
export const trackHTML = ({ id, at, stops, label, text, chip, steps = 1000 }) =>
  `<div class="track" data-track="${id}" style="--val:${at.toFixed(4)}">
    <div class="stops" aria-hidden="true">${stops.map(s => `<span class="${Math.abs(s.at - at) < 0.001 ? 'on' : ''}" style="--at:${s.at.toFixed(4)}">${s.label}</span>`).join('')}</div>
    <div class="rail" aria-hidden="true">${stops.map(s => `<i style="--at:${s.at.toFixed(4)}"></i>`).join('')}<b></b></div>
    <i class="grip disc d${chip}"></i>
    <input type="range" min="0" max="${steps}" step="1" value="${Math.round(at * steps)}" aria-label="${esc(label)}" aria-valuetext="${esc(text)}">
  </div>`;
// f(at) runs while the chip is moved, f(at, true) when it is put down
export function onTrack(id, f) {
  MOVED[id] = f;
}
let HELD = null;
function slide(e, done) {
  const r = HELD.querySelector('.rail').getBoundingClientRect(),
    f = MOVED[HELD.dataset.track];
  if (f && r.width) f(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), done);
}
document.addEventListener('pointerdown', e => {
  const t = e.target.closest('.track');
  if (!t || e.button) return;
  HELD = t;
  t.classList.add('held');
  t.setPointerCapture(e.pointerId);
  slide(e);
});
document.addEventListener('pointermove', e => {
  if (HELD) slide(e);
});
for (const type of ['pointerup', 'pointercancel'])
  document.addEventListener(type, e => {
    if (!HELD) return;
    HELD.classList.remove('held');
    if (type === 'pointerup') slide(e, true);
    HELD = null;
  });
// from the keyboard
document.addEventListener('input', e => {
  const t = e.target.closest('.track');
  if (t && MOVED[t.dataset.track]) MOVED[t.dataset.track](e.target.value / e.target.max, true);
});
