// What you do at the table: check, call, bet and raise (by the slider or chip by chip), fold, what you choose ahead of
// your turn, and the money you bring or take away. The buttons themselves are in ui/hero-view.js.
import { DV, STEP, Z, csum, pickChips, tidied } from './chips.js';
import { BETTING, BUY, START_CASH } from './config.js';
import { castStraddle, castVote, doAction, maybeStart, proceed } from './engine.js';
import { commit } from './online.js';
import { serverMoney } from './net.js';
import { roundDue } from './squid.js';
import {
  M,
  MYDOC,
  PUSH,
  S,
  SESSION,
  SUBMITTED,
  VOTED,
  myRef,
  setFLASH,
  setPUSH,
  setSUBMITTED,
  setVOTED,
  view,
} from './state.js';
import {
  canRaise,
  handLive,
  heldBack,
  lockedIn,
  maxRaiseTo,
  minRaiseTo,
  mySeat,
  myTurn,
  potTotal,
  raiseTo,
  settleAdjust,
} from './table.js';
import { store } from './util.js';
import { tr } from './i18n.js';

const me = () => S.seats[mySeat()];
// the turn is yours and nothing has been sent for it yet
const free = () => !!S && mySeat() >= 0 && myTurn() && (M.host || SUBMITTED !== S.turn);
// something chosen on your turn (a raise being sized, a question waiting) belongs to that turn only
const thisTurn = () => ({ session: SESSION, hand: S.hand, turn: S.turn });
const stillMyTurn = x => !!x && free() && x.session === SESSION && x.hand === S.hand && x.turn === S.turn;
// what it takes to stay in: 0 when you can check, your whole stack at most
export const owed = p => Math.min(p.stack, Math.max(0, S.currentBet - p.bet));

// ---- ahead of your turn ----
// cf: check, or fold to a bet. call: match the bet as it is now (check when there is none); dropped if it changes.
// any: match whatever the bet is.
export let PRE = null;
export function preOptions(p) {
  const n = owed(p);
  return [
    { k: 'cf', label: n ? tr('弃牌') : tr('过牌/弃牌') },
    { k: 'call', label: n ? tr('跟注 {n}', { n: n.toLocaleString('en-US') }) : tr('过牌') },
    { k: 'any', label: tr('跟任何注') },
  ];
}
export function setPRE(v) {
  PRE = v;
}
export function setPre(kind) {
  if (!S || mySeat() < 0) return;
  const same = PRE && PRE.kind === kind && PRE.hand === S.hand;
  PRE = same ? null : { kind, hand: S.hand, session: SESSION, owed: owed(S.seats[mySeat()]) };
  view.renderHero();
}
export function runPre() {
  if (!PRE || !S) return;
  const m = mySeat(),
    p = m >= 0 ? S.seats[m] : null;
  const over =
    !p ||
    PRE.session !== SESSION ||
    PRE.hand !== S.hand ||
    !p.inHand ||
    p.folded ||
    p.allIn ||
    !BETTING.includes(S.street);
  if (over || (PRE.kind === 'call' && owed(p) !== PRE.owed)) {
    PRE = null;
    return;
  }
  if (!free()) return;
  const n = owed(p),
    kind = PRE.kind,
    turn = S.turn;
  PRE = null;
  const type = n ? (kind === 'cf' ? 'fold' : 'call') : 'check';
  setTimeout(() => {
    if (S && S.turn === turn && myTurn()) act(type, 0, null);
  }, 0);
}

// ---- check, call, fold ----
// Folding, and anything that puts your whole stack in, asks once more: the button turns into the question.
export let PENDING_ACTION = null,
  SIZER = null; // a raise being sized
export function cancelAction() {
  PENDING_ACTION = SIZER = null;
}
export const pendingIsCurrent = () => stillMyTurn(PENDING_ACTION);
export const sizerIsOpen = () => stillMyTurn(SIZER);
function ask(type, to = 0, chips = null) {
  PENDING_ACTION = { type, to, chips, ...thisTurn() };
  SIZER = null;
  view.renderHero();
}
export function confirmAction() {
  if (!pendingIsCurrent()) return;
  const { type, to, chips } = PENDING_ACTION;
  cancelAction(); // before it goes out, so a second tap repeats nothing
  act(type, to, chips);
}
export function fold() {
  if (free()) ask('fold');
}
export function callNow() {
  if (!free()) return;
  const p = me(),
    n = owed(p);
  cancelAction();
  if (n && n >= p.stack) ask('call');
  else act(n ? 'call' : 'check', 0, n ? pickChips(p.chips, n, p.betChips) : null);
}

