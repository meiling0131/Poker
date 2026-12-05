// Your station: cards, chip rail, bet zone, and action buttons.
import {
  AUTO_TIDY,
  BET_MENU,
  PRE,
  actionLabels,
  adjustMoney,
  autoTidy,
  betPresets,
  cancelAction,
  confirmDetail,
  confirmLabel,
  confirmationPlan,
  pendingIsCurrent,
  preOptions,
  raiseScale,
  ratio,
  stillMyTurn,
} from '../actions.js';
import { CCLS, DV, Z, csum, tidied, tidyTarget } from '../chips.js';
import { BETTING, BUY, ONLINE_MAX } from '../config.js';
import {
  FLASH,
  M,
  MYDOC,
  PUSH,
  PUSH_TURN,
  S,
  SESSION,
  SUBMITTED,
  VOTED,
  setPUSH,
  setPUSH_TURN,
  view,
} from '../state.js';
import { canAct, handLive, isKicked, isOwner, lockedIn, myName, mySeat, myTurn } from '../table.js';
import { EMOJIS, EMO_OPEN } from '../talk.js';
import { sub, tr } from '../i18n.js';
import { chipEl, miniStackC, pilesC } from './chips-view.js';
import {
  HOT,
  betHTML,
  cardHTML,
  draw,
  myHoleCards,
  resultCardHTML,
  marksHTML,
  ringHTML,
  seatName,
  settle,
} from './table-view.js';
import { dealCard } from './anim.js';
import { sfx } from '../fx.js';
import { tableCash } from './menu-view.js';
import { $, cdSpan, esc, fmt } from '../util.js';

export function hostRequestsHTML() {
  if (!isOwner() || !S || S.mode !== 'online') return '';
  const asks = S.seats.filter(p => p.askB > 0);
  if (!asks.length) return '';
  return `<div class="requests">${asks
    .map(
      p => `<div class="req"><span>${tr('{who} 申请买一手 +{n}', { who: `<b>${esc(seatName(p))}</b>`, n: fmt(BUY) })}${p.askB > 1 ? ` ×${p.askB}` : ''}</span>
    <button class="mini" data-deny="${esc(p.uid)}">${tr('拒绝')}</button><button class="mini ok" data-approve="${esc(p.uid)}">${tr('同意')}</button></div>`,
    )
    .join('')}</div>`;
}
export function towerHTML(d, count, enabled, pushed) {
  const c = CCLS[d],
    shown = Math.min(count, 12);
  return `<button class="tower ${c}" data-push="${d}"${enabled && count > 0 ? '' : ' disabled'} aria-label="${tr('{d} 面值，剩 {n} 枚', { d, n: count })}">
    <span class="tw">${'<i class="disc"></i>'.repeat(shown)}${count ? '<span class="face"><i class="chip-d ' + c + '"></i></span>' : '<span class="emptyspot"></span>'}</span>
    <span class="cnt">×${count}</span></button>`;
}
const BANK_ICON = `<svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" class="bi bi-cash-coin" viewBox="0 0 16 16" aria-hidden="true"><path fill-rule="evenodd" d="M11 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8m5-4a5 5 0 1 1-10 0 5 5 0 0 1 10 0"/><path d="M9.438 11.944c.047.596.518 1.06 1.363 1.116v.44h.375v-.443c.875-.061 1.386-.529 1.386-1.207 0-.618-.39-.936-1.09-1.1l-.296-.07v-1.2c.376.043.614.248.671.532h.658c-.047-.575-.54-1.024-1.329-1.073V8.5h-.375v.45c-.747.073-1.255.522-1.255 1.158 0 .562.378.92 1.007 1.066l.248.061v1.272c-.384-.058-.639-.27-.696-.563h-.668zm1.36-1.354c-.369-.085-.569-.26-.569-.522 0-.294.216-.514.572-.578v1.1zm.432.746c.449.104.655.272.655.569 0 .339-.257.571-.709.614v-1.195z"/><path d="M1 0a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h4.083q.088-.517.258-1H3a2 2 0 0 0-2-2V3a2 2 0 0 0 2-2h10a2 2 0 0 0 2 2v3.528c.38.34.717.728 1 1.154V1a1 1 0 0 0-1-1z"/><path d="M9.998 5.083 10 5a2 2 0 1 0-3.132 1.65 6 6 0 0 1 3.13-1.567"/></svg>`;
let BUY_OPEN = false,
  MONEY_AT = 0,
  AUTO_BUY = null;
