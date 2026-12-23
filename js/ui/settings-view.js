// Settings (they apply at once), what the game is, your name, and the questions the table asks before you leave it.
import { LANG, LANGS, setLang, tr, N_ } from '../i18n.js';
import { SOUND, beep, setSOUND } from '../fx.js';
import { enterBots, enterOnline } from '../modes.js';
import { serverCmd } from '../net.js';
import { cleanPlayerName, displayName, forgetIdentity, restrictNameInput, savePlayer } from '../player.js';
import { SKIN, SKINS, setSkin } from '../settings.js';
import { M, S, SPEED, setSPEED, view } from '../state.js';
import { lockedIn, mySeat } from '../table.js';
import { $, esc, fmt, store } from '../util.js';
import { myName } from './lobby-view.js';
import { mugHTML } from './faces.js';
import { icon, onOff } from './parts.js';
import {
  closeSheet,
  closeSheets,
  defineSheets,
  openSheet,
  renderSheet,
  sheetData,
  swapSheet,
} from './sheet.js';
import { SQUID_RULES, exitFine } from './squid-view.js';

// ---- settings ----
export const SPEEDS = [
  [1100, N_('慢')],
  [650, N_('中')],
  [250, N_('快')],
];
const choose = (k, now, name, list) =>
  `<div class="row"><b>${name}</b><div class="seg" role="radiogroup" aria-label="${name}">${list.map(([v, label, more = '']) => `<button type="button" role="radio" aria-checked="${v === now}" data-set="${k}" data-v="${v}">${more}${label}</button>`).join('')}</div></div>`;
const go = (attrs, name, about = '') =>
  `<button type="button" class="row" ${attrs}><b>${name}</b><span>${about}</span>${icon('next')}</button>`;

function settingsHTML() {
  const table = !!M.mode,
    room = M.mode === 'online';
  const rows = [
    table ? go('data-records="1"', tr('记录'), tr('牌局、账本、统计')) : '',
    room ? go('data-invite="1"', tr('邀请'), tr('房间 {code}', { code: esc(M.room) })) : '',
    go('data-faces="1"', tr('头像'), mugHTML(M.uid || 'local')),
    onOff('data-set="sound"', SOUND, tr('声音')),
    choose(
      'skin',
      SKIN,
      tr('外观'),
      SKINS.map(([k, name, felt]) => [k, tr(name), `<i class="swatch" style="background:${felt}"></i>`]),
    ),
    room
      ? ''
      : choose(
          'speed',
          SPEED,
          tr('速度'),
          SPEEDS.map(([v, name]) => [v, tr(name)]),
        ),
    choose('lang', LANG, tr('语言'), LANGS),
    table ? '' : go('data-about="1"', tr('关于')),
    !table && M.player ? go('data-clear="1"', tr('清除账号')) : '',
  ];
  return rows.join('');
}
export function setSetting(k, v) {
  if (k === 'sound') {
    setSOUND(!SOUND);
    store.set('poker.sfx', SOUND ? 'on' : 'off');
    if (SOUND) beep();
  } else if (k === 'skin') setSkin(v);
  else if (k === 'speed') {
    setSPEED(Number(v));
    store.set('poker.speed', v);
    if (M.solo) serverCmd('speed', SPEED);
  } else if (k === 'lang') setLang(v);
  renderSheet();
  view.render();
}
const ABOUT = [
  [N_('余额'), N_('每天 1,000 筹码。美东时间零点重置，昵称也需要重新设置。')],
  [N_('常规桌'), N_('盲注 1/2、2/5、5/10，和六个机器人同桌。买入、下注和输赢由服务器记录，计入排行榜。')],
  [
    N_('单挑'),
    N_('使用练习筹码，对手是 Turing。它的策略用反事实遗憾最小化（CFR）训练，会根据你的打法调整。'),
  ],
  [N_('练习'), N_('使用练习筹码，不计入余额和排行榜。')],
  [N_('好友'), N_('私人房间，用房间号或链接进入，可以设密码。满两人开始，最多十人。')],
  [N_('鱿鱼游戏'), ...SQUID_RULES],
  [
    N_('抓位'),
    N_(
      '每手发牌前，大盲的下一家可以选择抓位：先下两倍大盲，其他人至少要跟到这个数，翻牌前由抓位的人最后行动。不抓就照常打。至少三人。',
    ),
  ],
  [
    N_('离开和断线'),
    N_(
      '锁屏、切换应用或断网时，座位和筹码都会保留。轮到你时，超时会自动过牌或弃牌；你回来之前，不再给你发牌。好友房间保留 5 分钟，常规桌保留到当天结束。可以随时返回，也可以把筹码取回余额。',
    ),
  ],
  [N_('排行榜'), N_('按余额加桌上筹码排名，分今日、昨日、本周、本月和历史。')],
  [N_('数据'), N_('在大厅点自己的昵称，或在牌桌上点任意玩家，查看今日数据。')],
  [N_('头像和表情'), N_('头像在设置中更换，同桌的人都能看到。在牌桌上点自己的头像可以发表情。')],
  [N_('每日结束'), N_('美东时间 23:55 起不再发新牌。到 00:05 还没打完的牌作废，下注全额退回。')],
  [
    N_('洗牌'),
    N_(
      '每手牌用 crypto.getRandomValues 做无偏的 Fisher–Yates 洗牌。练习和单挑在本机发牌，其他由服务器发牌。底牌只发给本人，摊牌时才公开。',
    ),
  ],
  [
    N_('添加到主屏幕'),
    N_('iPhone：在 Safari 中点“分享”，选择“添加到主屏幕”。Android：在 Chrome 菜单中选择“添加到主屏幕”。'),
  ],
];

