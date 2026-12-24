// The dealer: dealing, betting rounds, run-outs, showdown and payouts. Practice runs in the browser.
// A regular game and an online room both run here on the Verve server (M.host).
import {
  isTuring,
  streetOf,
  turingAnswer,
  turingAsync,
  turingDecide,
  turingHandOver,
  turingThink,
} from './turing.js';
import { best5, best7, cardCode, cardTxt, handName, randInt, shuffledDeck } from './cards.js';
import { UNIT, Z, addBought, cadd, giveFromPot, ownChips } from './chips.js';
import {
  ACT_MS,
  BETTING,
  BOT,
  BOT_PLAYERS,
  BOT_STYLE,
  BUY,
  CARD_MS,
  FLOP_MS,
  NEXT_MS,
  ONLINE_MAX,
  STREET_CN,
  dealTime,
} from './config.js';
import { commit, inLine, syncDoc } from './online.js';
import { BB, SB } from './settings.js';
import { DECK, GEN, H, M, S, SEATDOCS, SPEED, TT, setDECK, setGEN, setH, setS, setTT } from './state.js';
import { PLAYERS, ROUNDS, payFines, roundDue, squidDeal, squidHandOver } from './squid.js';
import { loadMyStats, recordStats } from './stats.js';
import {
  N,
  allInBet,
  applyMoney,
  bookKey,
  canAct,
  canRaise,
  cashOutStack,
  chipMove,
  eligibleCount,
  endLater,
  freshBot,
  freshHuman,
  handFields,
  handLive,
  heroReady,
  isAway,
  isKicked,
  isRemote,
  later,
  live,
  log,
  needToStart,
  nextSeat,
  potTotal,
  put,
  raiseTo,
  rebuy,
  who,
} from './table.js';
import { botSay } from './talk.js';
import { buildPots } from './pots.js';
import { fmt } from './util.js';

// how long everyone is on the way to a new seat, and how much longer than a pot a squid round takes to pay out
const DRAW_MS = 2600,
  SETTLE_MS = 4000;
// Between two hands somebody came or went, or bought chips
export function maybeStart() {
  if (!S || !M.host || STARTING || handLive()) return;
  const next = straddler();
  if (S.ask && S.ask.key !== next) {
    S.ask = null; // it is not up to them any more
    commit();
  }
  if (S.street === 'done') {
    // Asked as soon as it is clear who. A table of bots waits for you; friends do not, so with little time left the
    // question comes with the deal.
    if (next && !S.ask && (S.mode === 'bots' || S.nextAt - Date.now() >= THINK_MS)) {
      ask(next);
      commit();
    }
    return;
  }
  if (!S.ask && heroReady() && eligibleCount() >= needToStart())
    later(startHand, S.drawn ? Math.max(0, S.drawn + DRAW_MS - Date.now()) : 1200);
}