function spendable() {
  return Math.max(0, tableCash());
}
// Whole steps of the minimum buy-in either side of the stack, as the server requires: down while at least
// the minimum stays on the table, up as far as spendable cash goes. A stack under the minimum can only top up.
function moneyBounds(p) {
  const start = p.stack;
  const lo = start - Math.max(0, Math.floor((start - BUY) / BUY)) * BUY;
  const hi = start + Math.floor(spendable() / BUY) * BUY;
  return { min: lo, max: hi, start };
}
function dragHint(p, v) {
  return p.stack >= BUY && v === moneyBounds(p).start;
}
function moneyValue(p) {
  const b = moneyBounds(p);
  let v = b.start + Math.round((Math.round(MONEY_AT) - b.start) / BUY) * BUY;
  if (v < b.min) v = b.min;
  if (v > b.max) v = b.max;
  return v;
}
const goLabel = delta => (delta < 0 ? tr('取出 {n}', { n: fmt(-delta) }) : tr('买入 {n}', { n: fmt(delta) }));
function laterLine(delta) {
  if (!delta) return '';
  return `<span class="rack-later">${delta > 0 ? tr('买入 {n} 筹码将于本局结束后执行。', { n: fmt(delta) }) : tr('取出 {n} 筹码将于本局结束后执行。', { n: fmt(-delta) })}</span>`;
}
// A finished buy-in or cash-out says so for 5 seconds, counting down.
const DONE_MS = 5000;
let DONE = null,
  DONE_TICK = null;
