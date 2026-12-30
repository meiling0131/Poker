// 记录: the hands as the dealer called them, the money, everyone's numbers at this table and, in a friends room, who is
// here and how to invite more.
import { BUY, isBotId } from '../config.js';
import { tr, tx } from '../i18n.js';
import { serverRecords } from '../net.js';
import { roomLink } from '../online.js';
import { M, S, setFLASH, view } from '../state.js';
import { pct } from '../stats.js';
import { bookKey, isKicked, isOwner, nameOfKey, nameOfUid, names, netOf } from '../table.js';
import { esc, fmt, sgn } from '../util.js';
import { mugHTML } from './faces.js';
import { plain } from './parts.js';
import { defineSheets, onSheet, openSheet, renderSheet, sheetNow } from './sheet.js';
import { seatName } from './table-view.js';

const time = t => {
  const d = new Date(t),
    two = n => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
};
const nameOf = k => esc(plain(nameOfKey(k)));
// a line of the dealer's, with its cards coloured (as text: iOS would turn the suits into emoji)
const line = t =>
  names(tx(t))
    .replace(/\u{1F916}\uFE0F?\s*/gu, '')
    .replace(
      /(10|[2-9JQKA])([♠♥♦♣])/g,
      (_, r, s) => `<span class="tc${s === '♥' || s === '♦' ? ' red' : ''}">${r}${s}\uFE0E</span>`,
    );

// The latest hand on top, each told from its first card to its last. (S.log has the latest line first.)
function handsHTML() {
  const hands = [[]];
  for (const l of S.log.slice().reverse()) {
    if (/^第 \d+ 手/.test(l.t)) hands.push([]);
    hands.at(-1).push(l);
  }
  const told = hands.filter(h => h.length).reverse();
  if (!told.length) return `<p class="empty">${tr('暂无记录')}</p>`;
  return told
    .map(h => `<ol class="log">${h.map(l => `<li class="${l.cls}">${line(l.t)}</li>`).join('')}</ol>`)
    .join('');
}
function moneyHTML() {
  const seated = S.seats.map(bookKey),
    keys = [...new Set(seated.concat(Object.keys(S.book)))];
  keys.sort((a, b) => isBotId(a) - isBotId(b) || (seated.indexOf(a) < 0) - (seated.indexOf(b) < 0));
  const sum = { in: 0, out: 0, onTable: 0 };
  const rows = keys.map(k => {
    const n = netOf(k);
    for (const f in sum) sum[f] += n[f];
    return `<tr class="${k === M.me ? 'mine' : ''}"><th scope="row">${nameOf(k)}${n.seated ? '' : `<small>${tr('已离桌')}</small>`}</th><td>${fmt(n.in)}</td><td>${fmt(n.out)}</td><td>${fmt(n.onTable)}</td><td class="${n.net > 0 ? 'up' : n.net < 0 ? 'down' : ''}">${sgn(n.net)}</td></tr>`;
  });
  const kind = r =>
    r.kind === 'reset'
      ? tr('重置')
      : r.kind === 'buy'
        ? tr('买入')
        : r.kind === 'cash'
          ? tr('取出')
          : tr('离桌带走');
  return `<table class="book"><thead><tr><th></th><th>${tr('买入§in')}</th><th>${tr('取出§out')}</th><th>${tr('桌上§now')}</th><th>${tr('盈亏')}</th></tr></thead><tbody>${rows.join('')}</tbody>
    <tfoot><tr><th scope="row">${tr('合计')}</th><td>${fmt(sum.in)}</td><td>${fmt(sum.out)}</td><td>${fmt(sum.onTable)}</td><td>${sgn(sum.onTable + sum.out - sum.in)}</td></tr></tfoot></table>
    <h3>${tr('流水')}</h3>
    ${S.ledger.length ? `<ol class="moves">${S.ledger.map(r => `<li><time>${time(r.t)}</time><span>${nameOf(r.k)}</span><span>${kind(r)}</span><b class="num">${r.kind === 'reset' ? sgn(-r.amt) : fmt(r.amt)}</b></li>`).join('')}</ol>` : `<p class="empty">${tr('暂无记录')}</p>`}
    ${
      S.mode === 'bots' && !M.solo
        ? `<h3>${tr('机器人')}</h3><p class="hint">${tr('每个机器人重置为 {n}，你的筹码不变', { n: fmt(BUY) })}</p>${S.resetBots ? `<p class="hint">${tr('下一手重置')}</p>` : `<button type="button" class="btn quiet" data-sure="${tr('确认重置')}" data-bots-reset="1">${tr('重置机器人')}</button>`}`
        : ''
    }`;
}
function numbersHTML() {
  const st = S.stats || {},
    // 'local' at a regular table: counts kept from a practice table in the same browser
    keys = Object.keys(st).filter(k => st[k].h > 0 && (!M.solo || k !== 'local'));
  if (!keys.length) return `<p class="empty">${tr('打完第一手后显示')}</p>`;
  keys.sort((a, b) => (b === M.me) - (a === M.me) || st[b].h - st[a].h);
  return `<table class="book"><thead><tr><th></th><th>${tr('手数')}</th><th>${tr('入池')}</th><th>${tr('加注§pfr')}</th><th>${tr('赢')}</th><th>${tr('最大底池')}</th></tr></thead><tbody>${keys
    .map(k => {
      const x = st[k];
      return `<tr class="${k === M.me ? 'mine' : ''}"><th scope="row">${nameOf(k)}</th><td>${fmt(x.h)}</td><td>${pct(x.vp, x.h)}</td><td>${pct(x.pr, x.h)}</td><td>${fmt(x.w)}</td><td>${fmt(x.big)}</td></tr>`;
    })
    .join('')}</tbody></table>
    ${S.mode === 'bots' ? `<button type="button" class="btn quiet" data-sure="${tr('确认清空')}" data-stats-reset="1">${tr('清空我的统计')}</button>` : ''}`;
}
const kickHTML = u =>
  `<button type="button" class="link" data-sure="${tr('确认移出')}" data-kick="${esc(u)}">${tr('移出')}</button>`;