function baseTable(mode) {
  return {
    v: 6,
    mode,
    stakes: { sb: SB, bb: BB },
    rules: {}, // squid: the squid game (squid.js); straddle: whoever comes after the big blind may straddle (below)
    squid: null,
    ask: null, // who is being asked whether they straddle (ask)
    drawn: 0, // when new seats were drawn (drawSeats), while everyone is on the way to theirs
    raises: 0,
    potChips: Z(),
    board2: null,
    runout: null,
    hand: 0,
    started: false,
    street: 'idle',
    dealer: -1,
    dealerKey: null,
    sbPos: -1,
    bbPos: -1,
    strPos: -1,
    board: [],
    currentBet: 0,
    minRaise: BB,
    fullRaiseId: 0,
    actor: -1,
    turn: ((S && S.turn) || 0) + 1,
    deadline: 0,
    nextAt: 0,
    updated: 0,
    msg: [],
    log: [],
    pending: [],
    book: {},
    ledger: [],
    ownerUid: M.mode === 'online' ? M.uid : null,
    room: M.room,
    names: {},
    faces: {},
    seats: [],
  };
}
export function newBotsTable() {
  setS(baseTable('bots'));
  S.seats.push(freshHuman('local'));
  for (let i = 1; i < 7; i++) S.seats.push(freshBot(i));
  const mine = loadMyStats();
  if (mine) S.stats = { local: mine };
}
// 单挑 (heads-up practice): you and Turing, who plays the strategy it was trained to here (turing.js)
export function newHuTable() {
  setS(baseTable('bots'));
  S.hu = true;
  S.seats.push(freshHuman('local'));
  S.seats.push(freshBot(BOT_PLAYERS.findIndex(b => b.id === BOT.TURING) + 1));
  const mine = loadMyStats();
  if (mine) S.stats = { local: mine };
}
export function newOnlineTable() {
  setS(baseTable('online'));
}
export function applySeatChanges() {
  // online only; never during a live hand
  if (S.mode !== 'online') return false;
  let changed = false;
  const before = S.seats.slice();
  const keep = [];
  S.seats.forEach(p => {
    if (p.leaving) {
      cashOutStack(p, true);
      // what they had bought was counted for this seat: a next one starts with what is paid for it
      const d = SEATDOCS[p.uid];
      if (d) d.buyN = d.cashN = 0;
      log(`${who(p)} 离座`);
      changed = true;
    } else keep.push(p);
  });
  S.seats = keep;
  const pend = inLine();
  for (const u of pend) {
    if (S.seats.length >= ONLINE_MAX) break;
    const p = freshHuman(u);
    S.seats.push(p);
    syncDoc(p);
    log(`${who(p)} 入座`);
    changed = true;
  }
  S.pending = pend.filter(u => !S.seats.some(p => p.uid === u));
  if (changed) {
    if (H.length)
      setH(
        S.seats.map(p => {
          const k = before.indexOf(p);
          return k >= 0 && H[k] ? H[k] : [];
        }),
      );
    const di = S.dealerKey ? S.seats.findIndex(p => bookKey(p) === S.dealerKey) : -1;
    // the dealer left: the button passes to whoever sat next, now at this index (startHandInner)
    S.dealer = di < 0 && S.dealer >= 0 ? before.slice(0, S.dealer).filter(p => keep.includes(p)).length : di;
    S.sbPos = S.bbPos = S.strPos = -1;
    S.actor = -1;
    if (S.seats.length < 2) {
      S.started = false;
      S.squid = null;
    }
  }
  return changed;
}
export let STARTING = false;
export async function startHand() {
  // a closing table (23:55 Eastern, DATABASE.md "The day") deals no more hands
  if (STARTING || !S || S.closing) return;
  STARTING = true;
  try {
    await startHandInner();
  } finally {
    STARTING = false;
  }
}
// 重置 at a practice table: every bot back to one buy-in. What it had over or under goes into the ledger (a 重置
// row), so the books still balance and each bot's 盈亏 stays true. Your own stack and everyone's stats stay.
// Between hands at once, otherwise when the hand is over.
export function requestBotReset() {
  if (!S || S.mode !== 'bots' || !M.host || M.solo) return;
  if (handLive()) S.resetBots = true;
  else resetBots();
  commit();
}
function resetBots() {
  for (const p of S.seats) {
    if (p.kind !== 'bot') continue;
    const k = bookKey(p),
      over = p.stack - BUY,
      b = S.book[k] || (S.book[k] = { in: 0, out: 0 });
    if (over) {
      b.out += over;
      S.ledger.unshift({ t: Date.now(), k, kind: 'reset', amt: over });
    } // taken off (or put back on)
    p.stack = 0;
    p.chips = Z();
    addBought(p, BUY);
  }
  if (S.ledger.length > 300) S.ledger.length = 300;
  S.resetBots = false;
  log(`机器人重置为 ${fmt(BUY)}`, 'h');
}
// A new round of the squid game: every bot is back to a full buy-in, or whoever lost the last one could not stay in for
// the squids of this one.
function fillBots() {
  const short = S.seats.filter(p => p.kind === 'bot' && p.stack < BUY);
  for (const p of short) rebuy(p, BUY - p.stack, true);
  if (short.length) log(`机器人补满到 ${fmt(BUY)}`, 'h');
}
// ---- 抓位, the straddle ----
// Where it is on, whoever comes after the big blind may put in twice that before the cards are dealt. They then act last
// before the flop, and everyone else has to match it. It takes three players. A bot makes up its mind as the hand starts
// (config.js); a person is asked, S.ask: key: who; turn: to know the answer by; yes: the answer, once it is there.
// They are asked while the last hand is still on the table, or else, before a first hand or when it has become someone
// else's choice, just before the deal, which then waits for them: among friends for so long, and no answer is a no; at a
// table of bots, where nobody else is kept waiting, until they have said.
const plays = p => (p.stack > 0 || p.kind === 'bot') && !(S.mode === 'bots' && p.leaving) && !isAway(p);
const newSeatsDue = () =>
  S.squid?.over && S.squid.round === ROUNDS && S.seats.filter(plays).length >= PLAYERS;
// The button, the blinds and who may straddle (-1: nobody) in the next hand. It stays the same until a hand is dealt, so
// that whoever is asked before it is the one it comes to.
function places() {
  const P = S.seats,
    after = i => nextSeat(i, plays),
    n = P.filter(plays).length;
  let was = S.dealerKey ? P.findIndex(p => bookKey(p) === S.dealerKey) : -1;
  if (was < 0 && S.dealer >= 0) was = Math.min(S.dealer, P.length) - 1; // they left: see applySeatChanges
  const dealer = after(was),
    sb = n === 2 ? dealer : after(dealer),
    bb = after(sb),
    up = after(bb);
  return { dealer, sb, bb, up: S.rules?.straddle && n > 2 && P[up].stack >= 2 * BB ? up : -1 };
}
// the person to ask about the next hand (their bookKey), or null
function straddler() {
  const p = S.closing || newSeatsDue() ? null : S.seats[places().up];
  return p?.kind === 'human' ? bookKey(p) : null;
}
const THINK_MS = 5000;
function ask(key) {
  S.ask = { key, turn: ++S.turn };
}
// Seat i's answer. With nobody but bots to wait for, and where the deal waits for it, the hand follows at once; friends
// see the last one out.
export function castStraddle(i, yes) {
  const q = S?.ask,
    p = S?.seats[i];
  if (!q || 'yes' in q || !p || bookKey(p) !== q.key) return;
  q.yes = !!yes;
  if (S.mode === 'bots' || S.street === 'idle') startHand();
  else commit();
}
export function checkStraddle() {
  const q = S?.ask,
    act = q && SEATDOCS[q.key]?.act;
  if (act?.type === 'str' && act.hand === S.hand && act.turn === q.turn)
    castStraddle(
      S.seats.findIndex(p => bookKey(p) === q.key),
      act.n === 1,
    );
}
const SHORT = 20; // big blinds: a bot with less keeps them
const botStraddles = p => p.stack >= SHORT * BB && Math.random() < (BOT_STYLE[p.id]?.straddle || 0);