const doneLeft = () => Math.max(0, Math.ceil((DONE.until - Date.now()) / 1000));
const doneText = () => {
  const o = { n: fmt(Math.abs(DONE.delta)), s: doneLeft() };
  return DONE.delta > 0 ? tr('买入 {n} 筹码已执行。({s}s)', o) : tr('取出 {n} 筹码已执行。({s}s)', o);
};
function doneLine() {
  return DONE ? `<span class="rack-later rack-done">${doneText()}</span>` : '';
}
export function moneyDone(delta) {
  sfx('notify-bank-complete'); // your own buy-in or cash-out has gone through (never a bot's rebuy)
  DONE = { delta, until: Date.now() + DONE_MS };
  clearInterval(DONE_TICK);
  DONE_TICK = setInterval(() => {
    if (!DONE || Date.now() >= DONE.until) {
      DONE = null;
      clearInterval(DONE_TICK);
      renderHero();
      return;
    }
    for (const el of document.querySelectorAll('.rack-done')) el.textContent = doneText();
  }, 1000);
  renderHero();
}
view.moneyDone = (p, delta) => {
  if (p.uid === M.me) moneyDone(delta);
};
function moneyNote(p) {
  const wait = p.moneyWait || p.moneyReq;
  return wait ? laterLine(wait) : doneLine();
}
function moneyTicks(min, max, mark) {
  const out = [];
  for (let v = min; v <= max; v += BUY || 1) out.push(v);
  if (!out.length || out[out.length - 1] !== max) out.push(max);
  if (mark > min && mark < max && !out.includes(mark)) out.push(mark);
  return out.sort((a, b) => a - b);
}
export function toggleBuy() {
  const m = mySeat();
  if (m < 0 || !S) return;
  BUY_OPEN = !BUY_OPEN;
  // under the minimum, open on one buy-in
  if (BUY_OPEN) {
    const p = S.seats[m],
      b = moneyBounds(p);
    MONEY_AT = p.stack < BUY ? Math.min(b.max, p.stack + BUY) : b.start;
    cancelAction();
  }
  renderHero();
}
export function confirmMoney() {
  const m = mySeat();
  if (m < 0 || !S) return;
  const p = S.seats[m],
    delta = moneyValue(p) - p.stack;
  if (!delta || delta % BUY) return;
  if (delta < 0 && p.stack + delta < BUY) return;
  if (delta > 0 && delta > spendable()) return;
  BUY_OPEN = false;
  MONEY_AT = 0;
  adjustMoney(delta);
}
export function railHTML(p, enabled) {
  const avail = Z();
  for (const d of DV) avail[d] = Math.max(0, (p.chips[d] || 0) - (enabled ? PUSH[d] : 0));
  const t = tidied(p.chips),
    tidy = DV.every(d => t[d] === p.chips[d]);
  return (
    `<div class="rail${enabled ? ' live' : ''}"><div class="towers">${[1, 5, 10, 25].map(d => towerHTML(d, avail[d], enabled)).join('')}</div>` +
    `<button type="button" class="tidy" data-tidy="1"${tidy ? ' disabled' : ''} aria-label="${tr('整理筹码')}" title="${tr('先凑 白10 红6 蓝6，其余换成绿25')}">${tr('整理')}</button>` +
    `<button type="button" class="bank${BUY_OPEN ? ' on' : ''}" data-bank="1" aria-label="${tr('买入或取出')}" title="${tr('买入或取出')}">${BANK_ICON}</button></div>`
  );
}
function movePiles(delta) {
  const n = Math.round(Math.abs(delta) / 25);
  if (!n) return '';
  const sign = delta > 0 ? '+' : '-',
    tone = delta > 0 ? 'plus' : 'minus';
  return `<div class="bz-chips"><div class="pile"><div class="col">${chipEl(CCLS[25], 18).repeat(Math.min(n, 8))}</div><span class="n ${tone}">${sign}${n}</span></div></div>`;
}
function moneyRack(delta, clock, home) {
  const hint = home ? `<span class="rack-empty">${tr('拖动滑块以调整买入或取出金额。')}</span>` : '';
  // the hand just ended (you went bust, say): on a phone its result shows here too
  const res = S.street === 'done' ? resultCardHTML() : '';
  return `<div class="betzone${delta || home ? ' has-move' : ''}${res ? ' has-result' : ''}" id="moneyRack">${res}${delta ? movePiles(delta) : ''}${hint}${lockedIn(S.seats[mySeat()]) ? laterLine(delta) : ''}${clock || ''}</div>`;
}
// The bar between the stack you have and the one you'll have: where it starts and how long it is, as shares of
// the slider (0–1), green for a buy-in and red for a cash-out.
function moneyFill(p, v) {
  const b = moneyBounds(p),
    from = ratio(b.start, b.min, b.max),
    to = ratio(v, b.min, b.max);
  const tone = v >= b.start ? 'plus' : 'minus';
  return { tone, style: `--l:${Math.min(from, to)};--w:${+Math.abs(to - from).toFixed(4)}` };
}
function moneyHTML(p) {
  const b = moneyBounds(p),
    v = moneyValue(p),
    delta = v - p.stack,
    buy = delta >= 0,
    fill = moneyFill(p, v);
  const ticks = moneyTicks(b.min, b.max, p.stack)
    .map(n => `<i style="--at:${ratio(n, b.min, b.max)}"></i>`)
    .join('');
  const avail = tr('可用余额 {n}', { n: fmt(spendable()) });
  return `<div class="raisebox moneybox ${delta > 0 ? 'buy' : delta < 0 ? 'cash' : ''}">
    <div class="money-read">
      <b class="raise-num" id="moneyNum">${fmt(v)}</b>
      <span class="money-avail" id="moneyAvail">${avail}</span>
    </div>
    <div class="raise-scale" id="moneyScale">
      <div class="raise-line"><b class="fill ${fill.tone}" style="${fill.style}"></b></div>
      <div class="raise-ticks">${ticks}</div>
      <input id="moneyRange" type="range" min="${b.min}" max="${b.max}" step="${BUY}" value="${v}"${b.max <= b.min ? ' disabled' : ''} aria-label="${tr('买入或取出')}">
    </div>
    <div class="confirmbar">
      <button class="btn tidybtn${AUTO_TIDY ? ' on' : ''}" data-autotidy="1" aria-pressed="${AUTO_TIDY}">${tr('自动整理筹码')}</button>
      <button class="btn ${buy ? 'go-buy' : 'go-cash'}" id="moneyGo" data-money-go="1"${delta && delta <= spendable() ? '' : ' disabled'}>${goLabel(delta)}</button>
    </div>
  </div>`;
}
function paintMoneyFill(p, v) {
  const el = document.querySelector('#moneyScale .fill');
  if (!el) return;
  const fill = moneyFill(p, v);
  el.setAttribute('style', fill.style);
  el.classList.toggle('plus', fill.tone === 'plus');
  el.classList.toggle('minus', fill.tone === 'minus');
}
function paintMoney() {
  const m = mySeat();
  if (m < 0 || !S) return;
  const p = S.seats[m],
    range = $('moneyRange');
  MONEY_AT = range ? Number(range.value) : MONEY_AT;
  const v = moneyValue(p);
  MONEY_AT = v;
  if (range && String(range.value) !== String(v)) range.value = String(v);
  const delta = v - p.stack,
    num = $('moneyNum'),
    avail = $('moneyAvail'),
    go = $('moneyGo'),
    box = document.querySelector('.moneybox');
  if (num) num.textContent = fmt(v);
  if (avail) avail.textContent = tr('可用余额 {n}', { n: fmt(spendable()) });
  if (go) {
    go.disabled = !delta || delta > spendable();
    go.classList.toggle('go-buy', delta >= 0);
    go.classList.toggle('go-cash', delta < 0);
    go.textContent = goLabel(delta);
  }
  if (box) {
    box.classList.toggle('buy', delta > 0);
    box.classList.toggle('cash', delta < 0);
  }
  paintMoneyFill(p, v);
  const rack = $('moneyRack');
  if (rack) {
    const clock = rack.querySelector('.rack-clock');
    rack.outerHTML = moneyRack(delta, clock ? clock.outerHTML : '', dragHint(p, v));
  }
}
document.addEventListener('input', e => {
  if (e.target.id === 'moneyRange') paintMoney();
});
document.addEventListener(
  'wheel',
  e => {
    if (!e.target || e.target.id !== 'moneyRange') return;
    e.preventDefault();
    const m = mySeat();
    if (m < 0 || !S) return;
    const p = S.seats[m],
      b = moneyBounds(p);
    MONEY_AT = Math.max(b.min, Math.min(b.max, moneyValue(p) + (e.deltaY > 0 ? -BUY : BUY)));
    const range = $('moneyRange');
    if (range) range.value = String(MONEY_AT);
    paintMoney();
  },
  { passive: false },
);
function preactsHTML() {
  return `<div class="preacts" role="group" aria-label="${tr('提前操作')}">${preOptions()
    .map(o => {
      const on = PRE && PRE.hand === S.hand && PRE.kind === o.k;
      return `<button data-pre="${o.k}" aria-pressed="${on}" class="${o.tone}${on ? ' on' : ''}">${o.en}${sub(o.zh)}</button>`;
    })
    .join('')}</div>`;
}
const emojiPickerHTML = () =>
  `<div class="emopick" role="group" aria-label="${tr('表情')}">${EMOJIS.map(e => `<button data-emo="${e}">${e}</button>`).join('')}</div>`;

