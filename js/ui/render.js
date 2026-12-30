// The top-level render, and what happens once a second.
import {
  PENDING_ACTION,
  SIZER,
  cancelAction,
  pendingIsCurrent,
  runBuyIn,
  runPre,
  sizerIsOpen,
} from '../actions.js';
import { keepAwake, turnAlert } from '../fx.js';
import { tr } from '../i18n.js';
import { refreshBalance } from '../modes.js';
import { adoptStake } from '../settings.js';
import { M, S, view } from '../state.js';
import { myTurn } from '../table.js';
import { $, dayPhase, easternDay, resetInLabel, secsLeft } from '../util.js';
import { renderBar } from './bar-view.js';
import { renderHero } from './hero-view.js';
import { closingLabel, refreshBoard, renderLobby } from './lobby-view.js';
import { draw } from './morph.js';
import { drawAll } from './notes.js';
import { closeSheet, openSheet, renderSheet, sheetNow } from './sheet.js';
import { renderTable } from './table-view.js';

const AT_TABLE = ['bank', 'player', 'records', 'squid', 'exit', 'overtime']; // sheets that go when the table does
let OVERTIME_SEEN = '';

export function render() {
  adoptStake();
  keepAwake();
  document.body.dataset.view = M.mode ? 'table' : 'lobby';
  document.title = M.mode && S && document.hidden && myTurn() ? tr('轮到你行动') : 'Surpr!se Poker';
  renderBar();
  if (!M.mode) {
    for (const k of AT_TABLE) closeSheet(k);
    renderLobby();
  } else {
    if (S) renderGame();
    else {
      draw($('table'), `<div class="center"><div class="note" role="status">${tr('正在连接')}</div></div>`);
      draw($('meSeat'), '');
      draw($('hero'), '');
    }
  }
  if (sheetNow()) renderSheet();
}
function renderGame() {
  if (PENDING_ACTION && !pendingIsCurrent()) cancelAction();
  if (SIZER && !sizerIsOpen()) cancelAction();
  runBuyIn();
  runPre();
  turnAlert();
  drawAll(() => {
    renderTable();
    renderHero();
  });
  // a hand that is still going after midnight: said once to everyone at the table
  const key = S.overtime ? `${M.room}:${S.hand}` : '';
  if (key && key !== OVERTIME_SEEN) openSheet('overtime');
  OVERTIME_SEEN = key || OVERTIME_SEEN;
}

let DAY = easternDay(),
  PHASE = dayPhase(),
  POLL_AT = 0,
  BOARD_AT = 0;
export function tick() {
  const now = Date.now();
  // what someone said or showed is over
  if (
    S &&
    M.mode &&
    [...document.querySelectorAll('[data-bubble-until]')].some(el => +el.dataset.bubbleUntil < now)
  )
    render();
  for (const el of document.querySelectorAll('[data-until]')) el.textContent = secsLeft(el.dataset.until);
  if ($('dayCountdown')) $('dayCountdown').textContent = closingLabel();
  if ($('balReset')) $('balReset').textContent = resetInLabel();
  // a new day, 23:55 or 00:00: ask the server where the day stands; while it is still closing, ask again every 10 s,
  // and while it can't be reached, every 5 s
  const day = easternDay(),
    phase = dayPhase();
  if (day !== DAY || phase !== PHASE) {
    DAY = day;
    PHASE = phase;
    render();
    refreshBalance();
  } else if (now > POLL_AT && ((M.closing && phase !== 'closing') || (M.lost && !M.mode))) {
    POLL_AT = now + (M.lost ? 5000 : 10000);
    refreshBalance();
  }
  // the lobby's board: on arrival, then every 30 s while the lobby is open
  if (!M.mode && M.server && !M.lost && now > BOARD_AT && !document.hidden) {
    BOARD_AT = now + 30000;
    refreshBoard();
  }
}
setInterval(tick, 1000);
window.addEventListener('online', () => {
  if (M.lost) refreshBalance();
});
view.render = render;
