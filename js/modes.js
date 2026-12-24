// Which table you are at: sitting down (practice, heads-up, a regular table, a friends room), getting up, and what is
// left waiting when the page is closed in between.
import { bringChips, cancelAction, setPRE, tookAlong } from './actions.js';
import { BUY } from './config.js';
import { hasBrain, maybeStart, newBotsTable, newHuTable } from './engine.js';
import { loadTuring, turingNewTable } from './turing.js';
import {
  hashPw,
  onServerClosed,
  onServerError,
  onServerLine,
  onServerMoney,
  serverCmd,
  serverLeave,
  standUp,
} from './net.js';
import { dayIsOver, fetchPlayer, forgetIdentity } from './player.js';
import { commit, leaveTable, normRoom, startOnline } from './online.js';
import {
  PLAY_MODE,
  PRESET,
  PRESETS,
  RULES,
  adoptStake,
  applyPreset,
  loadStake,
  setPLAY_MODE,
} from './settings.js';
import {
  GEN,
  LOBBY,
  M,
  S,
  SESSION,
  SPEED,
  TT,
  UNSUBS,
  setDECK,
  setFLASH,
  setGEN,
  setH,
  setMYDOC,
  setMYHOLE,
  setS,
  setSEATDOCS,
  setSESSION,
  setSUBMITTED,
  setUNSUBS,
  view,
} from './state.js';
import { store } from './util.js';
import { N_, tr } from './i18n.js';

// The last thing chosen in the lobby counts: an earlier choice still waiting for something is dropped.
let CHOICE = 0;
function choose(way = '') {
  M.loading = way;
  return ++CHOICE;
}
function stopAll() {
  choose();
  if (M.mode === 'online' || M.solo) leaveTable();
  cancelAction();
  setPRE(null);
  bringChips(false);
  setGEN(GEN + 1);
  setSESSION(SESSION + 1);
  clearTimeout(TT);
  clearTimeout(LEAVING);
  clearTimeout(DROPPED);
  LEAVING = DROPPED = null;
  UNSUBS.forEach(f => {
    try {
      f();
    } catch (e) {}
  });
  setUNSUBS([]);
  setS(null);
  setH([]);
  setDECK([]);
  setSEATDOCS({});
  setMYHOLE({ hand: -1, c: null });
  setMYDOC(null);
  Object.assign(M, {
    host: false,
    online: false,
    ready: false,
    solo: false,
    mode: null,
    leaving: false,
    offline: false,
  });
  setSUBMITTED(-1);
  setFLASH('');
}

// ---- a table left open ----
// A closed page is not a player getting up: a regular table keeps the seat and the chips, a friends room for a few
// minutes (server/room.js). The page always opens in the lobby; this is the way back it offers there. How many chips are
// out, and where, is for the server to say. The browser remembers its last table too, as a seat in a friends room may
// have no chips: poker.mode is 'online' from the moment a room (poker.room) lets us in until we leave it, and poker.table
// is the blinds of the last regular one. Nothing else forgets them: not a practice table in between, nor a room that
// turned us away.
// You sit at one table at a time: chips left at another come home when you sit down.
// null, { chips, room }, or { chips, sb, bb } for a regular table.
const blinds = p => `${p.sb}/${p.bb}`;
const leftOpen = () => {
  const { table: chips = 0, at } = M.player || {};
  let room = store.get('poker.mode') === 'online' && store.get('poker.room'),
    p = PRESETS[Number(store.get('poker.table'))];
  if (chips && at) {
    p = PRESETS.find(q => blinds(q) === at);
    room = !p && at;
  }
  if (room) return { chips, room };
  return chips && p ? { chips, sb: p.sb, bb: p.bb } : null;
};
export const tableLeft = () => (M.mode || !M.db || !M.player || M.closing ? null : leftOpen());
// the table on the page is the one remembered
const remembered = () =>
  M.solo ||
  (M.mode === 'online' && store.get('poker.mode') === 'online' && store.get('poker.room') === M.room);
function forget() {
  store.set('poker.mode', '');
  if (M.player) M.player.table = 0;
}
export function backToTable() {
  const left = tableLeft();
  if (!left) return;
  if (left.room) return enterOnline(left.room, false);
  applyPreset(PRESETS.findIndex(p => p.sb === left.sb));
  return enterBots('normal', false);
}
// the chips of a table left open go back to the balance without going back to it
export async function takeBack() {
  const left = tableLeft();
  if (!left || M.taking) return false;
  M.taking = true;
  setFLASH('');
  view.render();
  const ok = await standUp(left).catch(() => false);
  M.taking = false;
  if (ok) forget();
  else setFLASH(tr('取回失败，请稍后重试'));
  await refreshBalance();
  view.render();
  return ok;
}