// Everything under the table, and your seat on it (#meSeat: your cards and plate). The panel holds the bet zone
// (on your turn, the chips you have pushed), your chip rail and the controls: the action buttons on your turn,
// otherwise what is going on; the bank (buy in or cash out) takes the bet zone and the controls while it is open.
export function renderHero() {
  const el = $('hero'),
    m = mySeat();
  if (m < 0) {
    el.classList.remove('win');
    draw($('meSeat'), '');
    draw(el, `<div class="controls">${hostRequestsHTML()}${standingHTML()}</div>`);
    return;
  }
  const p = S.seats[m];
  if (PUSH_TURN !== S.turn) {
    setPUSH(Z());
    setPUSH_TURN(S.turn);
  }
  for (const d of DV) if (PUSH[d] > p.chips[d]) PUSH[d] = p.chips[d];
  el.classList.toggle('win', !!p.win);
  const mine = myTurn(),
    labels = mine ? actionLabels(p) : null;
  const needBuy = p.stack === 0 && !p.qBuy && (S.street === 'idle' || S.street === 'done');
  bankFollows(p, needBuy);
  draw($('meSeat'), mySeatHTML(p, m, mine));
  draw(
    el,
    betZoneHTML(p, mine, labels, needBuy) +
      railHTML(p, mine && !BUY_OPEN) +
      `<div class="controls">${hostRequestsHTML()}${controlsHTML(p, m, mine, labels, needBuy)}</div>`,
  );
  settle();
  setTimeout(autoTidy, 0);
}
view.renderHero = renderHero;

