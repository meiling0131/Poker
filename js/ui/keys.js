// The keyboard at the table: F, C and R for the three buttons, N for the next hand, S to straddle in it; while a bet is
// sized the arrows change it, digits type it and Enter makes it. The same key twice, or Enter, answers a question; Escape
// takes it back.
import {
  PENDING_ACTION,
  RAISE_AT,
  pendingIsCurrent,
  raiseStops,
  setRaiseAt,
  sizerIsOpen,
} from '../actions.js';
import { BB } from '../settings.js';
import { M, S } from '../state.js';
import { mySeat } from '../table.js';
import { ACT } from './events.js';
import { justChanged } from './hero-view.js';
import { sheetNow } from './sheet.js';

const KEY = { f: 'fold', c: 'call', r: 'raise', n: 'next', s: 'straddle' };
let TYPED = '',
  TYPED_AT = 0;
function sizing(e) {
  const stops = raiseStops(S.seats[mySeat()]);
  if (/^\d$/.test(e.key)) {
    TYPED = (Date.now() - TYPED_AT < 1500 ? TYPED : '') + e.key;
    TYPED_AT = Date.now();
    setRaiseAt(Number(TYPED));
  } else if (e.key === 'ArrowRight') setRaiseAt(RAISE_AT + (e.shiftKey ? 5 : 1) * BB);
  else if (e.key === 'ArrowLeft') setRaiseAt(RAISE_AT - (e.shiftKey ? 5 : 1) * BB);
  else if (e.key === 'ArrowUp') setRaiseAt((stops.find(s => s.v > RAISE_AT) || stops.at(-1)).v);
  else if (e.key === 'ArrowDown') setRaiseAt((stops.findLast(s => s.v < RAISE_AT) || stops[0]).v);
  else if (e.key === 'Enter') ACT.go();
  else return false;
  return true;
}
document.addEventListener('keydown', e => {
  if (
    !M.mode ||
    !S ||
    sheetNow() ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.isComposing ||
    (e.repeat && !sizerIsOpen())
  )
    return;
  const at = e.target;
  if (at.closest && at.closest('input:not([type=range]),textarea')) return;
  // a focused button takes its own Enter
  if (e.key === 'Enter' && at.closest && at.closest('button')) return;
  const asking = pendingIsCurrent(),
    act = KEY[e.key.toLowerCase()];
  let done = true;
  if (e.key === 'Escape') ACT.cancel();
  else if (asking) {
    const same = act && (act === PENDING_ACTION.type || (act === 'raise' && PENDING_ACTION.type === 'raise'));
    if ((e.key === 'Enter' || same) && !justChanged()) ACT.confirm();
    else done = false;
  } else if (sizerIsOpen() && sizing(e)) done = true;
  else if (act && !justChanged()) ACT[act]();
  else done = false;
  if (done) e.preventDefault();
});
