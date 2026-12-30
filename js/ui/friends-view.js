// 好友: the rooms people are in right now, a room number to go to, or a room of your own. The name is the player's own
// and the blinds are the lobby's.
import { fetchRooms } from '../net.js';
import { tr } from '../i18n.js';
import { enterOnline, tableLeft } from '../modes.js';
import { newRoomCode, normRoom } from '../online.js';
import { PRESET, PRESETS, RULES, buyOf } from '../settings.js';
import { FLASH, LOBBY, M, setFLASH, view } from '../state.js';
import { $, esc, fmt } from '../util.js';
import { GAMES, canBuy, cant, leftNote, tooPoor } from './lobby-view.js';
import { icon, onOff } from './parts.js';
import { closeSheets, defineSheets, onSheet, openSheet, renderSheet, sheetData, sheetNow } from './sheet.js';

// what went wrong, else what happens to the chips left at a regular table
const why = () => {
  const left = tableLeft();
  if (FLASH) return `<p class="why" role="alert">${esc(FLASH)}</p>`;
  return `<p class="why calm">${left && !left.room ? leftNote(left) : ''}</p>`;
};
const stake = () => PRESETS[PRESET];
function roomHTML(r) {
  const open = LOBBY.open === r.code,
    facts = [
      r.sb ? `${r.sb}/${r.bb}` : '',
      r.squid ? tr('鱿鱼游戏') : '',
      r.straddle ? tr('抓位') : '',
      r.n ? tr('{n} 人在座', { n: r.n }) : '',
      r.online > r.n ? tr('{n} 人旁观', { n: r.online - r.n }) : '',
      r.host ? tr('房主 {name}', { name: esc(r.host) }) : '',
    ].filter(Boolean);
  // a room with a password asks for it in its own row
  return `<div class="room"><button type="button" class="row" data-open-room="${esc(r.code)}"${r.pw ? ` aria-expanded="${open}"` : ''}><b class="num">${esc(r.code)}</b><span>${facts.map(f => `<i>${f}</i>`).join(' ')}</span>${icon(r.pw ? 'lock' : 'next')}</button>
    ${open ? `<form class="line-form" data-form="room-pw"><input id="rjPw" type="password" maxlength="32" placeholder="${tr('房间密码')}" aria-label="${tr('房间密码')}" autocomplete="off" data-focus="1"><button class="btn main">${tr('进入')}</button></form>` : ''}</div>`;
}
defineSheets({
  friends() {
    const list = (LOBBY.rooms || []).slice();
    // a room reached by its number or a link that asked for a password, even if it isn't listed
    if (LOBBY.open && !list.some(r => r.code === LOBBY.open))
      list.unshift({ code: LOBBY.open, pw: true, n: 0 });
    return {
      title: tr('好友'),
      body: `<form class="line-form" data-form="room"><input id="roomIn" maxlength="8" placeholder="${tr('房间号')}" value="${esc(M.prefill || '')}" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="${tr('房间号')}"><button class="btn main">${tr('进入')}</button></form>
        ${why()}
        <h3>${tr('进行中的房间')}</h3>
        <div class="rows" id="rooms">${list.length ? list.map(roomHTML).join('') : `<p class="empty">${LOBBY.rooms === null ? tr('加载中') : tr('暂无房间')}</p>`}</div>`,
      foot: `<button type="button" class="btn quiet" data-new-room="1">${tr('新建房间')}</button>`,
    };
  },
  room({ code }) {
    const p = stake(),
      poor = tooPoor();
    return {
      title: tr('新建房间'),
      body: `<form data-form="new-room"><label class="field"><span>${tr('房间号')}</span><input id="cpCode" maxlength="8" value="${esc(code)}" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false"></label>
        <label class="field"><span>${tr('密码')}</span><input id="cpPw" maxlength="32" placeholder="${tr('选填')}" autocomplete="off"></label>
        <p class="hint">${tr('盲注 {sb}/{bb}，带入 {buy}。满两人开始，最多十人。', { sb: p.sb, bb: p.bb, buy: fmt(buyOf(p, RULES)) })}</p><button hidden></button></form>
        <div class="rows">${GAMES.map(([k, name, about]) => onOff(`data-rule="${k}"`, RULES[k], tr(name), tr(about))).join('')}</div>${why()}`,
      foot: `<button type="button" class="btn main" data-create-room="1"${poor ? ' disabled' : ''}>${poor ? cant(poor) : tr('创建')}</button>`,
    };
  },
});
// what it had to say goes with it; the lobby behind does not repeat it
onSheet(kind => {
  if (kind || M.mode || !FLASH) return;
  setFLASH('');
  view.render();
});
export function openFriends() {
  if (sheetNow() !== 'friends') closeSheets();
  openSheet('friends');
  refreshRooms();
}
view.openFriends = openFriends;
// Fetched when the sheet opens, then every 8 s while it stays open; not redrawn under someone typing a password.
function refreshRooms() {
  if (!M.server) return;
  fetchRooms()
    .then(
      list => {
        LOBBY.rooms = Array.isArray(list) ? list : [];
      },
      () => {
        LOBBY.rooms = LOBBY.rooms || [];
      },
    )
    .then(() => {
      if (sheetNow() === 'friends' && !LOBBY.open) renderSheet();
    });
}
setInterval(() => {
  if (sheetNow() === 'friends' && !document.hidden) refreshRooms();
}, 8000);

const say = text => {
  setFLASH(text);
  renderSheet();
};
function go(code, create, pw) {
  setFLASH('');
  M.prefill = '';
  closeSheets();
  enterOnline(code, create, pw);
}
const okCode = code => code.length >= 3 || (say(tr('房间号为 3–8 位字母或数字')), false);
export function joinByCode() {
  const code = normRoom($('roomIn').value);
  M.prefill = code;
  if (okCode(code)) go(code, false, '');
}
export function tapRoom(code) {
  const r = (LOBBY.rooms || []).find(x => x.code === code);
  setFLASH('');
  if (r && !r.pw) return go(code, false, '');
  LOBBY.open = LOBBY.open === code ? null : code;
  renderSheet();
  if ($('rjPw')) $('rjPw').focus();
}
export const joinWithPassword = () => go(LOBBY.open, false, $('rjPw').value);
export function newRoom() {
  setFLASH('');
  LOBBY.open = null;
  // the squid game can still be switched off in the next sheet, the blinds only in the lobby
  if (!canBuy(buyOf(stake()))) return say(tooPoor());
  openSheet('room', { code: newRoomCode() });
}
export function createRoom() {
  const code = normRoom($('cpCode').value),
    pw = $('cpPw').value;
  sheetData().code = code;
  if (okCode(code) && !tooPoor()) go(code, true, pw);
}
