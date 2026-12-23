// What the buttons do. A button carries one data-… attribute naming its action; everything it needs is its value.
import {
  callNow,
  cancelAction,
  closeSizer,
  confirmAction,
  adjustMoney,
  fold,
  openSizer,
  placeBet,
  pushChip,
  setPre,
  sizerIsOpen,
  straddle,
  tidy,
  toggleAutoTidy,
  vote,
} from '../actions.js';
import { BUY } from '../config.js';
import { requestBotReset, startHand } from '../engine.js';
import { setLang } from '../i18n.js';
import { backToTable, enterBots, enterHU, exitTable, refreshBalance, takeBack } from '../modes.js';
import { serverCmd } from '../net.js';
import { joinTable, leaveTable } from '../online.js';
import { applyPreset, switchRule } from '../settings.js';
import { M, S, setFLASH, view } from '../state.js';
import { lockedIn, mySeat } from '../table.js';
import { EMO_OPEN, sendEmoji, setEMO_OPEN } from '../talk.js';
import { store } from '../util.js';
import { confirmBank, openBank } from './bank-view.js';
import { setFace } from './face-view.js';
import { createRoom, joinByCode, joinWithPassword, newRoom, openFriends, tapRoom } from './friends-view.js';
import { justChanged, renderHero } from './hero-view.js';
import { invite, openRecords, turnTo } from './records-view.js';
import { askName, clearAccount, confirmRename, openClear, setSetting, submitName } from './settings-view.js';
import { closeSheet, closeSheets, openSheet, renderSheet } from './sheet.js';
import { exitFine } from './squid-view.js';
import { openPlayer, openStats, toggleWhy } from './stats-view.js';

const leave = () => {
  closeSheets();
  exitTable();
};
const standUp = () => {
  closeSheets();
  leaveTable();
};
const clearFlash = () => {
  setFLASH('');
  view.render();
};
// the action row (hero-view.js)
export const ACT = {
  fold,
  call: callNow,
  raise: openSizer,
  go: placeBet,
  confirm: confirmAction,
  cancel() {
    if (sizerIsOpen()) return closeSizer();
    cancelAction();
    renderHero();
  },
  next() {
    if (!S) return;
    if (S.street !== 'done' || S.mode !== 'bots') straddle(false);
    else if (M.solo) serverCmd('next');
    else startHand();
  },
  straddle: () => straddle(true),
  join: joinTable,
  leave: () => (exitFine() ? openSheet('exit', { watch: true }) : standUp()),
};
const WAY = {
  hu: enterHU,
  practice: () => enterBots('practice'),
  friends: () => (M.player ? openFriends() : askName('friends')),
};
let BOUGHT = 0; // when 买入 was last pressed
const CLICK = {
  // the lobby
  greet: () => (M.player ? openStats() : askName()),
  retry: refreshBalance,
  stake(i) {
    applyPreset(Number(i));
    clearFlash();
  },
  rule(k) {
    switchRule(k);
    renderSheet();
    clearFlash();
  },
  sit: () => (M.player ? enterBots('normal') : askName('sit')),
  return: backToTable,
  takeback: takeBack,
  way(k) {
    setFLASH('');
    WAY[k]();
  },
  // friends
  openRoom: tapRoom,
  newRoom,
  createRoom,
  invite,
  // sheets
  settings: () => openSheet('settings'),
  about: () => openSheet('about'),
  close: () => closeSheet(),
  back: () => closeSheet(),
  set: (k, t) => setSetting(k, t.dataset.v),
  lang(l) {
    setLang(l);
    closeSheet();
    view.render();
  },
  name: () => askName(),
  faces: () => openSheet('face'),
  face: setFace,
  nameSave: submitName,
  rename: confirmRename,
  clear: openClear,
  clearYes: clearAccount,
  why: toggleWhy,
  records: () => openRecords(),
  page: turnTo,
  squid: () => openSheet('squid'),
  // getting up
  exitOpen() {
    const p = S && S.seats[mySeat()];
    if (p && (lockedIn(p) || exitFine())) openSheet('exit');
    else leave();
  },
  exit: way => (way === 'watch' ? standUp() : leave()),
  lobby: leave,
  // the table
  seat: i => openPlayer(Number(i)),
  a: k => ACT[k](),
  pre: setPre,
  push: d => pushChip(Number(d)),
  pull: d => pushChip(Number(d), -1),
  vote: n => vote(Number(n)),
  flash: clearFlash,
  emoOpen() {
    setEMO_OPEN(!EMO_OPEN);
    renderHero();
  },
  emo: sendEmoji,
  // the bank
  bank: openBank,
  buy() {
    if (Date.now() - BOUGHT < 1000) return; // a second tap, before the server's answer
    BOUGHT = Date.now();
    adjustMoney(BUY);
  },
  moneyGo: confirmBank,
  async tidy() {
    await tidy();
    renderSheet();
  },
  autotidy() {
    toggleAutoTidy();
    renderSheet();
  },
  // the records
  botsReset() {
    requestBotReset();
    view.render();
  },
  statsReset() {
    if (M.solo) return serverCmd('clearstats');
    store.set('poker.stats.bots', '');
    if (S && S.stats) delete S.stats.local;
    view.render();
  },
  kick: u => serverCmd('kick', u),
  unkick: u => serverCmd('unkick', u),
  approve: u => serverCmd('approve', u, true),
  deny: u => serverCmd('approve', u, false),
};
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (EMO_OPEN && !e.target.closest('.emopick,[data-emo-open]')) {
    setEMO_OPEN(false);
    if (S) renderHero();
  }
  if (!t || t.disabled) return;
  const k = Object.keys(t.dataset).find(x => CLICK[x]);
  if (!k || (t.closest('.acts') && justChanged())) return;
  // something that can't be undone asks on the button itself
  if (t.dataset.sure && !t.dataset.armed) {
    t.dataset.armed = '1';
    t.textContent = t.dataset.sure;
    return;
  }
  CLICK[k](t.dataset[k], t);
});
const FORM = { name: submitName, room: joinByCode, 'room-pw': joinWithPassword, 'new-room': createRoom };
document.addEventListener('submit', e => {
  const f = FORM[e.target.dataset.form];
  if (!f) return;
  e.preventDefault();
  f();
});