async function startHandInner() {
  setGEN(GEN + 1);
  clearTimeout(TT);
  S.street = 'idle';
  S.actor = -1;
  S.deadline = 0;
  S.nextAt = 0;
  S.drawn = 0;
  if (S.resetBots) resetBots();
  applySeatChanges();
  const P = S.seats;
  P.forEach(p => {
    Object.assign(p, handFields());
    applyMoney(p);
    if (p.kind === 'bot' && p.stack === 0) rebuy(p); // at once
    ownChips(p.chips);
  });
  if (roundDue()) fillBots();
  const elig = P.map((p, i) => i).filter(i => plays(P[i]));
  S.board = [];
  S.board2 = null;
  S.runout = null;
  S.pfOpen = true;
  S.pfAgg = -1;
  S.curAgg = -1;
  S.prevAgg = -1;
  S.potChips = Z();
  S.msg = [];
  P.forEach(p => {
    p.inHand = plays(p);
    if (!p.stack && p.kind === 'human') p.last = '未买入';
  });
  if (!heroReady() || elig.length < needToStart()) {
    S.sbPos = S.bbPos = S.strPos = -1;
    S.ask = null;
    commit();
    return;
  }
  if (newSeatsDue()) return drawSeats();
  if (!S.dealerKey) {
    // the first hand, or the first in new seats: the button is drawn, as if for the hand before
    S.dealer = elig[randInt(elig.length)];
    S.dealerKey = bookKey(P[S.dealer]);
  }
  const at = places(),
    next = P[at.up];
  if (next?.kind === 'human' && S.ask?.key !== bookKey(next)) {
    ask(bookKey(next));
    if (S.mode === 'online') {
      S.nextAt = Date.now() + NEXT_MS;
      later(startHand, NEXT_MS);
    }
    commit();
    return;
  }
  const straddle = !!next && (next.kind === 'bot' ? botStraddles(next) : !!S.ask.yes);
  S.ask = null;
  S.started = true;
  S.hand++;
  S.dealer = at.dealer;
  S.dealerKey = bookKey(P[S.dealer]);
  const n = P.length;
  setDECK(shuffledDeck());
  setH(P.map(() => []));
  for (let r = 0; r < 2; r++)
    for (let k = 1; k <= n; k++) {
      const i = (S.dealer + k) % n;
      if (P[i].inHand) H[i].push(DECK.pop());
    }
  S.sbPos = at.sb;
  S.bbPos = at.bb;
  S.strPos = straddle ? at.up : -1;
  const sbp = P[S.sbPos],
    bbp = P[S.bbPos];
  chipMove('sb', sbp, put(sbp, SB));
  sbp.last = `小盲 ${fmt(sbp.bet)}`;
  chipMove('bb', bbp, put(bbp, BB));
  bbp.last = `大盲 ${fmt(bbp.bet)}`;
  const open = straddle ? 2 * BB : BB;
  if (straddle) {
    chipMove('straddle', next, put(next, open));
    next.last = `抓位 ${fmt(open)}`;
  }
  if (S.hu) {
    S.acts = [];
    S.hstart = P.map(p => p.stack + p.total);
  } // Turing's view of the hand (turing.js)
  S.currentBet = S.minRaise = open;
  S.fullRaiseId = 0;
  S.raises = 1;
  S.street = 'dealing';
  S.actor = straddle ? S.strPos : S.bbPos;
  log(`第 ${S.hand} 手 · ${elig.length} 人 · 庄位 ${who(P[S.dealer])}`, 'h');
  squidDeal();
  S.street = 'preflop';
  S.animUntil = Date.now() + dealTime(elig.length);
  proceed();
}
// After two rounds of the squid game everyone draws a new seat, and the button is drawn too. The hand follows when they
// have sat down.
function drawSeats() {
  const P = S.seats;
  for (let i = P.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [P[i], P[j]] = [P[j], P[i]];
  }
  for (const p of P) p.say = null; // it would be at the new seat before them
  setH([]);
  S.dealer = S.sbPos = S.bbPos = S.strPos = -1;
  S.dealerKey = S.squid = null;
  S.drawn = Date.now();
  log('重新抽座位', 'h');
  later(startHand, DRAW_MS);
  commit();
}
function roundComplete() {
  const ca = S.seats.filter(canAct);
  if (ca.length === 0) return true;
  // the last one who can act matches what was really put in, not a big blind its player could not pay
  if (ca.length === 1) return ca[0].bet >= Math.max(...S.seats.filter(p => p !== ca[0]).map(p => p.bet));
  return ca.every(p => p.acted && p.bet === S.currentBet);
}
// A player who stands up is folded at once. The stack still in front of them is returned.
// Chips already in the pot stay there. The last player still in the hand is paid before leaving.
export function releaseLeaver(p) {
  if (!p || !p.leaving) return false;
  if (!(p.stack > 0)) cashOutStack(p, true);
  if (!handLive()) {
    applySeatChanges();
    return false;
  }
  if (!p.inHand || p.folded) {
    if (S.mode !== 'bots') cashOutStack(p);
    return false;
  }
  if (live().length === 1 && live()[0] === p) {
    winByFold();
    return true;
  }
  const running = S.runout && (S.runout.stage === 'vote' || S.runout.stage === 'deal');
  const onTurn =
    !running &&
    BETTING.includes(S.street) &&
    S.seats[S.actor] === p &&
    canAct(p) &&
    (!p.acted || p.bet < S.currentBet);
  if (onTurn) {
    clearTimeout(TT);
    doAction(p, 'fold');
    if (S.mode !== 'bots') cashOutStack(p);
    proceed();
    return true;
  }
  // removed by the owner: folded when a decision is next due from them. Until then the hand is still theirs to win,
  // or the owner could take a pot by removing the other player
  if (isKicked(p.uid)) return false;
  p.folded = true;
  p.last = '弃牌';
  (p.hist = p.hist || []).push({ s: S.board.length, t: 'fold', r: S.raises || 0, b: p.bet });
  log(`${who(p)} 弃牌`);
  if (S.mode !== 'bots') cashOutStack(p);
  if (live().length <= 1) {
    winByFold();
    return true;
  }
  if (running) {
    const i = S.seats.indexOf(p);
    S.runout.voters = (S.runout.voters || []).filter(v => v !== i);
    if (S.runout.stage === 'vote') checkVotes();
  }
  return false;
}
export function proceed() {
  if (live().length === 1) return winByFold();
  // Round over: nobody acts until the next street is dealt (otherwise the last player's buttons
  // come back for that pause and a second tap would act again).
  if (roundComplete()) {
    S.actor = -1;
    S.deadline = 0;
    commit();
    return endLater(needRunout() ? 500 : Math.max(300, SPEED * 0.7));
  }
  const n = N();
  let i = S.actor,
    found = -1;
  for (let k = 0; k < n; k++) {
    i = (i + 1) % n;
    const p = S.seats[i];
    if (canAct(p) && (!p.acted || p.bet < S.currentBet)) {
      found = i;
      break;
    }
  }
  if (found < 0) {
    S.actor = -1;
    commit();
    return endLater(300);
  }
  S.actor = found;
  S.turn++;
  S.deadline = 0;
  const p = S.seats[found];
  if (isRemote(p)) {
    if (p.leaving) {
      doAction(p, 'fold');
      if (S.mode !== 'bots') cashOutStack(p);
      return proceed();
    }
    thinkFor(isAway(p) && p.gone ? GONE_MS : ACT_MS);
    armTimer();
  } else if (p.kind === 'human' && p.leaving) {
    doAction(p, 'fold');
    if (S.mode !== 'bots') cashOutStack(p);
    return proceed();
  } else if (p.kind === 'human') thinkFor(ACT_MS);
  const botWait = p.kind === 'bot' ? botDelay() : 0;
  if (p.kind === 'bot') thinkFor(ACT_MS);
  commit();
  if (p.kind === 'bot') {
    if (S.hu && isTuring(p)) turingThink(p, found);
    later(() => botTurn(found), botWait);
  } else if (isRemote(p)) checkRemoteAct();
}
// bots think for SPEED, and never before the cards just dealt have finished flying in
const botDelay = () => Math.max(SPEED, (S.animUntil || 0) - Date.now());
export function resumeTurn() {
  // a table saved before its stakes had chips of their own
  for (const c of [S.potChips, S.squid?.pool, ...S.seats.flatMap(p => [p.chips, p.betChips])])
    if (c) ownChips(c);
  // a bot table waits at 下一手 for the player; only an online room deals the next hand by itself
  if (S.street === 'done' && S.mode === 'bots') {
    S.nextAt = 0;
    S.deadline = 0;
    commit();
    return;
  }
  if (S.street === 'done') {
    later(startHand, Math.max(800, (S.nextAt || Date.now()) - Date.now()));
    if (!S.nextAt) S.nextAt = Date.now() + 800;
    commit();
    return;
  }
  if (S.street === 'idle') {
    applySeatChanges();
    commit();
    // a friend who was being asked about the straddle has the rest of their time
    if (S.ask && S.mode === 'online') later(startHand, Math.max(1000, S.nextAt - Date.now()));
    maybeStart();
    return;
  }
  if (S.runout && S.runout.stage === 'vote' && H.some(h => h && h.length)) {
    commit();
    checkVotes();
    armRunout(Math.max(1000, (S.runout.deadline || 0) - Date.now()));
    return;
  }
  if (S.runout && S.runout.stage === 'deal' && H.some(h => h && h.length)) {
    commit();
    later(runoutStep, 900);
    return;
  }
  if (!BETTING.includes(S.street) || !H.some(h => h && h.length)) return startHand();
  if (live().length === 1) return winByFold();
  if (roundComplete()) {
    S.actor = -1;
    commit();
    return endLater(500);
  }
  const p = S.seats[S.actor];
  if (!p || !(canAct(p) && (!p.acted || p.bet < S.currentBet))) return proceed();
  if (isRemote(p)) {
    if (p.leaving) {
      doAction(p, 'fold');
      if (S.mode !== 'bots') cashOutStack(p);
      return proceed();
    }
    if (!S.deadline || S.deadline < Date.now() + 5000) thinkFor(ACT_MS / 2);
    else if (!S.actMs) S.actMs = ACT_MS;
    armTimer();
    commit();
    checkRemoteAct();
    return;
  }
  if (p.kind === 'human') {
    if (!S.deadline || S.deadline < Date.now() + 5000) thinkFor(ACT_MS);
    else if (!S.actMs) S.actMs = ACT_MS;
  }
  if (p.kind === 'bot') thinkFor(ACT_MS);
  commit();
  if (p.kind === 'bot') later(() => botTurn(S.actor), SPEED);
}
// the bar is always a 45s clock; ms is how much of it is left (bots still act on their own pace)
function thinkFor(ms) {
  S.actMs = ACT_MS;
  S.deadline = Date.now() + ms;
}
// An away player (table.js isAway) gets one whole clock in case they are on their way back. Once it has run out
// (gone) the rest of the hand passes them by at once, so the others don't wait 45 seconds on every street.
const GONE_MS = 1500;
export function welcomeBack(p) {
  if (!p.gone) return;
  p.gone = false;
  if (!BETTING.includes(S.street) || S.seats[S.actor] !== p || !canAct(p)) return;
  thinkFor(ACT_MS);
  armTimer();
}
function armRunout(ms) {
  clearTimeout(RT);
  RT = setTimeout(() => {
    if (S && S.runout && S.runout.stage === 'vote') decideRunout();
  }, ms);
}
function armTimer() {
  clearTimeout(TT);
  const turn = S.turn;
  setTT(
    setTimeout(
      () => {
        if (!S || S.turn !== turn || !BETTING.includes(S.street)) return;
        const p = S.seats[S.actor];
        if (!isRemote(p)) return;
        p.gone = isAway(p);
        doAction(p, S.currentBet > p.bet ? 'fold' : 'check');
        p.last += '（超时）';
        proceed();
      },
      Math.max(0, S.deadline - Date.now()),
    ),
  );
}
export function checkRemoteAct() {
  if (!S || !BETTING.includes(S.street)) return;
  const p = S.seats[S.actor];
  if (!p || !isRemote(p)) return;
  const d = SEATDOCS[p.uid];
  if (d && d.act && d.act.turn === S.turn && d.act.hand === S.hand) {
    clearTimeout(TT);
    doAction(p, String(d.act.type), Number(d.act.to) || 0, d.act.chips || null);
    proceed();
  }
}
// the cutoff (the seat before the button, when it is not a blind), the button, and the small blind
function stealSeat(i) {
  if (i === S.dealer || i === S.sbPos) return true;
  const n = S.seats.length;
  for (let k = 1; k < n; k++) {
    const j = (S.dealer - k + n) % n;
    if (S.seats[j].inHand) return j === i && j !== S.sbPos && j !== S.bbPos;
  }
  return false;
}
export function doAction(p, type, to, picked) {
  if (!['fold', 'check', 'call', 'raise'].includes(type)) type = 'check';
  const toCall = Math.max(0, S.currentBet - p.bet),
    before = S.currentBet;
  if (type === 'check' && toCall > 0) type = 'fold';
  if (type === 'raise' && !canRaise(p)) type = 'call';
  if (type === 'call' && toCall === 0) type = 'check';
  if (S.street === 'preflop') {
    // a steal spot: cutoff, button or small blind, first to put money in. A raise there is a steal; a raise
    // over exactly one opening raise is a 3-bet.
    if (S.pfOpen && !p.hist.some(h => h.s === 0) && stealSeat(S.seats.indexOf(p))) {
      p.so = true;
      if (type === 'raise') p.st = true;
    }
    if (type === 'raise' && S.raises === 2) p.tb = true;
    if (type === 'raise' || type === 'call') S.pfOpen = false;
    if (type === 'raise') {
      p.vp = p.pr = true;
      S.pfAgg = S.seats.indexOf(p);
    } else if (type === 'call') p.vp = true;
  } else {
    p.pa = (p.pa || 0) + 1;
    if (type === 'raise') p.pb = (p.pb || 0) + 1;
  } // postflop aggression, for the stats
  (p.hist = p.hist || []).push({ s: S.board.length, t: type, r: S.raises || 0, b: p.bet }); // what everyone can see this hand
  if (type === 'raise') S.curAgg = S.seats.indexOf(p); // last bettor/raiser of this street
  if (type === 'fold') {
    p.folded = true;
    p.last = '弃牌';
    applyMoney(p);
  } else if (type === 'check') {
    p.last = '过牌';
  } else if (type === 'call') {
    const a = put(p, toCall, picked);
    chipMove(p.allIn ? 'allin' : 'call', p, a);
    p.last = p.allIn ? `全下 ${fmt(p.bet)}` : `跟注 ${fmt(a)}`;
  } else {
    const prev = S.currentBet,
      a = put(p, raiseTo(p, to) - p.bet, picked);
    chipMove(p.allIn ? 'allin' : 'raise', p, a);
    const inc = p.bet - prev;
    if (inc >= S.minRaise) {
      S.minRaise = inc;
      S.fullRaiseId++;
    }
    if (p.bet > prev) S.raises = (S.raises || 0) + 1;
    S.currentBet = Math.max(prev, p.bet);
    S.seats.forEach(q => {
      if (q !== p && canAct(q) && q.bet < S.currentBet) q.acted = false;
    });
    const n = fmt(p.bet),
      up = p.bet > prev;
    // all in: the whole stack, or every chip the others can call
    if (allInBet(p)) p.last = `全下 ${n}${up && prev ? '（加注）' : ''}`;
    else p.last = up ? (prev ? `加注到 ${n}` : `下注 ${n}`) : `跟注 ${n}`;
  }
  p.hist[p.hist.length - 1].to = p.bet; // how much is in front of them now: a raise says what it is by its size
  p.acted = true;
  p.actedStreet = true;
  p.seenRaise = S.fullRaiseId;
  S.turn++;
  if (S.hu && S.acts)
    S.acts.push({
      k: S.seats.indexOf(p),
      s: streetOf(S.board),
      t: type === 'raise' && p.bet <= before ? 'call' : type,
      tot: p.total,
    });
  log(`${who(p)} ${p.last}`);
  botSay(
    p,
    p.allIn && type !== 'fold' ? 'allin' : type,
    type === 'fold' ? 0.18 : type === 'check' ? 0.12 : type === 'call' ? 0.2 : 0.45,
  );
}
// 00:05 Eastern: an overtime hand is called off. Every chip anyone put in goes back to them, and the hand
// counts for nothing: no stats, and on the server no games rows, only the chips going back.
export function cancelHand(msg) {
  setGEN(GEN + 1);
  clearTimeout(TT);
  clearTimeout(RT);
  collectBets();
  const pool = Object.assign(Z(), S.potChips);
  S.seats.forEach(p => {
    if (p.total > 0) {
      giveFromPot(p, p.total, pool);
      chipMove('void', p, p.total);
    }
    p.won = 0;
    p.win = false;
    p.total = 0;
    p.bet = 0;
  });
  S.potChips = Z();
  S.street = 'done';
  S.actor = -1;
  S.deadline = 0;
  S.nextAt = 0;
  if (S.runout) S.runout.stage = 'over';
  S.msg = [msg];
  log(msg, 'h');
  payFines();
  chipMove('cancelled', null, 0);
  commit();
}
function collectBets() {
  S.seats.forEach(p => {
    cadd(S.potChips, p.betChips);
    p.betChips = Z();
    p.bet = 0;
    p.acted = false;
    p.actedStreet = false;
    if (p.inHand && !p.folded && !p.allIn) p.last = '';
  });
  S.currentBet = 0;
  S.minRaise = BB;
  S.fullRaiseId++;
  S.raises = 0;
  S.prevAgg = S.curAgg ?? -1;
  S.curAgg = -1; // who led the street that just ended
}
function needRunout() {
  return S.board.length < 5 && live().length >= 2 && S.seats.filter(canAct).length <= 1;
}
export function endStreet() {
  collectBets();
  if (needRunout()) return startRunout();
  if (S.street === 'river') return showdown();
  DECK.pop();
  if (S.street === 'preflop') {
    S.board.push(DECK.pop(), DECK.pop(), DECK.pop());
    S.street = 'flop';
  } else if (S.street === 'flop') {
    S.board.push(DECK.pop());
    S.street = 'turn';
  } else {
    S.board.push(DECK.pop());
    S.street = 'river';
  }
  S.animUntil = Date.now() + (S.street === 'flop' ? FLOP_MS : CARD_MS);
  log(`${STREET_CN[S.street]}：${S.board.map(cardTxt).join(' ')}`, 'h');
  S.actor = S.dealer;
  proceed();
}
export let RT = null;
function botRunoutVote(p) {
  return !BOT_STYLE[p.id]?.once && Math.random() < 0.5 ? 2 : 1;
}
function startRunout() {
  S.seats.forEach((p, i) => {
    if (p.inHand && !p.folded) {
      p.shown = H[i].slice();
      p.handName = '';
    }
  });
  const voters = S.seats.map((p, i) => i).filter(i => S.seats[i].inHand && !S.seats[i].folded);
  S.turn++;
  S.runout = {
    stage: 'vote',
    turn: S.turn,
    votes: {},
    voters,
    deadline: Date.now() + 12000,
    times: 1,
    base: S.board.slice(),
  };
  log('全下亮牌，选择发一次或两次', 'h');
  voters.forEach(i => {
    if (S.seats[i].kind === 'bot') S.runout.votes[i] = botRunoutVote(S.seats[i]);
  });
  S.actor = -1;
  S.deadline = S.runout.deadline;
  commit();
  checkVotes();
  if (S.runout && S.runout.stage === 'vote') armRunout(12000);
}
export function castVote(i, n) {
  const R = S && S.runout;
  if (!R || R.stage !== 'vote' || !R.voters.includes(i) || R.votes[i]) return;
  R.votes[i] = n === 2 ? 2 : 1;
  commit();
  checkVotes();
}
export function checkVotes() {
  const R = S && S.runout;
  if (!R || R.stage !== 'vote') return;
  R.voters.forEach(i => {
    const p = S.seats[i];
    if (isRemote(p)) {
      const d = SEATDOCS[p.uid];
      if (d && d.act && d.act.type === 'rit' && d.act.hand === S.hand && d.act.turn === R.turn && !R.votes[i])
        R.votes[i] = Number(d.act.n) === 2 ? 2 : 1;
    }
  });
  if (R.voters.every(i => R.votes[i])) decideRunout();
}
function decideRunout() {
  const R = S.runout;
  clearTimeout(RT);
  R.times = R.voters.every(i => R.votes[i] === 2) ? 2 : 1;
  R.stage = 'deal';
  S.deadline = 0;
  log(R.times === 2 ? '全员同意，发两次' : '发一次', 'h');
  commit();
  later(runoutStep, 900);
}
function dealChunk(board) {
  DECK.pop();
  if (board.length === 0) board.push(DECK.pop(), DECK.pop(), DECK.pop());
  else board.push(DECK.pop());
}
function runoutStep() {
  const R = S.runout;
  if (!R || R.stage !== 'deal') return; // the hand ended meanwhile: somebody left
  if (S.board.length < 5) {
    dealChunk(S.board);
    S.street = S.board.length === 3 ? 'flop' : S.board.length === 4 ? 'turn' : 'river';
    log(`${R.times === 2 ? '第一次 ' : ''}${STREET_CN[S.street]}：${S.board.map(cardTxt).join(' ')}`, 'h');
  } else if (R.times === 2 && (!S.board2 || S.board2.length < 5)) {
    if (!S.board2) S.board2 = R.base.slice();
    dealChunk(S.board2);
    log(`第二次：${S.board2.map(cardTxt).join(' ')}`, 'h');
  } else return showdown();
  commit();
  later(runoutStep, 1300);
}
function winByFold() {
  collectBets();
  const w = live()[0],
    amt = potTotal();
  const back = Math.max(0, w.total - Math.max(0, ...S.seats.filter(p => p !== w).map(p => p.total)));
  chipMove('back', w, back);
  chipMove('won', w, amt - back);
  if (amt > back) {
    w.pots = [0];
    w.gw = amt - back;
    w.wh = 'NA,NA,NA,NA,NA';
  }
  w.stack += amt;
  w.won = (w.won || 0) + amt;
  cadd(w.chips, S.potChips);
  w.win = true;
  S.potChips = Z();
  botSay(w, 'win', 0.7);
  S.msg = [`${who(w)} 赢得 ${fmt(amt - back)}，其他玩家弃牌`]; // the bet nobody called was never at stake
  log(S.msg[0], 'w');
  finish(w.pots.length ? [w] : []);
}
// `amt` for n players, in chips of this table: the odd ones go to the first of them
function shares(amt, n) {
  const out = [];
  for (; n; n--) {
    out.push(n > 1 ? Math.min(amt, Math.ceil(amt / n / UNIT) * UNIT) : amt);
    amt -= out.at(-1);
  }
  return out;
}
export function showdown() {
  collectBets();
  const n = N(),
    boards = S.board2 ? [S.board, S.board2] : [S.board],
    scores = boards.map(() => []);
  S.seats.forEach((p, i) => {
    if (p.inHand && !p.folded) {
      p.shown = H[i].slice();
      p.sd = true;
      boards.forEach((b, k) => {
        scores[k][i] = best7(H[i].concat(b));
      });
      p.handName = boards.map((b, k) => handName(scores[k][i])).join(' / ');
      log(`${who(p)} 亮牌 ${p.shown.map(cardTxt).join(' ')} · ${p.handName}`);
    }
  });
  // of a pot with one player left in it, only what nobody matched goes back; the rest was won when the others folded
  const uncalled = pot => {
    const w = S.seats[pot.elig[0]];
    return Math.max(0, w.total - Math.max(...S.seats.filter(p => p !== w).map(p => p.total)));
  };
  const pots = buildPots(S.seats),
    named = pots.filter(x => x.elig.length > 1 || x.amount > uncalled(x)).length;
  const order = [];
  for (let k = 1; k <= n; k++) order.push((S.dealer + k) % n);
  let c = 0,
    first = []; // who won the main pot, on the first board if there are two
  const back = [],
    pool = Object.assign(Z(), S.potChips);
  pots.forEach(pot => {
    if (pot.elig.length === 1) {
      const w = S.seats[pot.elig[0]],
        free = uncalled(pot),
        won = pot.amount - free;
      giveFromPot(w, pot.amount, pool);
      if (free) {
        chipMove('back', w, free);
        back.push(`${who(w)} 收回未跟注的 ${fmt(free)}`);
      }
      if (won) {
        chipMove('won', w, won);
        w.win = true;
        w.pots.push(c);
        w.gw += won;
        S.msg.push(`${who(w)} 赢得边池${c++} ${fmt(won)}，其他玩家弃牌`);
      }
      return;
    }
    const label = named > 1 ? (c === 0 ? '主池' : `边池${c}`) : '底池',
      idx = c;
    c++;
    shares(pot.amount, boards.length).forEach((amt, k) => {
      const sc = scores[k],
        best = Math.max(...pot.elig.map(i => sc[i]));
      const ws = order.filter(i => pot.elig.includes(i) && sc[i] === best);
      if (!idx && !k) first = ws.map(i => S.seats[i]);
      shares(amt, ws.length).forEach((got, j) => {
        const w = S.seats[ws[j]];
        giveFromPot(w, got, pool);
        chipMove('won', w, got);
        w.win = true;
        if (!w.pots.includes(idx)) w.pots.push(idx);
        w.gw += got;
        w.wb[k] += got;
        if (ws.length > 1) w.chop = true;
      });
      S.msg.push(
        `${boards.length === 2 ? (k === 0 ? '第一次 · ' : '第二次 · ') : ''}${ws.map(i => who(S.seats[i])).join('、')} ${ws.length > 1 ? '平分' : '赢得'}${label} ${fmt(amt)} · ${handName(best)}`,
      );
    });
  });
  S.seats.forEach((p, i) => {
    if (p.pots.length) {
      const k = p.wb[1] > p.wb[0] ? 1 : 0;
      p.wh = best5(H[i].concat(boards[k])).map(cardCode).join(',');
    }
  });
  S.potChips = Z();
  S.msg.push(...back);
  S.seats.forEach(p => {
    if (p.win) botSay(p, 'win', 0.6);
    else if (p.inHand && !p.folded && p.stack === 0) botSay(p, 'bust', 0.9);
  });
  S.msg.forEach(m => log(m, 'w'));
  finish(first);
}
// won: who won the main pot, for the squid game
export function finish(won = []) {
  S.street = 'done';
  S.actor = -1;
  S.deadline = 0;
  clearTimeout(TT);
  clearTimeout(RT);
  if (S.runout) S.runout.stage = 'over';
  if (S.hu) turingHandOver();
  const settled = squidHandOver(won);
  chipMove('done', null, 0);
  recordStats();
  S.seats.forEach(p => {
    p.bet = 0;
    applyMoney(p);
  });
  if (S.mode === 'online') {
    applySeatChanges();
    const wait = NEXT_MS + (settled ? SETTLE_MS : 0);
    S.nextAt = Date.now() + wait;
    later(startHand, wait);
  } else S.nextAt = 0;
  const next = straddler();
  if (next) ask(next);
  commit();
}
// Who decides for the bots: bots.js, which hands itself over here once it is loaded. With what they learned it is a good
// part of the game's code, so the page fetches it only for a game it deals itself (js/modes.js); the server always has it.
let BRAIN = null;
export function setBrain(f) {
  BRAIN = f;
}
export const hasBrain = () => !!BRAIN;
function botTurn(i) {
  if (!BETTING.includes(S.street) || S.actor !== i) return;
  const p = S.seats[i];
  if (S.hu && isTuring(p) && turingAsync()) {
    // Turing's engine answers from its worker (turing.js); the table may have moved on by then
    const g = GEN,
      h = S.hand,
      t = S.turn;
    turingAnswer(p, i).then(a => {
      if (
        g !== GEN ||
        !S ||
        S.hand !== h ||
        S.turn !== t ||
        S.actor !== i ||
        S.seats[i] !== p ||
        !BETTING.includes(S.street)
      )
        return;
      const d = a || BRAIN(p, i);
      doAction(p, d.type, d.to);
      proceed();
    });
    return;
  }
  const d = (S.hu && isTuring(p) && turingDecide(p, i)) || BRAIN(p, i);
  doAction(p, d.type, d.to);
  proceed();
}
export function setSTARTING(v) {
  STARTING = v;
}
export function setRT(v) {
  RT = v;
}