// The bank opens by itself (on one buy-in) when you are out of chips at a bots table; only bots tables have it.
function bankFollows(p, needBuy) {
  if (S.mode !== 'bots') BUY_OPEN = false;
  else if (!needBuy) AUTO_BUY = null;
  else if (AUTO_BUY !== SESSION) {
    AUTO_BUY = SESSION;
    BUY_OPEN = true;
    MONEY_AT = Math.min(moneyBounds(p).max, p.stack + BUY);
  }
}

// Not seated (a friends room): waiting for a seat, or buy a stack and sit down.
function standingHTML() {
  let ctl = '';
  if (isKicked(M.me)) ctl = `<div class="wait">${tr('你已被房主请出这个房间。')}</div>`;
  else if (MYDOC && MYDOC.join)
    ctl = `<div class="wait">${tr('正在等待座位...')}</div>
      <div class="main"><button class="btn fold small" data-a="leave">${tr('取消（退回这一手）')}</button></div>`;
  else if (M.ready) {
    const notes = [
      tr('{n} 人在座', { n: S.seats.length }),
      S.seats.length >= ONLINE_MAX ? tr('已满 10 人，可以先排队') : '',
      handLive() ? tr('牌局进行中，买入后这一手结束入座') : '',
    ];
    ctl = `<div class="wait">${notes.filter(Boolean).join(' · ')}</div>
      <div class="main"><button class="btn next" data-a="join">${miniStackC(tidyTarget(BUY))} ${tr('买一手并入座 +{n}', { n: fmt(BUY) })}</button></div>`;
  }
  return FLASH ? `${ctl}<div class="flash">${esc(FLASH)}</div>` : ctl;
}

// Your seat on the table: your two cards (empty places until they are dealt), then your plate with the dealer
// and blind marks, your name, your stack (less what you have pushed this turn) and the emoji button.
function mySeatHTML(p, m, mine) {
  const hole = myHoleCards();
  const cards = hole
    ? hole
        .map((c, k) => cardHTML(c, 'big' + (p.win && HOT.has(c) ? ' hot' : ''), dealCard(m, k, true)))
        .join('')
    : cardHTML(undefined, 'big') + cardHTML(undefined, 'big');
  const pushed = mine ? csum(PUSH) : 0,
    left = p.stack - pushed;
  const cls = `me${p.folded ? ' folded' : ''}${p.win ? ' win' : ''}${mine ? ' turn' : ''}`;
  return `<div class="${cls}" data-i="${m}">
      ${p.bet > 0 ? `<div class="herobet">${betHTML(p.bet, p.betChips, m)}</div>` : ''}
      <div class="hc">${cards}</div>
      <div class="plate">${mine ? ringHTML() : ''}
        ${p.inHand && S.street !== 'idle' ? marksHTML(m) : ''}<span class="who">${esc(myName())}</span>
        <b class="stk"><span class="num" data-n="${left}">${fmt(left)}</span></b>${pushed ? `<span class="pushed">→ ${fmt(pushed)}</span>` : ''}
        <button class="emo-btn${EMO_OPEN ? ' on' : ''}" data-emo-open="1" aria-label="${tr('发表情')}" aria-expanded="${EMO_OPEN}">😀</button>
      </div>
    </div>`;
}