// ---- sizing a bet ----
// PUSH holds the chips lying in front of you. The slider picks them for its amount; a stack of 25s can't make 37
// exactly, so INTENT remembers the amount meant and the rest comes back as change. Chips you push or take back
// yourself drop it: then the chips are the bet.
export let RAISE_AT = 0;
let INTENT = null;
const intentNow = () =>
  stillMyTurn(INTENT) && DV.every(d => (PUSH[d] || 0) === (INTENT.chips[d] || 0)) ? INTENT : null;
function open() {
  if (sizerIsOpen()) return true;
  if (!free() || !me().stack) return false;
  PENDING_ACTION = null;
  setPUSH(Z());
  SIZER = thisTurn();
  return true;
}
export function openSizer() {
  if (!free() || !canRaise(me()) || !open()) return;
  setRaiseAt(minRaiseTo(me()));
}
export function closeSizer() {
  setPUSH(Z());
  cancelAction();
  view.renderHero();
}
export function setRaiseAt(to) {
  if (!sizerIsOpen()) return;
  const p = me();
  RAISE_AT = raiseTo(p, to);
  setPUSH(pickChips(p.chips, RAISE_AT - p.bet, p.betChips));
  INTENT = { to: RAISE_AT, chips: { ...PUSH }, ...thisTurn() };
  view.renderHero();
}
// one chip from your stack onto the table, or back (n: -1)
export function pushChip(d, n = 1) {
  if (!free() || !(n > 0 ? me().chips[d] - (sizerIsOpen() ? PUSH[d] : 0) > 0 : PUSH[d] > 0) || !open())
    return;
  PUSH[d] += n;
  if (!csum(PUSH)) return closeSizer();
  RAISE_AT = me().bet + csum(PUSH);
  view.renderHero();
}
// What the chips in front of you come to. type: 'raise' (to: the round's total) or 'call', null while they are too few,
// and then `least` is what they have to come to. amount: what is paid; change: what comes back. Chips past a call but
// short of a raise are a call with change, as at any card table; so are chips past what anyone can still call.
export function pushedBet(p) {
  const pushed = csum(PUSH),
    to = p.bet + pushed,
    toCall = owed(p),
    can = canRaise(p),
    least = minRaiseTo(p),
    most = maxRaiseTo(p),
    meant = intentNow();
  const paying = (type, amount, allIn) => ({
    type,
    to: p.bet + amount,
    amount,
    change: pushed - amount,
    allIn,
  });
  if (meant && can) return paying('raise', meant.to - p.bet, meant.to >= most);
  if (can && pushed > toCall && (to >= least || to >= most))
    return paying('raise', Math.min(to, most) - p.bet, to >= most);
  if (toCall && pushed >= toCall) return paying('call', toCall, toCall >= p.stack);
  return { type: null, least: toCall || least - p.bet };
}
export function placeBet() {
  if (!sizerIsOpen()) return;
  const b = pushedBet(me()),
    chips = { ...PUSH },
    to = b.type === 'raise' ? b.to : 0;
  if (!b.type) return;
  if (b.allIn) return ask(b.type, to, chips);
  cancelAction();
  act(b.type, to, chips);
}
// Where the slider stops: the least, shares of the pot, the most. A share is the current bet plus that part of the pot
// once you have called, to the nearest STEP; shares that fall outside the least and the most are left out.
export function raiseStops(p) {
  const min = minRaiseTo(p),
    max = maxRaiseTo(p),
    pot = potTotal() + Math.max(0, S.currentBet - p.bet);
  const stops = [{ k: 'min', v: min }];
  for (const [k, share] of [
    ['1/2', 1 / 2],
    ['2/3', 2 / 3],
    ['pot', 1],
  ]) {
    const v = Math.round((S.currentBet + pot * share) / STEP) * STEP;
    if (v > stops.at(-1).v && v < max) stops.push({ k, v });
  }
  if (max > min) stops.push({ k: 'max', v: max });
  return stops;
}
// The stops stand evenly along the slider, however far apart their amounts are, so a small raise is as easy to hit as
// a big one: between two stops the amount runs evenly from one to the other. at: 0 to 1.
export function atOf(stops, v) {
  const last = stops.length - 1;
  if (!last) return 0;
  let i = stops.findIndex((s, j) => j < last && v <= stops[j + 1].v);
  if (i < 0) i = last - 1;
  const a = stops[i].v,
    b = stops[i + 1].v;
  return (i + Math.min(1, Math.max(0, (v - a) / (b - a)))) / last;
}
const STEPS = [1, 5, 10, 25, 50, 100, 250, 500, 1000];
export function amountAt(stops, at) {
  const last = stops.length - 1;
  if (!last) return stops[0].v;
  const x = Math.min(1, Math.max(0, at)) * last,
    near = Math.round(x);
  if (Math.abs(x - near) < 0.045) return stops[near].v; // holds at a stop
  const i = Math.min(last - 1, Math.floor(x)),
    a = stops[i].v,
    b = stops[i + 1].v;
  // whole steps a chip can pay, about forty between two stops
  const step = STEPS.findLast(s => s <= Math.max(STEP, (b - a) / 40)),
    v = Math.round((a + (b - a) * (x - i)) / step) * step;
  return Math.min(b, Math.max(a, v));
}

