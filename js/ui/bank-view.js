// The bank: bring more chips to the table or take some off it, in whole buy-ins. (补满 is in the row: hero-view.js.)
import { AUTO_TIDY, adjustMoney, hasBank, tableCash, tookAlong } from '../actions.js';
import { DV } from '../chips.js';
import { BUY } from '../config.js';
import { sfx } from '../fx.js';
import { tr } from '../i18n.js';
import { M, S, setFLASH, view } from '../state.js';
import { lockedIn, mySeat } from '../table.js';
import { fmt } from '../util.js';
import { closeSheet, defineSheets, openSheet, renderSheet, sheetNow } from './sheet.js';
import { onTrack, trackHTML } from './track.js';

let TO = 0; // the stack you are choosing
// Whole buy-ins either side of the stack, as the server requires: down while at least one stays on the table, up as far
// as the cash goes. A stack under one buy-in can only be topped up.
function bounds(p) {
  const down = Math.max(0, Math.floor((p.stack - BUY) / BUY)),
    up = Math.floor(Math.max(0, tableCash()) / BUY);
  return { min: p.stack - down * BUY, max: p.stack + up * BUY };
}
const snap = (p, v) => {
  const b = bounds(p),
    to = p.stack + Math.round((v - p.stack) / BUY) * BUY;
  return Math.max(b.min, Math.min(b.max, to));
};
const waiting = p => p.moneyWait || p.moneyReq || 0;

export function openBank() {
  const m = mySeat();
  if (m < 0 || !hasBank()) return;
  const p = S.seats[m];
  TO = snap(p, p.stack < BUY ? p.stack + BUY : p.stack);
  openSheet('bank');
}
export function confirmBank() {
  const m = mySeat();
  if (m < 0 || sheetNow() !== 'bank') return; // it is closing already: a second tap
  const delta = TO - S.seats[m].stack;
  if (!delta) return;
  closeSheet('bank');
  adjustMoney(delta);
  view.renderHero();
}
onTrack('bank', at => {
  const m = mySeat();
  if (m < 0) return;
  const p = S.seats[m],
    b = bounds(p),
    to = snap(p, b.min + at * (b.max - b.min));
  if (to === TO) return;
  TO = to;
  renderSheet();
});
defineSheets({
  bank() {
    const m = mySeat();
    if (m < 0) return { title: tr('筹码') };
    const p = S.seats[m],
      b = bounds(p),
      cash = tableCash();
    TO = snap(p, TO);
    const delta = TO - p.stack,
      n = fmt(Math.abs(delta)),
      span = b.max - b.min || 1,
      stops = [{ at: 0, label: fmt(b.min) }];
    if (p.stack > b.min && p.stack < b.max) stops.push({ at: (p.stack - b.min) / span, label: tr('当前') });
    if (b.max > b.min) stops.push({ at: 1, label: fmt(b.max) });
    const later = lockedIn(p),
      wait = waiting(p);
    let note = later ? tr('下一手生效') : '';
    if (wait)
      note =
        wait > 0
          ? tr('买入 {n}，下一手生效', { n: fmt(wait) })
          : tr('取出 {n}，下一手生效', { n: fmt(-wait) });
    else if (cash < BUY && p.stack < 2 * BUY) note = tr('余额不足，最低买入 {n}', { n: fmt(BUY) });
    return {
      title: tr('筹码'),
      body: `<dl class="pair"><div><dt>${tr('桌上')}</dt><dd class="num">${fmt(TO)}</dd></div><div><dt>${M.host ? tr('练习筹码') : tr('余额')}</dt><dd class="num">${fmt(M.host ? cash : cash - delta)}</dd></div></dl>
        ${b.max > b.min ? trackHTML({ id: 'bank', at: (TO - b.min) / span, stops, label: tr('桌上筹码'), text: fmt(TO), chip: DV[2], steps: span / BUY }) : ''}
        <p class="hint">${note}</p>
        <div class="rows"><button type="button" class="row" data-tidy="1"><b>${tr('整理筹码')}</b><span>${tr('按面值重新搭配')}</span></button>
        <button type="button" class="row" role="switch" aria-checked="${AUTO_TIDY}" data-autotidy="1"><b>${tr('自动整理')}</b><span>${tr('筹码变动时')}</span><i class="switch"></i></button></div>`,
      foot: `<button type="button" class="btn main" data-money-go="1"${delta ? '' : ' disabled'}>${!delta ? tr('拖动买入或取出') : delta > 0 ? tr('买入 {n}', { n }) : tr('取出 {n}', { n })}</button>`,
    };
  },
});
// your own buy-in or cash-out has gone through (never a bot's)
view.moneyDone = (p, delta) => {
  if (p.uid !== M.me) return;
  sfx('bank');
  const n = fmt(Math.abs(delta));
  if (!tookAlong())
    setFLASH(delta % BUY ? tr('已补满') : delta > 0 ? tr('已买入 {n}', { n }) : tr('已取出 {n}', { n }));
  if (sheetNow() === 'bank') renderSheet();
};
