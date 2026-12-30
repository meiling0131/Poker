// A player's numbers: your own from the lobby, or anyone's at the table by tapping them. Regular tables and friends rooms
// read today's from the database; a practice table, which has none, shows its own counts.
import { eval5, handName } from '../cards.js';
import { BOT_BLURB } from '../config.js';
import { tr, N_ } from '../i18n.js';
import { fetchSeatStats, fetchStats } from '../player.js';
import { M, S } from '../state.js';
import { bookKey } from '../table.js';
import { esc, fmt, store } from '../util.js';
import { mugHTML } from './faces.js';
import { cardHTML } from './parts.js';
import { defineSheets, openSheet, renderSheet } from './sheet.js';
import { myName } from './lobby-view.js';
import { seatName } from './table-view.js';

const COUNTS = {
  hands: [N_('手数'), N_('发到底牌的手数。')],
  hands_won: [N_('赢的手数'), N_('至少赢下一个底池，包括平分。')],
};
// num / den; pct: the column the database keeps the ratio in
const RATIOS = {
  vpip: {
    name: N_('入池率'),
    short: 'VPIP',
    num: 'vpip',
    den: 'hands',
    of: N_('手'),
    pct: 'vpip_pct',
    about: N_('翻牌前主动投入筹码的比例，不算盲注。越高，打法越松。'),
  },
  pfr: {
    name: N_('翻前加注率'),
    short: 'PFR',
    num: 'pfr',
    den: 'hands',
    of: N_('手'),
    pct: 'pfr_pct',
    about: N_('翻牌前加注的比例。越接近入池率，打法越凶。'),
  },
  ats: {
    name: N_('偷盲率'),
    short: 'ATS',
    num: 'ats',
    den: 'ats_opp',
    of: N_('次机会'),
    pct: 'ats_pct',
    about: N_('前面的人都弃牌时，在关煞位、庄位或小盲位加注的比例。'),
  },
  '3bet': {
    name: N_('再加注率'),
    short: '3BET',
    num: '3bet',
    den: 'hands',
    of: N_('手'),
    pct: '3bet_pct',
    about: N_('翻牌前有人加注后，再加注的比例。'),
  },
  wtsd: {
    name: N_('摊牌率'),
    short: 'WTSD',
    num: 'wtsd',
    den: 'saw_flop',
    of: N_('次看翻牌'),
    about: N_('看到翻牌后打到摊牌的比例。'),
  },
  wsd: {
    name: N_('摊牌胜率'),
    short: 'WSD',
    num: 'wsd',
    den: 'wtsd',
    of: N_('次摊牌'),
    pct: 'wsd_pct',
    about: N_('摊牌时赢下底池的比例，包括平分。'),
  },
  wwsf: {
    name: N_('翻后胜率'),
    short: 'WWSF',
    num: 'wwsf',
    den: 'saw_flop',
    of: N_('次看翻牌'),
    pct: 'wwsf_pct',
    about: N_('看到翻牌后赢下底池的比例，包括对手弃牌。'),
  },
};
const share = (c, d) => {
  let v = null;
  if (d && c.pct && d[c.pct] !== undefined) v = d[c.pct];
  else if (d && d[c.den]) v = (d[c.num] || 0) / d[c.den];
  return v == null ? '—' : Math.round(v * 100) + '%';
};
// 'Ah,Kd,Ts,7c,2d' → card numbers; a pot won by everyone folding has nothing to show ('NA')
const cardsOf = text =>
  String(text || '')
    .split(',')
    .map(x => 'shdc'.indexOf(x[1]) * 13 + '23456789TJQKA'.indexOf(x[0]))
    .filter(c => c >= 0);
function bestHTML(d) {
  if (!(d.biggest_win_amount > 0)) return '';
  const cards = cardsOf(d.biggest_win_hand),
    shown = cards.length === 5;
  return `<div class="best-pot"><div><span>${tr('最大底池')}</span><b class="num">${fmt(d.biggest_win_amount)}</b><span>${shown ? tr(handName(eval5(...cards))) : tr('对手弃牌')}</span></div>${shown ? `<div class="mini-hand">${cards.map(c => cardHTML(c)).join('')}</div>` : ''}</div>`;
}
// OPEN: the numbers on the sheet. undefined while they load, 'error', or null before the first hand
let OPEN = { data: undefined, today: true };
let WHY = ''; // the number whose explanation is open
function numbersHTML(today) {
  const d = OPEN.data;
  if (d === undefined) return `<p class="empty">${tr('加载中')}</p>`;
  if (d === 'error') return `<p class="empty">${tr('加载失败，请稍后重试')}</p>`;
  if (!d || !d.hands) return `<p class="empty">${tr('打完第一手后显示')}</p>`;
  const row = (k, name, value, about, more) =>
    `<div class="stat"><button type="button" data-why="${k}" aria-expanded="${WHY === k}"><span>${name}</span><b class="num">${value}</b></button>${WHY === k ? `<p>${about}${more ? ` ${more}` : ''}</p>` : ''}</div>`;
  return `${bestHTML(d)}<div class="stats">${Object.entries(COUNTS)
    .map(([k, [name, about]]) => row(k, tr(name), fmt(d[k] || 0), tr(about)))
    .join('')}${Object.entries(RATIOS)
    .map(([k, c]) =>
      row(
        k,
        `${tr(c.name)}<small>${c.short}</small>`,
        share(c, d),
        tr(c.about),
        tr('{n} / {d} {u}', { n: fmt(d[c.num] || 0), d: fmt(d[c.den] || 0), u: tr(c.of) }),
      ),
    )
    .join('')}</div>${today ? '' : `<p class="hint">${tr('只统计本次练习，不计入排行榜')}</p>`}`;
}
async function load(get) {
  WHY = '';
  const mine = (OPEN = { data: undefined });
  renderSheet();
  mine.data = await get().catch(() => 'error');
  if (OPEN === mine) renderSheet();
}
export function toggleWhy(k) {
  WHY = WHY === k ? '' : k;
  renderSheet();
}
export function openStats() {
  openSheet('stats');
  load(() => fetchStats(M.uid, store.get('poker.token')));
}
const live = () => !!(M.server && (M.solo || M.mode === 'online'));
export function openPlayer(i) {
  const p = S && S.seats[i];
  if (!p) return;
  const key = bookKey(p);
  openSheet('player', { key, name: seatName(p) });
  if (live()) load(() => fetchSeatStats(key));
}
defineSheets({
  stats: () => ({
    title: tr('今日数据'),
    body: `<div class="person-head">${mugHTML(M.uid, { attrs: ` data-faces="1" aria-label="${tr('更换头像')}"` })}<div><b>${esc(myName())}</b><button type="button" class="link" data-name="1">${tr('修改昵称')}</button><button type="button" class="link" data-faces="1">${tr('更换头像')}</button></div></div>${numbersHTML(true)}`,
  }),
  player({ key, name }) {
    if (!live()) OPEN = { data: (S && S.stats && S.stats[key]) || null };
    const about = BOT_BLURB[key];
    return {
      title: live() ? tr('今日数据') : tr('本次练习'),
      body: `<div class="person-head">${mugHTML(key)}<div><b>${esc(name)}</b>${about ? `<span>${tr(about)}</span>` : ''}</div></div>${numbersHTML(live())}`,
    };
  },
});
