// Sheets of paper that open over the lobby or the table: settings, your name, a player's card, the bank, the records.
// From the bottom of the screen on a phone, in the middle or down the side on a bigger one (css/sheets.css). One opened
// from another goes back to it. The page behind can't be reached meanwhile; Escape, the ×, a tap beside the sheet or a
// pull down closes it.
import { $ } from '../util.js';
import { tr } from '../i18n.js';
import { draw } from './morph.js';
import { icon } from './parts.js';

// kind → (what it was opened with) => { title, body, foot, side: down the side of a wide screen, lock: no way round it }
const KINDS = {};
export function defineSheets(o) {
  Object.assign(KINDS, o);
}
let OPEN = [],
  SHOWN = null, // the sheet on screen
  FROM = null, // where the focus was before the first one opened
  GOING = null;
const WATCH = [];
// f(kind) whenever another sheet comes to the top ('' when the last one closes)
export function onSheet(f) {
  WATCH.push(f);
}
const top = () => OPEN[OPEN.length - 1] || null;
export const sheetNow = () => (top() ? top().kind : '');
export const sheetData = () => (top() ? top().o : null);

export function openSheet(kind, o = {}) {
  if (top() && top().kind === kind) OPEN.pop();
  if (!OPEN.length) FROM = document.activeElement;
  OPEN.push({ kind, o, id: {} });
  // on a first visit the language is asked before anything else: an invite's name sheet waits under it
  if (OPEN.length > 1 && OPEN.at(-2).kind === 'lang') OPEN.push(...OPEN.splice(-2, 1));
  renderSheet();
}
// another sheet in place of this one, not on top of it
export function swapSheet(kind, o = {}) {
  OPEN.pop();
  openSheet(kind, o);
}
export function closeSheet(kind = '') {
  if (!OPEN.length || (kind && !OPEN.some(s => s.kind === kind))) return;
  if (kind) OPEN = OPEN.filter(s => s.kind !== kind);
  else OPEN.pop();
  renderSheet();
}
export function closeSheets() {
  if (!OPEN.length) return;
  OPEN = [];
  renderSheet();
}
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function renderSheet() {
  const host = $('sheets'),
    s = top();
  if (!host) return;
  for (const id of ['bar', 'menu', 'game']) $(id).inert = !!s;
  if (!s) {
    if (!SHOWN) return;
    SHOWN = null;
    host.classList.add('going');
    clearTimeout(GOING);
    GOING = setTimeout(
      () => {
        host.replaceChildren();
        host.hidden = true;
      },
      still() ? 0 : 190,
    );
    if (FROM && FROM.isConnected) FROM.focus({ preventScroll: true });
    FROM = null;
    for (const f of WATCH) f('');
    return;
  }
  const v = KINDS[s.kind](s.o),
    fresh = SHOWN !== s.id;
  clearTimeout(GOING);
  host.hidden = false;
  host.classList.remove('going');
  host.classList.toggle('side', !!v.side);
  // the first one slides in; one that follows it only changes what the paper says
  if (fresh) {
    host.classList.toggle('coming', !SHOWN);
    // what was typed into the sheet below is still there when this one closes
    const below = OPEN.find(o => o.id === SHOWN);
    if (below)
      below.typed = [...host.querySelectorAll('input[id]:not([type="range"])')].map(el => [el.id, el.value]);
    host.replaceChildren();
  }
  draw(
    host,
    `<button type="button" class="sheet-bg" tabindex="-1"${v.lock ? ' disabled' : ' data-close="1"'} aria-label="${tr('关闭')}"></button>
    <div class="sheet-card" data-kind="${s.kind}" role="${v.lock ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-labelledby="sheetTitle" tabindex="-1">
      <header class="sheet-head">${OPEN.length > 1 && !v.lock ? `<button type="button" class="icon-btn" data-back="1" aria-label="${tr('返回')}">${icon('back')}</button>` : '<i></i>'}<h2 id="sheetTitle">${v.title}</h2>${v.lock ? '<i></i>' : `<button type="button" class="icon-btn" data-close="1" aria-label="${tr('关闭')}">${icon('close')}</button>`}</header>
      <div class="sheet-body">${v.body || ''}</div>
      ${v.foot ? `<footer class="sheet-foot">${v.foot}</footer>` : ''}
    </div>`,
  );
  if (!fresh) return;
  SHOWN = s.id;
  for (const [id, text] of s.typed || []) if ($(id)) $(id).value = text;
  for (const f of WATCH) f(s.kind);
  const card = host.querySelector('.sheet-card');
  (card.querySelector('[data-focus]') || card).focus({ preventScroll: true });
}

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !top() || e.isComposing) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!KINDS[top().kind](top().o).lock) closeSheet();
});
// pulling a sheet down by its top puts it away
document.addEventListener('pointerdown', e => {
  const head = e.target.closest('.sheet-head');
  // a sheet that has to be answered (lock) stays
  if (!head || head.closest('[role="alertdialog"]') || e.target.closest('button')) return;
  if (matchMedia('(min-width:700px)').matches) return;
  const card = head.parentElement,
    y0 = e.clientY,
    t0 = Date.now();
  let dy = 0;
  const move = m => {
    dy = Math.max(0, m.clientY - y0);
    card.style.transform = `translateY(${dy}px)`;
  };
  const end = () => {
    head.removeEventListener('pointermove', move);
    head.removeEventListener('pointerup', end);
    head.removeEventListener('pointercancel', end);
    if (dy > 90 || (dy > 30 && dy / (Date.now() - t0) > 0.6)) closeSheets();
    else card.style.transform = '';
  };
  head.setPointerCapture(e.pointerId);
  head.addEventListener('pointermove', move);
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
});