function roomHTML() {
  const person = (uid, name, note, more) =>
      `<li>${mugHTML(uid)}<b>${esc(name)}</b><span>${note}</span>${more}</li>`,
    boss = isOwner();
  // someone the host removed plays this hand out, but is listed once: with those who may not come back
  const here = S.seats
    .filter(p => !(boss && isKicked(p.uid)))
    .map(p => {
      const note = p.leaving
        ? tr('正在离座')
        : S.away && S.away[p.uid]
          ? tr('离线')
          : p.stack === 0
            ? tr('未买入')
            : '';
      return person(p.uid, seatName(p), note, boss && p.uid !== M.me ? kickHTML(p.uid) : '');
    });
  const queue = (S.pending || []).map(u => person(u, nameOfUid(u), tr('排队'), boss ? kickHTML(u) : ''));
  const gone = boss
    ? Object.keys(S.kicked || {}).map(u =>
        person(
          u,
          nameOfUid(u),
          tr('已移出'),
          `<button type="button" class="link" data-unkick="${esc(u)}">${tr('允许加入')}</button>`,
        ),
      )
    : [];
  return `<div class="invite"><p>${tr('打开链接即可加入，无需注册')}</p><code id="linktxt">${esc(roomLink())}</code><button type="button" class="btn main" data-invite="1">${tr('发送邀请')}</button></div>
    <h3>${tr('在座')}</h3><ul class="people">${here.concat(queue, gone).join('') || `<li class="empty">${tr('暂无玩家')}</li>`}</ul>
    <p class="hint">${tr('由服务器发牌，底牌只有自己能看到，房主也看不到')}</p>`;
}

const PAGES = {
  hands: [() => tr('牌局'), handsHTML],
  money: [() => tr('账本'), moneyHTML],
  numbers: [() => tr('统计'), numbersHTML],
  room: [() => tr('房间'), roomHTML],
};
let PAGE = 'hands';
export function openRecords(page = PAGE) {
  PAGE = page;
  openSheet('records');
}
export function turnTo(page) {
  PAGE = page;
  renderSheet();
}
// A regular table and a friends room send the log, the money and the numbers only while this is open: ask when it
// opens (again after a reconnect), and say so until they arrive.
let ASKED = 0;
const remote = () => M.solo || M.online;
function ask(on) {
  if (!remote()) return;
  ASKED = on ? Date.now() : 0;
  serverRecords(on);
}
onSheet(kind => {
  if (kind === 'records') ask(true);
  else if (ASKED) ask(false);
});
defineSheets({
  records() {
    if (!S) return { title: tr('记录'), side: true };
    const pages = Object.keys(PAGES).filter(k => k !== 'room' || S.mode === 'online');
    if (!pages.includes(PAGE)) PAGE = 'hands';
    const ready = Array.isArray(S.log);
    if (!ready && ASKED && Date.now() - ASKED > 2000) ask(true);
    return {
      title: tr('记录'),
      side: true,
      body: `<div class="seg tabs" role="tablist">${pages.map(k => `<button type="button" role="tab" aria-selected="${k === PAGE}" data-page="${k}">${PAGES[k][0]()}</button>`).join('')}</div>
        ${ready || PAGE === 'room' ? PAGES[PAGE][1]() : `<p class="empty">${tr('加载中')}</p>`}`,
    };
  },
});
// the room's link: the phone's own share sheet where there is one, else copied
export async function invite() {
  const url = roomLink();
  if (navigator.share && matchMedia('(pointer:coarse)').matches) {
    try {
      await navigator.share({
        title: 'Surpr!se Poker',
        text: tr('邀请你加入牌局，房间 {code}', { code: M.room }),
        url,
      });
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    setFLASH(tr('链接已复制'));
  } catch (e) {
    PAGE = 'room'; // no clipboard here: show the link to copy by hand
    openSheet('records');
    return;
  }
  if (sheetNow()) renderSheet();
  view.render();
}