// ---- sitting down ----
// What a table dealt on this page needs is fetched the first time: the bots' brain and, for 单挑, Turing's engine and its
// strategy (about 7 MB). The lobby says so meanwhile, and stays put if they can't be had.
let BOTS = null;
export const loadBots = () =>
  (BOTS ||= import('./bots.js').catch(e => {
    BOTS = null;
    throw e;
  }));
async function fetchFor(way, ...parts) {
  if (M.loading === way) return false;
  const mine = choose(way);
  setFLASH('');
  view.render();
  let ok = true;
  try {
    await Promise.all(parts.map(load => load()));
  } catch (e) {
    console.warn(way, e);
    ok = false;
  }
  if (mine !== CHOICE) return false;
  M.loading = '';
  if (!ok) {
    setFLASH(way === 'hu' ? tr('Turing 加载失败，请检查网络') : tr('加载失败，请检查网络'));
    view.render();
  }
  return ok;
}
// buy: with a buy-in in hand, unless there are chips on the table already
export function enterBots(mode = PLAY_MODE, buy = true) {
  const regular = mode !== 'practice' && M.db && M.uid;
  if (!regular && !hasBrain()) return fetchFor('practice', loadBots).then(ok => ok && enterBots(mode, buy));
  setPLAY_MODE(mode === 'practice' ? 'practice' : 'normal');
  store.set('poker.playMode', PLAY_MODE);
  if (regular) return enterSolo(buy);
  stopAll();
  loadStake();
  bringChips(buy);
  M.mode = 'bots';
  M.me = 'local';
  M.host = true;
  M.online = false;
  M.ready = true;
  newBotsTable();
  S.rules = { ...RULES };
  adoptStake();
  commit();
  maybeStart();
}
// 单挑: practice chips against Turing alone (the bots' brain plays its seat should the engine stop)
export async function enterHU() {
  if (!(await fetchFor('hu', loadTuring, loadBots))) return;
  setPLAY_MODE('practice');
  store.set('poker.playMode', PLAY_MODE);
  stopAll();
  loadStake();
  bringChips(true);
  M.mode = 'bots';
  M.me = 'local';
  M.host = true;
  M.online = false;
  M.ready = true;
  turingNewTable();
  newHuTable();
  commit();
  maybeStart();
}
// a regular game is a private table on the worker: this browser watches and sends actions
async function enterSolo(buy) {
  // chips left at another table come home first, so they count for this buy-in
  const mine = choose(),
    left = tableLeft();
  if (left && left.chips > 0 && left.sb !== PRESETS[PRESET].sb && !(await takeBack())) return;
  if (mine !== CHOICE) return;
  stopAll();
  loadStake();
  bringChips(buy);
  M.mode = 'bots';
  M.me = M.uid;
  M.host = false;
  M.online = false;
  M.ready = false;
  M.solo = true;
  M.creating = true;
  M.room = 'solo';
  M.roomPw = '';
  store.set('poker.mode', 'bots');
  store.set('poker.table', String(PRESET));
  store.set('poker.nick', M.nick);
  view.render();
  try {
    await startOnline();
    serverCmd('speed', SPEED);
  } catch (e) {
    console.warn('solo failed', e);
    setFLASH(tr('连接失败，请稍后重试'));
    view.render();
  }
}
export async function enterOnline(room, create, pw = '') {
  if (!M.db || !M.uid) return;
  room = normRoom(room);
  if (!room) return;
  const mine = choose(),
    hash = pw && M.server ? await hashPw(room, pw) : '';
  if (mine !== CHOICE) return;
  stopAll();
  M.roomPw = hash;
  LOBBY.open = null;
  LOBBY.confirm = null;
  loadStake();
  M.mode = 'online';
  M.me = M.uid;
  M.online = true;
  M.room = room;
  M.creating = !!create;
  store.set('poker.nick', M.nick);
  view.render();
  try {
    await startOnline();
  } catch (e) {
    console.warn('online failed', e);
    setFLASH(tr('连接失败，请稍后重试'));
    view.render();
  }
}

// The friends room let us in. Chips left at another table come home, which the first buy-in here waits for (M.home,
// joinTable), and then this is the one to come back to: not before, or a page closed meanwhile would look for them here.
async function letIn() {
  if (M.mode !== 'online' || remembered()) return;
  const { room } = M,
    left = leftOpen();
  if (left && left.chips > 0 && left.room !== room) {
    const home = await (M.home = standUp(left).catch(() => false));
    refreshBalance();
    if (!home || M.mode !== 'online' || M.room !== room) return;
  }
  store.set('poker.mode', 'online');
  store.set('poker.room', room);
}