// The bet zone: the bank's chips moving in or out while it is open; on your turn the chips you have pushed
// (tap one to take it back); otherwise a note (and, on a phone, the hand's result once it is over).
function betZoneHTML(p, mine, labels, needBuy) {
  const clock = S.deadline ? `<span class="rack-clock">${cdSpan(S.deadline, 'need cd')}</span>` : '';
  if (BUY_OPEN) return moneyRack(moneyValue(p) - p.stack, clock, dragHint(p, moneyValue(p)));
  const later = moneyNote(p),
    noted = later ? ' has-note' : '';
  if (mine) {
    const chips = labels.pushed
      ? `<div class="bz-chips">${pushedHTML()}</div>`
      : `<span class="rack-empty">${tr('点击筹码以下注，再次点击以撤回。')}</span>`;
    return `<div class="betzone${labels.pushed ? ' has' : ''}${noted}">${chips}${later}${clock}</div>`;
  }
  // the hand's result: on a phone it is shown here, where it covers nothing (the felt has it on a bigger screen)
  const res = S.street === 'done' ? resultCardHTML() : '';
  const note = needBuy ? tr('买入筹码以开始。') : tr('未开始下注。');
  return `<div class="betzone${noted}${res ? ' has-result' : ''}"><span class="rack-empty">${note}</span>${res}${later}</div>`;
}
const pushedHTML = () =>
  [1, 5, 10, 25]
    .filter(d => PUSH[d] > 0)
    .map(d => {
      const pile = pilesC({ 1: 0, 5: 0, 10: 0, 25: 0, [d]: PUSH[d] }, { size: 18, max: 8 });
      return `<button class="pull" data-pull="${d}" aria-label="${tr('撤回一枚 {d}', { d })}">${pile}</button>`;
    })
    .join('');

function controlsHTML(p, m, mine, labels, needBuy) {
  let ctl = BUY_OPEN ? moneyHTML(p) : mine ? myTurnHTML(p, labels) : waitingHTML(p, m, needBuy);
  if (FLASH) ctl += `<div class="flash">${esc(FLASH)}</div>`;
  return EMO_OPEN ? emojiPickerHTML() + ctl : ctl;
}