// ---- your name ----
// then: what goes on once there is one: 'sit' at the chosen blinds, 'friends', 'room' (M.prefill), or nothing
let SAVING = false,
  ERROR = '';
export function askName(then = '') {
  ERROR = '';
  if (M.prefill && !M.player) then = 'room';
  openSheet('name', { then });
}
view.askName = askName;
const WHY = {
  once: N_('昵称只能修改一次，你已经修改过'),
  name: N_('昵称不能以 # 开头'),
  closing: N_('今日已结束，美东时间零点重新开放'),
};
async function save(name) {
  if (SAVING) return false;
  SAVING = true;
  renderSheet();
  const got = await savePlayer(M.uid, store.get('poker.token'), name).catch(() => ({ error: 'save' }));
  SAVING = false;
  if (got.error) {
    ERROR = tr(WHY[got.error] || N_('保存失败，请重试'));
    return false;
  }
  M.player = got.player;
  M.lost = false;
  M.nick = displayName(got.player.name);
  store.set('poker.nick', M.nick);
  return true;
}
export async function submitName() {
  const name = cleanPlayerName($('nameIn').value),
    { then } = sheetData();
  ERROR = !name ? tr('请输入昵称') : name.startsWith('#') ? tr('昵称不能以 # 开头') : '';
  if (ERROR) return renderSheet();
  if (M.player) {
    if (name === myName()) return closeSheet();
    openSheet('rename', { name });
    return;
  }
  if (!(await save(name))) return renderSheet();
  closeSheets();
  view.render();
  if (then === 'sit') enterBots('normal');
  else if (then === 'room' && M.prefill) enterOnline(M.prefill, false);
  else if (then === 'friends') view.openFriends();
}
export async function confirmRename() {
  const ok = await save(sheetData().name);
  closeSheet('rename');
  if (ok) closeSheet('name');
  renderSheet();
  view.render();
}
document.addEventListener('input', e => {
  if (e.target.id !== 'nameIn') return;
  const was = e.target.value,
    next = restrictNameInput(was);
  if (next === was) return;
  const at = Math.max(0, (e.target.selectionStart || 0) - (was.length - next.length));
  e.target.value = next;
  e.target.setSelectionRange(at, at);
});
export function clearAccount() {
  forgetIdentity();
  location.reload();
}