// ---- what the server says ----
// the server turned us away: back to the lobby, saying why (and asking for the password when that was it)
const REFUSED = {
  taken: r => tr('房间号 {code} 已被占用', { code: r }),
  noroom: r => tr('房间 {code} 不存在', { code: r }),
  identity: () => tr('账号正在另一台设备上使用'),
  closing: () => tr('今日已结束，美东时间零点重新开放'),
};
onServerError((code, room) => {
  const hadPw = !!M.roomPw;
  toMenu(code !== 'taken'); // somebody else's room: we may have a seat in it
  // a regular table (solo) says why in the lobby; a friends room goes back to the 好友 sheet, asking for the password when that was it
  if (room === 'solo') {
    setFLASH((REFUSED[code] || (() => tr('无法入座')))(room));
    view.render();
    return;
  }
  if (code === 'password') {
    LOBBY.open = room;
    setFLASH(hadPw ? tr('密码错误') : tr('这个房间需要密码'));
  } else {
    M.prefill = room;
    setFLASH((REFUSED[code] || (() => tr('无法进入房间')))(room));
  }
  view.openFriends();
});
// the server's answer to a buy-in or cash-out carries the balance in the database; a refusal says why
const MONEY_ERR = {
  funds: N_('余额不足，金额已更新'),
  chips: N_('桌上筹码不足，金额已更新'),
  amount: N_('金额有变化，请再试一次'),
  identity: N_('账号不存在，请回大厅重新设置昵称'),
  left: N_('已离座，买入已取消'),
  offline: N_('暂时无法买入或取出'),
  server: N_('操作失败，请重试'),
  closing: N_('今日已结束，不能买入或取出'),
};
onServerMoney(m => {
  if (M.player && Number.isInteger(m.balance)) M.player.balance = m.balance;
  if (m.ok === false) setFLASH(tr(MONEY_ERR[m.code] || MONEY_ERR.server));
  else if (m.done && view.moneyDone) view.moneyDone({ uid: M.me }, m.done);
  if (m.left && LEAVING) {
    toMenu();
    return;
  }
  view.render();
});
onServerClosed(() => {
  if (M.mode) toMenu();
});
// The line to the table dropped. Most drops mend within a second, so only a longer one is said at the table.
const SAY_AFTER = 1200;
let DROPPED = null;
onServerLine(up => {
  if (up) {
    clearTimeout(DROPPED);
    DROPPED = null;
    M.offline = false;
    letIn();
  } else if (!DROPPED && M.mode)
    DROPPED = setTimeout(() => {
      M.offline = true;
      view.render();
    }, SAY_AFTER);
});

// ---- getting up ----
// On the worker, wait until the stack is back in the balance, then go to the lobby. Without an answer the seat and the
// stack may still be there, so the lobby offers the way back (tableLeft). Practice chips are pretend: leaving just ends
// the table.
const LEAVE_MAX = 4000;
let LEAVING = null;
export function exitTable() {
  if (LEAVING) return;
  if (!M.server || !(M.solo || M.mode === 'online')) {
    toMenu();
    return;
  }
  const unsure = () => {
    const p = S && S.seats.find(q => q.uid === M.me);
    const asked = tookAlong(); // a first buy-in that was never answered may have gone through
    if (p && M.player)
      Object.assign(M.player, {
        table: p.stack || (asked ? BUY : 0),
        at: M.solo ? blinds(PRESETS[PRESET]) : M.room,
      });
    toMenu(false);
  };
  if (!M.ready || M.offline) {
    unsure();
    return;
  }
  serverLeave();
  M.leaving = true;
  LEAVING = setTimeout(unsure, LEAVE_MAX);
  view.render();
}
export function toMenu(sure = true) {
  if (sure && remembered()) forget();
  stopAll();
  view.render();
  refreshBalance();
}
// Your name and balance as the database has them. M.lost: the server could not be reached, so they are not known.
export async function refreshBalance() {
  if (!M.uid) return;
  const was = M.player;
  try {
    const got = await fetchPlayer(M.uid, store.get('poker.token'));
    M.closing = got.closing;
    M.lost = false;
    // the row is yesterday's, or yesterday's row is gone already
    const gone = was && was === M.player && !got.player && !got.closing;
    if (gone || dayIsOver(got.player, got.closing)) {
      if (M.mode) return view.render(); // a hand is still being played: toMenu() asks again
      forgetIdentity();
      location.reload();
      return;
    }
    M.player = got.player || M.player;
  } catch (e) {
    M.lost = !M.player;
  }
  view.render();
}