// Your turn: the four actions; after Raise, the raise sizer; after an action that needs it, its confirmation.
// While a friends room's server has your action and hasn't answered, the buttons wait.
function myTurnHTML(p, labels) {
  const dis = !M.host && SUBMITTED === S.turn ? ' disabled' : '';
  if (pendingIsCurrent()) return confirmHTML(p);
  if (stillMyTurn(BET_MENU) && labels.canR) return raiseHTML(p, dis);
  return actionsHTML(labels, dis);
}
function actionsHTML(L, dis) {
  const bet = L.change
    ? `<small>${tr('下注 {n} · 找零 {c}', { n: fmt(L.betAmt), c: fmt(L.change) })}</small>`
    : sub('下注');
  return `<div class="main actions">
      <button class="btn call" data-a="call"${dis}>${L.callLbl}</button>
      <button class="btn raise" data-a="raise"${dis || !L.canR ? ' disabled' : ''}>Raise${sub('加注')}</button>
      <button class="btn fold" data-a="fold"${dis}>Fold${sub('弃牌')}</button>
      <button class="btn bet${L.betAllIn ? ' allin' : ''}" data-a="bet"${dis || !L.betOk ? ' disabled' : ''}>Bet${bet}</button>
    </div>`;
}
function confirmHTML(p) {
  const plan = confirmationPlan(),
    red = plan.type === 'fold' || plan.allIn;
  return `<div class="confirmbar">
      <button class="btn cancel" data-a="cancel">${tr('取消')}</button>
      <button class="btn go ${red ? 'red' : 'green'}" id="confirmGo" data-a="confirm"${plan.error ? ' disabled' : ''}>${plan.error ? tr('确认') : confirmLabel(p, plan)}</button>
    </div>
    <div class="confirmInfo${plan.error ? ' err' : ''}" id="confirmInfo">${esc(plan.error || confirmDetail(plan))}</div>`;
}
// The raise sizer: the amount (type one in, or drag), Min. and All in either side of the slider, the pot presets
// under it, then Cancel and Raise.
function raiseHTML(p, dis) {
  const sc = raiseScale(p);
  const ticks = sc.marks.map(k => `<i style="--at:${k.at}"></i>`).join('');
  const presets = betPresets(p)
    .map(x => {
      const to = x.to ? (x.to >= sc.max ? 'All in' : fmt(x.to)) : '—';
      return `<button type="button" data-raise-to="${x.to || ''}"${x.to ? '' : ' disabled'}>${x.k}<small>${to}</small></button>`;
    })
    .join('');
  return `<div class="raisebox">
      <input class="raise-num" id="raiseNum" type="number" inputmode="numeric" min="${sc.min}" max="${sc.max}" step="1" value="${sc.value}" aria-label="${tr('加注到（Custom 自定义金额）')}"${dis}>
      <div class="raise-row">
        <button type="button" class="raise-end" data-raise-to="${sc.min}">Min.</button>
        <div class="raise-scale" id="raiseScale" style="--val:${sc.at}">
          <div class="raise-line"><b class="fill"></b></div>
          <div class="raise-ticks">${ticks}</div>
          <input id="raiseRange" type="range" min="0" max="${sc.max}" step="1" value="${sc.value}"${sc.max <= sc.min ? ' disabled' : ''} aria-label="${tr('加注金额')}">
        </div>
        <button type="button" class="raise-end" data-raise-to="${sc.max}">All in</button>
      </div>
      <div class="presets betmenu raise-presets">${presets}<button type="button" data-raise-custom="1">Custom${sub('自定义')}</button></div>
      <div class="confirmbar">
        <button class="btn cancel" data-a="cancel">${tr('取消')}</button>
        <button class="btn ${sc.allIn ? 'allin' : 'raise'}" id="raiseGo" data-a="raise-go"${dis}>${sc.allIn ? 'All in' : `Raise<small>${fmt(sc.value)}</small>`}</button>
      </div>
    </div>`;
}

// Not your turn: the hand over (继续游戏 at a bots table), a note on why you wait, the run-it-twice vote, or the
// actions you can choose ahead of your turn; a friends room adds 离座.
function waitingHTML(p, m, needBuy) {
  const R = S.runout;
  let ctl = '';
  if (needBuy) ctl = preactsHTML();
  else if (S.street === 'done') {
    // busted, the next hand waits for a buy-in, so only that is offered; a closing table (23:55 Eastern) deals no more
    const broke = p.stack === 0 && !p.qBuy,
      next = S.nextAt ? ` ${cdSpan(S.nextAt)}` : '';
    if (S.mode === 'bots')
      ctl = `<div class="main endbar"><button class="btn quit" data-exit-open="1">${tr('退出牌桌')}</button>${broke || S.closing ? '' : `<button class="btn next" data-a="next">${tr('继续游戏')}${next}</button>`}</div>`;
  } else if (S.street !== 'idle') {
    if (!p.inHand) ctl = `<div class="wait">${tr('请等待下一轮。')}</div>`;
    else if (p.folded) ctl = `<div class="wait">${tr('您已弃牌。')}</div>`;
    else if (p.allIn) ctl = `<div class="wait">${tr('您已 All in。')}</div>`;
    if (R && R.stage === 'vote' && R.voters.includes(m)) {
      const voted = R.votes[m] || (VOTED && VOTED.hand === S.hand && VOTED.turn === R.turn ? VOTED.n : 0);
      if (!voted)
        ctl += `<div class="main"><button class="btn call" data-vote="1">${tr('跑一次')}</button><button class="btn raise" data-vote="2">${tr('跑两次')}</button></div>`;
    } else if (p.inHand && !p.folded && canAct(p) && BETTING.includes(S.street) && !(R && R.stage))
      ctl += preactsHTML();
  }
  if (S.mode === 'online')
    ctl += `<div class="main"><button class="btn fold small" data-a="leave"${p.leaving ? ' disabled' : ''}>${tr('离座')}</button></div>`;
  return ctl;
}