defineSheets({
  settings: () => ({
    title: M.mode ? tr('牌桌') : tr('设置'),
    body: `<div class="rows">${settingsHTML()}</div>`,
    foot: M.mode
      ? `${M.mode === 'online' && mySeat() >= 0 ? `<button type="button" class="btn quiet" data-a="leave"${S.seats[mySeat()].leaving ? ' disabled' : ''}>${tr('离座旁观')}</button>` : ''}<button type="button" class="btn quiet" data-exit-open="1">${tr('离开牌桌')}</button>`
      : '',
  }),
  about: () => ({
    title: tr('关于'),
    body: `<dl class="about">${ABOUT.map(([k, ...more]) => `<div><dt>${tr(k)}</dt>${more.map(v => `<dd>${tr(v)}</dd>`).join('')}</div>`).join('')}</dl>`,
  }),
  name({ then }) {
    const old = myName(),
      used = !!(M.player && String(M.player.name).startsWith('#'));
    let hint = old ? tr('只能修改一次') : tr('会显示在牌桌和排行榜上');
    if (used) hint = tr(WHY.once);
    else if (then === 'room') hint = tr('设置昵称后进入房间 {code}', { code: esc(M.prefill) });
    return {
      title: old ? tr('修改昵称') : tr('设置昵称'),
      body: `<form data-form="name"><div class="name-field">${mugHTML(M.uid, { attrs: ` data-faces="1" aria-label="${tr('更换头像')}"` })}<input id="nameIn" maxlength="16" autocomplete="nickname" spellcheck="false" placeholder="${tr('昵称')}" aria-label="${tr('昵称')}" value="${esc(old)}"${used ? ' disabled' : ''} data-focus="1"></div>
        <p class="hint">${hint}</p><p class="why" role="alert">${esc(ERROR)}</p><button hidden></button></form>`,
      foot: `<button type="button" class="btn main" data-name-save="1"${used || SAVING ? ' disabled' : ''}>${then === 'sit' ? tr('入座') : then === 'room' ? tr('进入房间') : tr('保存')}</button>`,
    };
  },
  rename: ({ name }) => ({
    title: tr('改为“{name}”？', { name: esc(name) }),
    body: `<p>${tr('确认后不能再修改。')}</p>`,
    foot: `<button type="button" class="btn main" data-rename="1"${SAVING ? ' disabled' : ''}>${tr('确认修改')}</button>`,
  }),
  clear: () => ({
    title: tr('清除账号？'),
    body: `<p>${tr('清除后，{name} 的余额和今日数据无法找回。', { name: esc(myName()) })}</p>`,
    foot: `<button type="button" class="btn danger" data-clear-yes="1">${tr('清除')}</button>`,
  }),
  lang: () => ({
    title: 'Surpr!se Poker',
    lock: true,
    body: `<div class="rows">${LANGS.map(([k, label]) => `<button type="button" class="row big" data-lang="${k}" lang="${k === 'en' ? 'en' : 'zh-CN'}"><b>${label}</b>${icon('next')}</button>`).join('')}</div>`,
  }),
  // watch: only from the seat, to stay in the room
  exit({ watch }) {
    const p = S && S.seats[mySeat()],
      live = !!p && lockedIn(p),
      fine = exitFine();
    return {
      title: live ? tr('这手牌还没打完') : fine ? tr('这轮鱿鱼还没抢完') : tr('离开牌桌'),
      body: `${live ? `<p>${tr('现在离开会弃牌，已下的注留在底池。')}</p>` : ''}${fine ? `<p>${tr('你还没抢到鱿鱼，离开要先付 {n}。', { n: fmt(fine) })}</p>` : ''}`,
      foot: `<button type="button" class="btn quiet" data-close="1">${tr('继续打牌')}</button><button type="button" class="btn danger" data-exit="${watch ? 'watch' : 'table'}">${live ? tr('弃牌并离开') : fine ? tr('付 {n} 并离开', { n: fmt(fine) }) : tr('离开牌桌')}</button>`,
    };
  },
  overtime: () => ({
    title: tr('这手牌最晚打到 00:05'),
    lock: true,
    body: `<p>${tr('今日已结束。到时还没打完，这手牌作废，下注全额退回。')}</p>`,
    foot: `<button type="button" class="btn main" data-close="1">${tr('确定')}</button>`,
  }),
});
export const openClear = () => swapSheet('clear');