// ---- sending it ----
export async function act(type, to = 0, chips = null) {
  if (!myTurn()) return;
  if (M.host) {
    setPUSH(Z());
    doAction(S.seats[mySeat()], type, to, chips);
    proceed();
    return;
  }
  if (SUBMITTED === S.turn) return;
  const turn = S.turn,
    hand = S.hand;
  setSUBMITTED(turn);
  setFLASH('');
  preview(type, to, chips);
  // sent before anything is redrawn: the seat doc's own echo (net.js) redraws the page as soon as it has gone
  try {
    await myRef.update({ act: { hand, turn, type, to, chips } });
    setPUSH(Z());
  } catch (e) {
    setSUBMITTED(-1);
    setFLASH(tr('提交失败，请重试'));
    view.render();
  }
}
// The table is the server's, a network round trip away: your own action is shown at once on this page's copy,
// and the server's copy replaces it a moment later (the same, plus whoever acts next). Buy-ins and cash-outs
// waiting for the hand to end are left to the server, and this copy may come without the log.
function preview(type, to, chips) {
  const p = S.seats[mySeat()],
    money = { moneyWait: p.moneyWait, qBuy: p.qBuy, qCash: p.qCash },
    log = S.log;
  Object.assign(p, { moneyWait: 0, qBuy: 0, qCash: 0 });
  if (!log) S.log = [];
  try {
    doAction(p, type, to, chips);
    S.actor = -1;
    S.deadline = 0;
  } catch (e) {
    /* the server's answer shows it anyway */
  }
  Object.assign(p, money);
  if (!log) delete S.log;
}
// The answer to a question of the table's; `turn` is what the question is known by.
async function answer(type, n, turn) {
  const { hand } = S;
  setVOTED({ hand, turn, n });
  try {
    await myRef.update({ act: { type, n, hand, turn } });
  } catch (e) {
    setVOTED(null);
    setFLASH(tr('提交失败，请重试'));
    view.render();
  }
}
export const answered = turn => (VOTED && VOTED.hand === S.hand && VOTED.turn === turn ? VOTED.n : null);
export function vote(n) {
  const m = mySeat(),
    R = S && S.runout;
  if (m < 0 || !R || R.stage !== 'vote' || !R.voters.includes(m) || R.votes[m]) return;
  if (M.host) castVote(m, n);
  else answer('rit', n, R.turn);
}
// 抓位: whether you straddle in the next hand (engine.js)
export function straddle(yes) {
  const q = S?.ask;
  if (q?.key !== M.me || 'yes' in q || answered(q.turn) != null) return;
  if (M.host) castStraddle(mySeat(), yes);
  else answer('str', Number(yes), q.turn);
}
// ---- your money ----
// Real money, or a practice table's pretend money: a table without a cashier (a friends room off the database) has neither.
export const hasBank = () => !!S && (S.mode === 'bots' || !!S.realMoney);
// Cash a table can buy with: the database balance on the worker, in practice as much as there is for a day.
export const tableCash = () => (M.host ? START_CASH : (M.player && M.player.balance) || 0);
// 补满: what your stack lacks of a full buy-in, when you may make it up: before a round of the squid game, as the bots do,
// with enough money for it. 0 when you may not.
export function topUp() {
  const p = hasBank() && me();
  if (!p?.stack || !roundDue() || handLive() || S.closing || heldBack(p) || p.moneyReq) return 0;
  const lacks = BUY - p.stack;
  return lacks > 0 && lacks <= tableCash() ? lacks : 0;
}
// Buy in or cash out an exact amount, in whole buy-ins, or make a stack up to one. During a live hand it waits until the
// hand ends.
export async function adjustMoney(delta) {
  delta = Math.round(delta);
  if (!delta || (delta % BUY && delta !== topUp())) return;
  const m = mySeat();
  if (m < 0 || !hasBank()) return;
  const p = S.seats[m];
  if (delta < 0 && p.stack + delta < BUY) return;
  if (delta > 0 && delta > tableCash()) return;
  setFLASH('');
  if (!M.host) {
    serverMoney(delta);
    view.render();
    return;
  }
  if (lockedIn(p)) {
    p.moneyWait = (p.moneyWait || 0) + delta;
    commit();
    return;
  }
  if (settleAdjust(p, delta) && view.moneyDone) view.moneyDone(p, delta);
  commit();
  if (delta > 0) maybeStart();
}
// Sitting down from the lobby takes the first buy-in along: brought once, when your empty seat is there.
let FIRST = ''; // 'wanted', then 'asked' until it is there
export function bringChips(yes) {
  FIRST = yes ? 'wanted' : '';
}
// was the buy-in that has just gone through that one? Nobody needs to be told about it.
export function tookAlong() {
  const yes = FIRST === 'asked';
  FIRST = '';
  return yes;
}
export function runBuyIn() {
  const m = FIRST === 'wanted' && S && M.ready ? mySeat() : -1;
  if (m < 0) return;
  FIRST = 'asked';
  const p = S.seats[m];
  if (!p.stack && !heldBack(p) && !p.moneyReq && !S.closing) setTimeout(() => adjustMoney(BUY), 0);
}
let LOCAL_T = 0;
// 整理: change the stack into the usual mix (chips.js tidyTarget), at any time, also in the middle of a hand
export async function tidy() {
  const m = mySeat();
  if (m < 0 || !S) return;
  const p = S.seats[m];
  setPUSH(Z());
  setFLASH('');
  cancelAction();
  const t = tidied(p.chips);
  if (DV.every(d => t[d] === p.chips[d])) {
    view.renderHero();
    return;
  }
  if (M.host) {
    p.chips = t;
    commit();
    return;
  }
  try {
    LOCAL_T = Math.max(LOCAL_T, Number((MYDOC || {}).tidyN) || 0) + 1;
    await myRef.update({ tidyN: LOCAL_T });
  } catch (e) {
    setFLASH(tr('整理失败，请重试'));
  }
  view.render();
}
export let AUTO_TIDY = store.get('poker.autoTidy') === '1';
let TIDY_KEY = '';
export function toggleAutoTidy() {
  AUTO_TIDY = !AUTO_TIDY;
  store.set('poker.autoTidy', AUTO_TIDY ? '1' : '0');
  TIDY_KEY = '';
  view.renderHero();
}
// runs after each hero render; skipped while chips are picked or an action is being confirmed
export function autoTidy() {
  if (!AUTO_TIDY || !S) return;
  const m = mySeat();
  if (m < 0) return;
  const p = S.seats[m];
  if (!p.stack || csum(PUSH) || PENDING_ACTION || SIZER) return;
  const t = tidied(p.chips);
  if (DV.every(d => t[d] === p.chips[d])) {
    TIDY_KEY = '';
    return;
  }
  const key = `${SESSION}:${S.hand}:${DV.map(d => p.chips[d]).join(',')}`;
  if (key === TIDY_KEY) return;
  TIDY_KEY = key;
  if (M.host) {
    p.chips = t;
    commit();
    return;
  }
  LOCAL_T = Math.max(LOCAL_T, Number((MYDOC || {}).tidyN) || 0) + 1;
  myRef.update({ tidyN: LOCAL_T }).catch(() => {
    TIDY_KEY = '';
  });
}
