// The lobby: the table you could sit down at, with everyone on it looking your way; what you have, the blinds, one button
// that sits you down, the other ways to play, and the day's best.
import { fetchBoard } from '../player.js';
import { tr, N_ } from '../i18n.js';
import { tableLeft } from '../modes.js';
import { PRESET, PRESETS, RULES, buyOf } from '../settings.js';
import { FLASH, M } from '../state.js';
import { displayName } from '../player.js';
import { $, dayPhase, esc, fmt, msUntilEasternMidnight, resetInLabel } from '../util.js';
import { BOT, START_CASH } from '../config.js';
import { emptyMug, mugHTML } from './faces.js';
import { draw } from './morph.js';
import { icon, plain } from './parts.js';
import { sheetNow } from './sheet.js';

export const myName = () => displayName((M.player && M.player.name) || '');
export const balance = () => (M.player && Number.isInteger(M.player.balance) ? M.player.balance : START_CASH);
// enough for this buy-in? Chips left at another table come home first, so they count.
export const canBuy = n => balance() + (tableLeft()?.chips || 0) >= n;
// Too little for a seat at the chosen blinds: what would help. '' when there is enough. The button that cannot be pressed
// says it: a line of its own would push everything about with every change of the blinds and the rules.
export function tooPoor() {
  const p = PRESETS[PRESET],
    n = fmt(buyOf(p, RULES));
  if (canBuy(buyOf(p, RULES))) return '';
  if (RULES.squid && canBuy(buyOf(p))) return tr('余额不足 {n}，可以关掉鱿鱼游戏', { n });
  return PRESET ? tr('余额不足 {n}，请选更低的盲注', { n }) : tr('余额不足 {n}', { n });
}
export const cant = text => `<span class="cant">${text}</span>`;
// 23:55 Eastern until the new day opens (DATABASE.md, "The day"): no new games and no names
const isClosing = () => dayPhase() === 'closing' || M.closing;
// MM:SS to midnight; 00:00 once it has passed and the server is still finishing the close
export function closingLabel() {
  const s = dayPhase() === 'closing' ? Math.ceil(msUntilEasternMidnight() / 1000) : 0,
    pad = n => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

// The six who are always there, over the edge of the table, and between them the place that is free: yours, once you
// have chosen a face.
const THERE = [BOT.DWAN, BOT.KMETSCH, BOT.TURING, null, BOT.SC, BOT.ST, BOT.JOE];
const yoursHTML = () => {
  const attrs = ` data-faces="1" aria-label="${tr('更换头像')}"`;
  return M.face ? mugHTML('local', { attrs }) : emptyMug(attrs);
};
const crowdHTML = () =>
  `<div class="crowd">${THERE.map((id, i) => `<div style="--k:${i - 3}">${id ? mugHTML(id) : yoursHTML()}</div>`).join('')}</div>`;
// In large type: the name of the game, or the one thing to know first (the name then stands small in the corner).
const news = () =>
  isClosing() ? tr('今日已结束') : M.lost ? tr('暂时离线') : tableLeft()?.chips > 0 ? tr('座位已保留') : '';
function purseHTML(named) {
  const who = !M.booted ? '&nbsp;' : named ? esc(myName()) : tr('未设置昵称'),
    known = M.player || !M.uid || (M.booted && !M.lost);
  let when;
  if (isClosing())
    when = tr('{t} 后开放', { t: `<span class="num" id="dayCountdown">${closingLabel()}</span>` });
  else if (M.lost) when = tr('仍可玩单挑和练习');
  else if (named)
    when = tr('{t} 后重置为 {n}', {
      t: `<span class="num" id="balReset">${resetInLabel()}</span>`,
      n: fmt(START_CASH),
    });
  else when = tr('每天 {n} 筹码', { n: fmt(START_CASH) });
  return `<div class="purse-row"><div>
      ${M.lost ? `<button type="button" class="who" data-retry="1">${tr('重试')}</button>` : `<button type="button" class="who" data-greet="1"${M.booted && !isClosing() ? '' : ' disabled'}>${who}${M.booted ? icon('next') : ''}</button>`}
      <div class="when">${when}</div>
    </div><div class="amt num">${known ? fmt(balance()) : '—'}</div></div>`;
}
function stakesHTML() {
  return `<div class="lay" role="radiogroup" aria-label="${tr('盲注')}">${PRESETS.map((p, i) => {
    const on = i === PRESET,
      buy = fmt(buyOf(p, RULES));
    return `<button type="button" role="radio" aria-checked="${on}" data-stake="${i}" aria-label="${tr('盲注 {sb}/{bb}，带入 {buy}', { sb: p.sb, bb: p.bb, buy })}"><b class="num">${p.sb}/${p.bb}</b><small>${tr('带入 {n}', { n: buy })}</small></button>`;
  }).join('')}</div>`;
}
// What else is played (settings.js RULES), at the tables you sit down at and in the rooms you open.
export const GAMES = [
  ['squid', N_('鱿鱼游戏'), N_('没抢到的付钱')],
  ['straddle', N_('抓位'), N_('大盲下家可下两倍')],
];
const gamesHTML = () =>
  `<div class="lay games">${GAMES.map(([k, name, about]) => `<button type="button" role="switch" aria-checked="${RULES[k]}" data-rule="${k}"><b>${tr(name)}</b><small>${tr(about)}</small></button>`).join('')}</div>`;
// where the chips of the table left open go when you sit down at another
export const leftNote = left =>
  left.room
    ? tr('房间 {code} 桌上的 {n} 会先退回余额', { code: esc(left.room), n: fmt(left.chips) })
    : tr('{sb}/{bb} 桌上的 {n} 会先退回余额', { sb: left.sb, bb: left.bb, n: fmt(left.chips) });
// The one bright button: back to the table you left open, or a seat at the chosen blinds.
function sitHTML(named) {
  const p = PRESETS[PRESET],
    left = tableLeft(),
    here = left && !left.room && left.sb === p.sb,
    main = (attrs, text, off) =>
      `<button type="button" class="btn ink" ${attrs}${off ? ' disabled' : ''}>${text}</button>`,
    quiet = (attrs, text, off) =>
      `<button type="button" class="btn plain" ${attrs}${off ? ' disabled' : ''}>${text}</button>`,
    away = !M.booted || M.lost || isClosing() || M.taking,
    poor = named && tooPoor();
  const sit = named ? tr('入座') : tr('设置昵称');
  const homeFirst = left && !here && left.chips > 0 ? leftNote(left) : '';
  if (left && left.room)
    return `${main('data-return="1"', tr('返回房间 {code}', { code: `<span class="num">${esc(left.room)}</span>` }), away)}${quiet('data-sit="1"', tr('入座 {sb}/{bb}', { sb: p.sb, bb: p.bb }), away || poor)}${homeFirst && !poor ? `<p class="hint">${homeFirst}</p>` : ''}`;
  if (here)
    return `${main('data-return="1"', `${tr('返回牌桌')}<small>${tr('桌上筹码 {n}', { n: fmt(left.chips) })}</small>`, away)}${quiet('data-takeback="1"', M.taking ? tr('正在取回') : tr('取回筹码'), away)}`;
  if (poor) return main('data-sit="1"', cant(poor), true);
  return `${main('data-sit="1"', sit, away)}${homeFirst ? `<p class="hint">${homeFirst}</p>` : ''}`;
}
const WAYS = () => {
  const off = !M.server || M.lost || !M.booted || isClosing(),
    hu = M.loading === 'hu',
    practice = M.loading === 'practice';
  return [
    ['hu', tr('单挑'), hu ? tr('正在加载 Turing') : tr('对战 Turing'), hu],
    ['friends', tr('好友'), tr('私人房间'), off],
    ['practice', tr('练习'), practice ? tr('正在入座') : tr('不计输赢'), practice],
  ]
    .map(
      ([k, name, about, no]) =>
        `<button type="button" data-way="${k}"${no ? ' disabled' : ''}><b>${name}</b><span>${about}</span>${icon('next')}</button>`,
    )
    .join('');
};

// ---- the day's best ----
let BOARD = null;
const SLOTS = [
  ['today', N_('今日最佳')],
  ['yesterday', N_('昨日最佳')],
  ['week', N_('本周最佳')],
  ['month', N_('本月最佳')],
  ['all_time', N_('历史最佳')],
];
export async function refreshBoard() {
  const b = await fetchBoard().catch(() => null);
  if (!b || JSON.stringify(b) === JSON.stringify(BOARD)) return;
  BOARD = b;
  if (!M.mode) renderLobby();
}
function boardHTML() {
  const rows = SLOTS.filter(([k]) => BOARD && BOARD[k]);
  if (!rows.length) return '';
  return `<section class="best" aria-label="${tr('排行榜')}"><dl>${rows.map(([k, label]) => `<div><dt>${tr(label)}</dt><dd>${esc(plain(BOARD[k].name))}</dd><dd class="num">${fmt(BOARD[k].money)}</dd></div>`).join('')}</dl></section>`;
}

export function renderLobby() {
  const named = !!myName(),
    call = news();
  draw(
    $('menu'),
    `<div class="lobby">
      <div class="over">${crowdHTML()}</div>
      <header class="lobby-head"><b class="word">${call ? 'Surpr!se' : ''}</b><button type="button" class="icon-btn" data-settings="1" aria-label="${tr('设置')}">${icon('sliders')}</button></header>
      <div class="lobby-main">
        <h1 class="${call ? 'call' : 'name'}">${call || 'Surpr!se'}</h1>
        ${purseHTML(named)}
        <div class="choices">${stakesHTML()}${gamesHTML()}</div>
        <div class="sit">${sitHTML(named)}</div>
        <p class="why" role="alert">${sheetNow() ? '' : esc(FLASH)}</p>
      </div>
      <div class="lobby-side">
        <nav class="ways" aria-label="${tr('其他玩法')}">${WAYS()}</nav>
        ${boardHTML()}
      </div>
    </div>`,
  );
}
