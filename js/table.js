// Read-mostly helpers over the table state S: seats, names, betting limits, the cashier.
import { UNIT, Z, addBought, layDown, payChips } from './chips.js';
import { BETTING, BOT_NAMES, BOT_PLAYERS, BUY, ONLINE_MIN, botIdOfTable, isBotId } from './config.js';
import { endStreet } from './engine.js';
import { squidLeaves } from './squid.js';
import { GEN, M, S, view } from './state.js';
import { esc, fmt } from './util.js';
import { tr } from './i18n.js';

export const N = () => S.seats.length;
export function later(fn, ms) {
  const g = GEN;
  setTimeout(() => {
    if (g === GEN && S) fn();
  }, ms);
}
export function endLater(ms) {
  const st = S.street,
    h = S.hand;
  later(() => {
    if (S.street === st && S.hand === h && BETTING.includes(st)) endStreet();
  }, ms);
}
export const canAct = p => p.inHand && !p.folded && !p.allIn;
export const live = () => S.seats.filter(p => p.inHand && !p.folded);
export const potTotal = () => (S ? S.seats.reduce((a, p) => a + p.total, 0) : 0);
export const isRemote = p => p.kind === 'human' && p.uid !== M.me;
export const who = p => (p.kind === 'bot' ? p.name : `@@${p.uid}@@`);
export const isKicked = u => !!(S && S.kicked && S.kicked[u]);
// the player's connection has dropped (server/room.js): the seat waits for them, but no hand is dealt to it
export const isAway = p => !!(S && S.away && p.uid && S.away[p.uid]);
export const bookKey = p => (p.kind === 'bot' ? p.id : p.uid);
// your own name as players holds it ('#' marks a used rename); 你 when there is no saved name
export function myName() {
  return (
    String((M.player && M.player.name) || '')
      .trim()
      .replace(/^#/, '') || tr('你')
  );
}
export function nameOfUid(uid) {
  if (uid === M.me) return myName();
  const n = S && S.names && S.names[uid];
  return n || (uid === S?.ownerUid ? tr('房主') : tr('玩家'));
}
export const nameOfKey = k => (isBotId(k) ? BOT_NAMES[k] : nameOfUid(k));
export const names = t => esc(t).replace(/@@([^@]+)@@/g, (_, u) => esc(nameOfUid(u)));
export function log(t, cls) {
  S.log.unshift({ t, cls: cls || '' });
  if (S.log.length > 80) S.log.length = 80;
}
export function handFields() {
  return {
    betChips: Z(),
    inHand: false,
    folded: false,
    allIn: false,
    bet: 0,
    total: 0,
    acted: false,
    actedStreet: false,
    seenRaise: -1,
    last: '',
    shown: null,
    handName: '',
    win: false,
    won: 0,
    vp: false,
    pr: false,
    hist: [],
    pa: 0,
    pb: 0,
    so: false,
    st: false,
    tb: false,
    sd: false,
    pots: [],
    gw: 0,
    chop: false,
    wh: '',
    wb: [0, 0],
    fine: 0,
    gone: false,
  };
} // so/st steal spot and steal, tb 3-bet, sd showdown, pots/gw/chop/wh what this seat won (games table), fine: what
// the squid game paid them (squid.js), or took, gone: engine.js
export function freshBot(i) {
  const id = BOT_PLAYERS[i - 1].id;
  return Object.assign(
    {
      kind: 'bot',
      uid: null,
      id,
      name: BOT_NAMES[id],
      stack: 0,
      chips: Z(),
      qBuy: 0,
      qCash: 0,
      seenB: 0,
      seenC: 0,
      leaving: false,
    },
    handFields(),
  );
}
export function freshHuman(uid) {
  return Object.assign(
    {
      kind: 'human',
      uid,
      stack: 0,
      chips: Z(),
      qBuy: 0,
      qCash: 0,
      seenB: 0,
      seenC: 0,
      seenT: 0,
      leaving: false,
    },
    handFields(),
  );
}
export function put(p, amt, picked) {
  amt = Math.max(0, Math.min(amt, p.stack));
  if (amt > 0) layDown(p, amt, picked);
  p.stack -= amt;
  p.bet += amt;
  p.total += amt;
  if (p.stack === 0) p.allIn = true;
  return amt;
}
// A raise needs someone who can still put in more than the current bet.
export function canRaise(p) {
  if (!canAct(p)) return false;
  if (p.stack <= S.currentBet - p.bet) return false;
  if (p.actedStreet && p.seenRaise === S.fullRaiseId) return false;
  return S.seats.some(q => q !== p && canAct(q) && q.bet + q.stack > S.currentBet);
}
// The most anyone else still in the hand can put in this round: chips beyond it could never be called, so a bet
// stops there. All in from the bigger stack is the other player's whole stack, not your own.
const coverTo = p =>
  S.seats.reduce((m, q) => (q !== p && q.inHand && !q.folded ? Math.max(m, q.bet + q.stack) : m), 0);
export const maxRaiseTo = p => Math.min(p.bet + p.stack, Math.max(S.currentBet, coverTo(p)));
export const minRaiseTo = p => Math.min(S.currentBet + S.minRaise, maxRaiseTo(p));
// what a raise to `to` comes to: no less than the least and no more than the most, in chips this table has
export function raiseTo(p, to) {
  const most = maxRaiseTo(p);
  return to >= most ? most : Math.min(most, Math.max(minRaiseTo(p), Math.round(to / UNIT) * UNIT || 0));
}
// the bet is everything that can be bet: the whole stack, or every chip the biggest other stack can call
export const allInBet = p => p.allIn || (p.bet > 0 && p.bet >= coverTo(p));
export function nextSeat(i, pred) {
  const n = N();
  for (let k = 1; k <= n; k++) {
    const j = (((i + k) % n) + n) % n;
    if (pred(S.seats[j])) return j;
  }
  return -1;
}
export const handLive = () => BETTING.includes(S.street) || S.street === 'dealing';
// still playing this hand: buy-ins, cash-outs and transfers wait; folded or sitting out, they run at once
export const lockedIn = p => handLive() && p.inHand && !p.folded;
export const needToStart = () => (S.mode === 'online' && !S.started ? ONLINE_MIN : 2);
export function netOf(k) {
  const b = S.book[k] || { in: 0, out: 0 };
  const p = S.seats.find(q => bookKey(q) === k);
  const onTable = p ? p.stack + (handLive() ? p.total : 0) : 0;
  return { in: b.in, out: b.out, onTable, net: onTable + b.out - b.in, seated: !!p };
}

// quiet: the log says it in other words
export function ledger(p, kind, amt, quiet = false) {
  const k = bookKey(p);
  const b = S.book[k] || (S.book[k] = { in: 0, out: 0 });
  if (kind === 'buy') b.in += amt;
  else b.out += amt;
  S.ledger.unshift({ t: Date.now(), k, kind, amt });
  if (S.ledger.length > 300) S.ledger.length = 300;
  if (!quiet)
    log(`${who(p)} ${kind === 'buy' ? '买入' : kind === 'cash' ? '取出' : '离桌带走'} ${fmt(amt)}`, 'h');
}
// Chips still in the stack go home. Chips already bet this hand stay in the pot.
let ON_CASHOUT = null;
export function setOnCashOut(f) {
  ON_CASHOUT = f;
}
// evenNothing: someone gets up with an empty stack. The server still has to hear it: players.table_chips says what they had
// before this hand.
export function cashOutStack(p, evenNothing = false) {
  applyMoney(p); // a buy-in held back while the hand runs goes home too
  squidLeaves(p);
  if (!(p.stack > 0)) {
    if (evenNothing && ON_CASHOUT && p.uid) ON_CASHOUT(p.uid, 0);
    return 0;
  }
  const amt = p.stack;
  ledger(p, 'leave', amt);
  p.stack = 0;
  p.chips = Z();
  if (ON_CASHOUT && p.uid) ON_CASHOUT(p.uid, amt);
  return amt;
}
// Every chip that moves in a hand, for the server to write to D1: bets into the pot, pots paid out,
// uncalled bets returned, the squid game's fines and who gets them, a bot's rebuy, and 'done' when the hand is over; an
// overtime hand called off at 00:05 sends 'void' (each bet going back) and then 'cancelled'. A fine paid between two
// hands ends with 'settled'. Unset in the browser.
let ON_CHIPS = null;
export function setOnChips(f) {
  ON_CHIPS = f;
}
export function chipMove(kind, p, amt) {
  if (ON_CHIPS && (amt > 0 || !p)) ON_CHIPS(kind, p, amt);
}
// a bot always has another buy-in, or what one lacks of it
export function rebuy(p, amt = BUY, quiet = false) {
  addBought(p, amt);
  ledger(p, 'buy', amt, quiet);
  chipMove('rebuy', p, amt);
}
// Add or remove an exact amount. An empty stack buys in as the usual mix, a top-up in large chips (chips.js addBought).
// What comes in has been paid for, however much it is; what goes out is a whole number of buy-ins and leaves one behind.
export function settleAdjust(p, delta) {
  delta = Math.round(delta);
  if (delta > 0) {
    addBought(p, delta);
    ledger(p, 'buy', delta);
    return true;
  }
  if (!delta || delta % BUY || p.stack + delta < BUY) return false;
  const amt = -delta;
  payChips(p, amt);
  p.stack -= amt;
  ledger(p, 'cash', amt);
  return true;
}
// bought, and held back until the hand is over
export const heldBack = p => p.qBuy > 0 || p.moneyWait > 0;
export function applyMoney(p) {
  if (lockedIn(p)) return false;
  let ch = false;
  if (p.moneyWait) {
    const d = p.moneyWait;
    p.moneyWait = 0;
    if (settleAdjust(p, d)) {
      ch = true;
      if (view.moneyDone) view.moneyDone(p, d);
    }
  }
  while (p.qBuy > 0) {
    p.qBuy--;
    addBought(p, BUY);
    ledger(p, 'buy', BUY);
    ch = true;
  }
  while (p.qCash > 0) {
    p.qCash--;
    if (p.stack >= BUY) {
      payChips(p, BUY);
      p.stack -= BUY;
      ledger(p, 'cash', BUY);
    }
    ch = true;
  }
  if (ch && p.stack > 0 && p.last === '未买入') p.last = '';
  return ch;
}
// Tables saved before bots had ids keep them by seat name ('Joe', book key 'bot:Joe'). Move them onto the id,
// and give every bot seat the current database name.
export function upgradeBots(T) {
  if (!T || !Array.isArray(T.seats)) return T;
  const key = k => (typeof k === 'string' && k.startsWith('bot:') ? botIdOfTable(k.slice(4)) || k : k);
  const rekey = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [key(k), v]));
  for (const p of T.seats)
    if (p.kind === 'bot') {
      if (!isBotId(p.id)) p.id = botIdOfTable(p.name);
      if (isBotId(p.id)) p.name = BOT_NAMES[p.id];
    }
  T.book = rekey(T.book) || {};
  if (T.stats) T.stats = rekey(T.stats);
  if (Array.isArray(T.ledger))
    T.ledger.forEach(r => {
      r.k = key(r.k);
    });
  T.dealerKey = key(T.dealerKey);
  return T;
}
export const heroReady = () =>
  S.mode !== 'bots' || S.seats.some(p => p.kind === 'human' && (p.stack > 0 || heldBack(p)) && !isAway(p));
export function eligibleCount() {
  return S.seats.filter(p => (p.kind === 'bot' || p.stack > 0 || heldBack(p)) && !isAway(p)).length;
}
export const mySeat = () => (S ? S.seats.findIndex(p => p.uid === M.me) : -1);
// the room's owner (房主): the browser running the game, or with the server, the player who opened it
export const isOwner = () => M.host || (!!M.server && !!S && S.ownerUid === M.me);
// my turn = I'm the actor and I still owe an action (guards the pause after a round closes)
export function myTurn() {
  const m = mySeat(),
    p = S.seats[m];
  return (
    m >= 0 && S.actor === m && BETTING.includes(S.street) && canAct(p) && (!p.acted || p.bet < S.currentBet)
  );
}
