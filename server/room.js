// One Durable Object per room. It runs the same game engine as the browser (js/engine.js) and is the
// only place the deck and everyone's hole cards live: each player receives the public table plus their
// own two cards. Players send their seat doc (join, actions, emoji, seat requests) and money requests,
// which the room checks against D1; the owner (房主) also sends commands (approve buy-ins, remove players, reset).
//
// Several rooms can share one isolate and the engine keeps its state in module variables, so every event
// runs inside room.run(): the room's state is swapped in, the engine runs, and the state is swapped back
// out, saved and pushed to the players. Timers created during a run fire back inside the same room.
import * as st from '../js/state.js';
import { M, setS, setH, setDECK, setSEATDOCS, setTT, setGEN, setSESSION, view } from '../js/state.js';
import * as eng from '../js/engine.js';
import {
  cancelHand,
  maybeStart,
  newBotsTable,
  newOnlineTable,
  resumeTurn,
  setSTARTING,
  setRT,
  startHand,
  welcomeBack,
} from '../js/engine.js';
import { approveBuy, commit, kick, reapplySeatDocs, unkick } from '../js/online.js';
import { PRESETS, adoptStake, buyOf, stakeOf, useStake, validStake } from '../js/settings.js';
import { setSPEED } from '../js/state.js';
import { leaveFine } from '../js/squid.js';
import { applyMoney, cashOutStack, ledger, setOnCashOut, setOnChips, upgradeBots } from '../js/table.js';
import { addBought, payChips } from '../js/chips.js';
import { BETTING, BOT_NAMES } from '../js/config.js';
import { getPlayer, identify } from './player.js';
import { seatWrite } from './seat.js';
import {
  BANK,
  balanceOf,
  cancelMove,
  completeBuy,
  completeCash,
  gameId,
  newMove,
  openMove,
  setTableChips,
  settleLeave,
  txId,
  writeChips,
} from './bank.js';
import '../js/bots.js'; // the bots' brain: hands itself to the engine
import { loadBotNames } from './bots.js';
import { gameStatements } from './games.js';
import { dayPhase, easternDay, nextDayMark, prevFlag } from '../js/util.js';
import { isDayOpen, stage } from './day.js';
import { publicFrames, tableFrame } from './frames.js';
import { counters, measured, report } from './metrics.js';
import { handRows } from '../js/stats.js';

let CURRENT = null;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
globalThis.setTimeout = (fn, ms, ...args) => {
  const room = CURRENT;
  return realSetTimeout(() => (room ? room.run(() => fn(...args)) : fn(...args)), ms);
};
view.render = () => {
  if (CURRENT) CURRENT.dirty = true;
}; // engine's commit() → push to players

// a room nobody has been connected to for this long can be created afresh under the same code
const EXPIRE = 12 * 3600e3;
// A dropped connection is not a player leaving: a phone hangs up whenever its screen locks or another app opens. The
// seat is marked away (S.away): a hand under way goes on by the clock, no new one is dealt to it, and in a friends
// room it is given up after this long. A regular table has nobody else waiting, so it just waits too.
export const AWAY_MS = 5 * 60e3;
// longer than any message a page sends
const MESSAGE_MAX = 4096;
const REMARK = {
  sb: 'Small blind.',
  bb: 'Big blind.',
  straddle: 'Straddle.',
  call: 'Call.',
  raise: 'Raise.',
  allin: 'All-in.',
  won: 'Pot won.',
  back: 'Uncalled bet returned.',
  void: 'Hand cancelled.',
  fine: 'Squid game fine.',
  prize: 'Squid game prize.',
};
const FROM_POT = new Set(['won', 'back', 'void', 'prize']);
const CANCELLED = '超时没打完，这手牌作废，下注已全额退回';
// a table can only be opened at one of the lobby's stakes
const stakesIn = url =>
  stakeOf(Number(url.searchParams.get('sb')), Number(url.searchParams.get('bb'))) || PRESETS[0];
// what else is played there (js/settings.js, RULES)
const rulesIn = url =>
  Object.fromEntries(['squid', 'straddle'].map(k => [k, url.searchParams.get(k) === '1']));
// A player has one regular table per stake, named by their id and the blinds: u3k9x0q2m7c1v8z5:2/5
export function soloCode(uid, url) {
  const p = stakesIn(url);
  return `${uid}:${p.sb}/${p.bb}`;
}
// The stakes a table plays at. A regular table's code names them; a room keeps what it was created with,
// and a table saved without valid stakes plays the lowest. The money checks and the engine both read S.stakes.
function stakesFor(code, S) {
  const m = /:(\d+)\/(\d+)$/.exec(code || ''),
    solo = m && stakeOf(+m[1], +m[2]);
  if (solo) return { sb: solo.sb, bb: solo.bb };
  const t = S && S.stakes;
  return t && validStake(t.sb, t.bb) ? { sb: t.sb, bb: t.bb } : { sb: PRESETS[0].sb, bb: PRESETS[0].bb };
}

const BOT_PLANS = ['bluffing', 'real', 'bl', 'bluffs', 'bh'];
// whether this page has 记录 open (sendTable); a socket without attachments (tests) keeps the flag on itself
function wantsRecords(ws) {
  try {
    const a = ws.deserializeAttachment ? ws.deserializeAttachment() : null;
    return !!((a && a.records) || ws.records);
  } catch (e) {
    return !!ws.records;
  }
}
const publicSeat = p => {
  if (p.kind !== 'bot') return p;
  const q = { ...p };
  for (const k of BOT_PLANS) delete q[k];
  return q;
};

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.metrics = counters();
    this.source = env?.DB;
    this.env = { LOBBY: env?.LOBBY, DB: measured(this.source, this.metrics) };
    this.door = Promise.resolve(); // whoever is being let in (fetch)
    this.fresh();
    // a page tests its connection with 'ping' (js/net.js); this answers without waking the room
    const Pair = globalThis.WebSocketRequestResponsePair;
    if (Pair && ctx.setWebSocketAutoResponse) ctx.setWebSocketAutoResponse(new Pair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get([
        'S',
        'H',
        'DECK',
        'SEATDOCS',
        'tokens',
        'code',
        'pw',
        'seen',
        'SPEED',
        'MONEY',
      ]);
      for (const [key, value] of saved) this.saved.set(key, JSON.stringify(value));
      if (saved.get('SPEED')) this.c.SPEED = saved.get('SPEED');
      const money = saved.get('MONEY');
      if (money) {
        this.moves = money.moves || {};
        this.owed = money.owed || [];
        for (const o of this.owed) o.ref ||= txId();
        this.retry = money.retry || null;
        this.scores = money.scores || {};
        this.staging = money.staging || [];
        this.held = money.held || {};
        this.chipQ = money.chipQ || [];
        this.hand = money.hand || null;
      }
      if (saved.get('S')) {
        if (this.real && saved.get('S').mode === 'bots')
          await loadBotNames(this.env.DB, this.source).catch(e => report('bots.error', {}));
        Object.assign(this.c, {
          S: upgradeBots(saved.get('S')),
          H: saved.get('H') || [],
          DECK: saved.get('DECK') || [],
          SEATDOCS: saved.get('SEATDOCS') || {},
        });
        this.tokens = saved.get('tokens') || {};
        this.code = saved.get('code') || '';
        this.pw = saved.get('pw') || '';
        this.seen = saved.get('seen') || 0;
        this.fixStakes();
        this.fixMoney();
        // woke up after an eviction: carry on where the hand was. A deploy hangs up on everybody without a word,
        // so whoever is not connected now is away until they are back.
        await this.run(() => {
          for (const uid of Object.keys(st.SEATDOCS)) if (!this.here(uid)) this.goAway(uid);
          return resumeTurn();
        });
      } else if (money && this.real) this.drain();
    });
  }

  // start this table over (a new owner, or a regular table on a new day): the table goes, money still owed stays
  async restart() {
    await this.waitForMoney();
    for (const [uid, amt] of Object.entries(this.held)) this.owed.push({ uid, amt, ref: txId() });
    this.held = {};
    for (const m of Object.values(this.moves)) m.left = true;
    this.hand = null;
    const pending = this.moneyState();
    this.fresh();
    Object.assign(this, pending);
    // Keep the outbox durable even if the new table never opens.
    await this.persist({
      S: null,
      MONEY: this.moneyState(),
      tokens: {},
      H: [],
      DECK: [],
      SEATDOCS: {},
      pw: '',
      code: '',
      seen: 0,
      SPEED: 650,
    });
    this.drain();
  }
  fresh() {
    this.saved = new Map();
    this.baselines = new WeakMap();
    this.retry = null;
    this.staging = [];
    this.scores = {};
    this.alarmAt = null;
    this.c = { S: null, H: [], DECK: [], SEATDOCS: {}, TT: null, GEN: 0, SESSION: 1, RT: null, SPEED: 650 };
    this.tokens = {};
    this.code = '';
    this.pw = ''; // SHA-256 of the room password (hashed in the browser); '' = no password
    this.seen = 0; // when somebody was last connected
    this.reported = '';
    this.moves = {}; // uid → the one pending buy-in or cash-out
    this.owed = []; // stacks taken home whose D1 write has not gone through yet
    this.held = {}; // uid → cash paid by an online player still waiting for a seat
    this.hand = null; // the hand under way: its game_id and the chip rows so far
    this.chipQ = []; // finished hands and bot rebuys whose D1 write has not gone through yet
    this.verified = {};
    this.moneyBusy = new Set();
    this.money = Promise.resolve();
  }
  fixStakes() {
    const S = this.c.S;
    if (!S) return;
    const t = stakesFor(this.code, S);
    if (!S.stakes || S.stakes.sb !== t.sb || S.stakes.bb !== t.bb) S.stakes = t;
  }
  // A room saved when what somebody had bought and did not have yet was a number of buy-ins, of 100 big blinds each: now it
  // is an amount.
  fixMoney() {
    const { S, SEATDOCS } = this.c;
    if (!this.real) return;
    for (const p of S.seats)
      if (p.qBuy) {
        p.moneyWait = (p.moneyWait || 0) + p.qBuy * buyOf(S.stakes);
        p.qBuy = 0;
      }
    for (const [uid, paid] of Object.entries(this.held))
      Object.assign((SEATDOCS[uid] ||= {}), { paid, buyN: 0 });
  }
  // with a database bound, chips are bought with real cash and the browser's buy counters are ignored
  get real() {
    return !!this.env.DB;
  }
  // this table's minimum buy-in; money requests are checked outside room.run(), where the engine's BUY is not this room's
  get buy() {
    const { S } = this.c;
    return buyOf(S?.stakes, S?.rules);
  }

  // ---- running engine code inside this room ----
  enter() {
    const c = this.c;
    Object.assign(M, {
      mode: (c.S && c.S.mode) || 'online',
      host: true,
      online: false,
      server: true,
      ready: true,
      me: '__server__',
      room: this.code,
      uid: c.S && c.S.ownerUid,
      keys: null,
    });
    setS(c.S);
    setH(c.H);
    setDECK(c.DECK);
    setSEATDOCS(c.SEATDOCS);
    setTT(c.TT);
    setGEN(c.GEN);
    setSESSION(c.SESSION);
    // STARTING is cleared in a microtask after startHand(), i.e. after leave(); on the server
    // dealing never awaits, so the lock never needs to outlive one event
    setSTARTING(false);
    setRT(c.RT);
    setSPEED(c.SPEED || 650);
    setOnCashOut(this.real ? (uid, amt) => this.takeHome(uid, amt) : null);
    setOnChips(this.real ? (kind, p, amt) => this.onChips(kind, p, amt) : null);
    if (c.S) {
      adoptStake();
      if (this.real) c.S.realMoney = true;
    }
  }
  leave() {
    Object.assign(this.c, {
      S: st.S,
      H: st.H,
      DECK: st.DECK,
      SEATDOCS: st.SEATDOCS,
      TT: st.TT,
      GEN: st.GEN,
      SESSION: st.SESSION,
      RT: eng.RT,
      SPEED: st.SPEED,
    });
    setOnCashOut(null);
    setOnChips(null);
  }
  run(fn) {
    if (CURRENT === this) return fn();
    CURRENT = this;
    this.enter();
    this.dirty = false;
    let out;
    const done = () => {
      this.leave();
      CURRENT = null;
      this.after();
    };
    try {
      out = fn();
    } catch (e) {
      done();
      throw e;
    }
    if (out && typeof out.then === 'function') return out.finally(done);
    done();
    return out;
  }
  // Compare serialized snapshots, not references: the engine mutates objects in place.
  // Group changed keys into one storage write so a stack and its outbox advance together.
  persist(values) {
    const changed = {},
      stamps = new Map();
    for (const [k, v] of Object.entries(values)) {
      const stamp = JSON.stringify(v);
      if (this.saved.get(k) === stamp) continue;
      changed[k] = v;
      stamps.set(k, stamp);
    }
    if (!stamps.size) return this.lastWrite;
    const writing = this.ctx.storage.put(changed);
    for (const [key, value] of stamps) this.saved.set(key, value);
    this.metrics.saves++;
    this.metrics.keys += stamps.size;
    this.lastWrite = writing;
    return writing;
  }
  saveMoney() {
    return this.persist({ MONEY: this.moneyState() });
  }
  after() {
    const c = this.c;
    if (!c.S) return;
    if (this.real) this.checkHeld();
    this.persist({
      S: c.S,
      H: c.H,
      DECK: c.DECK,
      SEATDOCS: c.SEATDOCS,
      tokens: this.tokens,
      code: this.code,
      SPEED: c.SPEED,
      MONEY: this.moneyState(),
    });
    if (this.dirty) this.broadcast();
    this.report();
    // someone away too long whose hand has just ended gives up the seat now (outside this run)
    if (this.overdue(Date.now()).length) Promise.resolve().then(() => this.giveUpSeats(Date.now()));
    if (this.real) {
      // a closing table whose hand has just ended closes now (outside this run)
      if (c.S.closing && !c.S.closed && !this.liveHand()) Promise.resolve().then(() => this.tick(Date.now()));
      this.drain();
    } else this.armAlarm(Date.now());
  }
  drain() {
    this.armAlarm(Date.now());
    if (this.retry) return;
    for (const uid of Object.keys(this.moves)) this.kickMoney(uid);
    if (this.owed.length) this.flushOwed();
    if (this.chipQ.length) this.flushChips();
    if (Object.keys(this.scores).length || this.staging.length) this.flushScores();
  }
  moneyState() {
    const { moves, owed, held, hand, chipQ, scores, staging, retry } = this;
    return { moves, owed, held, hand, chipQ, scores, staging, retry };
  }
  retryLater(task) {
    const now = Date.now();
    if (!this.retry) {
      this.attempt = Math.min((this.attempt || 0) + 1, 6);
      this.retry = { at: now + Math.min(30000, 1000 * 2 ** (this.attempt - 1)), attempt: this.attempt };
      this.metrics.retries++;
      report('settlement.retry', { task, attempt: this.attempt, delay: this.retry.at - now });
      this.saveMoney();
      this.armAlarm(now);
    }
  }
  // Cash paid by an online player still waiting for a seat: it becomes chips once seated, and goes back
  // to the bank balance if they leave or are removed first.
  checkHeld() {
    const S = this.c.S,
      docs = this.c.SEATDOCS;
    for (const uid of Object.keys(this.held)) {
      if (S && S.seats.some(p => p.uid === uid)) {
        delete this.held[uid];
        continue;
      }
      const d = docs[uid];
      if (S && S.mode === 'online' && d && d.join && !(S.kicked && S.kicked[uid])) continue;
      this.owed.push({ uid, amt: this.held[uid], ref: txId() });
      delete this.held[uid];
      delete this.scores[uid]; // a table_chips write still waiting for a retry
      if (d) d.paid = 0;
    }
  }

  // ---- real money ----
  queueMoney(fn) {
    this.money = this.money.then(fn).catch(() => this.retryLater('queue'));
    this.ctx.waitUntil?.(this.money);
    return this.money;
  }
  tell(uid, m) {
    for (const ws of this.open())
      if (this.ctx.getTags(ws)[0] === uid) {
        try {
          ws.send(JSON.stringify({ t: 'money', ...m }));
        } catch (e) {
          /* closed */
        }
      }
  }
  seatOf(uid) {
    return this.c.S ? this.c.S.seats.find(p => p.uid === uid) : null;
  }
  lockedIn(uid) {
    const S = this.c.S,
      p = this.seatOf(uid);
    return !!(S && p && p.inHand && !p.folded && (BETTING.includes(S.street) || S.street === 'dealing'));
  }
  // Chips off the table: down to a buy-in, or all of them. Not all by someone who then could get up without paying what
  // that costs (js/squid.js).
  canTake(p, amt) {
    const left = p ? p.stack - amt : -1;
    return left >= this.buy || (left === 0 && !leaveFine(p, this.c.S));
  }
  markMove(uid, delta) {
    this.run(() => {
      const p = st.S && st.S.seats.find(q => q.uid === uid);
      if (p && (p.moneyReq || 0) !== delta) {
        p.moneyReq = delta;
        commit();
      }
    });
  }
  // Check the amount, replace any earlier request, write both rows pending, then run it now or after the hand.
  requestMoney(uid, delta) {
    if (!this.real) return this.tell(uid, { ok: false, code: 'offline' });
    if (this.c.S && this.c.S.closed) return this.tell(uid, { ok: false, code: 'closing' });
    if (!Number.isInteger(delta) || !delta) return this.tell(uid, { ok: false, code: 'amount' });
    return this.queueMoney(async () => {
      const db = this.env.DB;
      // verified is memory only: a room woken from hibernation, or a name saved after connecting, checks again
      if (!this.verified[uid] && this.tokens[uid])
        this.verified[uid] = !!(await getPlayer(db, uid, this.tokens[uid]).catch(() => null));
      if (!this.verified[uid] || !this.c.S) return this.tell(uid, { ok: false, code: 'identity' });
      let balance;
      try {
        balance = await balanceOf(db, uid);
      } catch {
        return this.tell(uid, { ok: false, code: 'server' });
      }
      if (balance == null) return this.tell(uid, { ok: false, code: 'identity' });
      const p = this.seatOf(uid),
        stack = p ? p.stack : 0;
      // whole buy-ins, or what makes a stack up to one (js/actions.js topUp)
      if (delta % this.buy && !(stack > 0 && delta > 0 && stack + delta === this.buy))
        return this.tell(uid, { ok: false, code: 'amount', balance, stack });
      if (delta > 0 && balance < delta) return this.tell(uid, { ok: false, code: 'funds', balance, stack });
      if (delta < 0 && !this.canTake(p, -delta))
        return this.tell(uid, { ok: false, code: 'chips', balance, stack });
      const old = this.moves[uid];
      if (old?.reserved || old?.applying || old?.opening)
        return this.tell(uid, { ok: true, pending: true, balance });
      if (old) {
        await cancelMove(db, old, 'Replaced by a newer request.');
        delete this.moves[uid];
      }
      const move = newMove(uid, delta, Date.now());
      this.moves[uid] = { ...move, opening: true };
      this.markMove(uid, delta);
      this.tell(uid, { ok: true, pending: true, balance });
      await this.prepareMove(uid);
    });
  }
  async prepareMove(uid) {
    const m = this.moves[uid];
    if (!m) return;
    if (m.opening) {
      await this.saveMoney();
      await openMove(this.env.DB, uid, m.delta, m.created, m);
      delete m.opening;
      this.saveMoney();
    }
    return this.settleMove(uid);
  }
  kickMoney(uid) {
    if (
      this.moneyBusy.has(uid) ||
      !this.moves[uid] ||
      (this.lockedIn(uid) &&
        !this.moves[uid].opening &&
        !this.moves[uid].reserved &&
        !this.moves[uid].applying)
    )
      return;
    this.moneyBusy.add(uid);
    this.queueMoney(() => !this.retry && this.prepareMove(uid)).finally(() => this.moneyBusy.delete(uid));
  }
  async dropMove(uid, move, why, code) {
    await cancelMove(this.env.DB, move, why);
    delete this.moves[uid];
    this.markMove(uid, 0);
    this.saveMoney();
    this.tell(uid, {
      ok: false,
      code,
      balance: await balanceOf(this.env.DB, uid),
      stack: this.seatOf(uid)?.stack || 0,
    });
  }
  // Runs a pending request once the player is out of a hand, checking again first.
  async settleMove(uid) {
    const move = this.moves[uid],
      db = this.env.DB;
    if (!move || (!this.c.S && !move.left)) return;
    if (!move.reserved && !move.applying) {
      if (move.left || this.c.S.closed) return this.dropMove(uid, move, 'Left the table.', 'left');
      if (this.lockedIn(uid)) return;
    }
    if (move.delta > 0) {
      const p = this.seatOf(uid);
      if (
        !move.applying &&
        (p ? p.leaving : this.c.S.mode === 'online' && !(this.c.SEATDOCS[uid] || {}).join)
      )
        return this.dropMove(uid, move, 'Left before the buy-in.', 'left');
      move.applying = true;
      await this.saveMoney();
      let ok;
      try {
        ok = await completeBuy(db, move, Date.now(), this.at);
      } catch (e) {
        return this.retryLater('buy');
      }
      if (!ok) return this.dropMove(uid, move, 'Not enough cash.', 'funds');
      delete this.moves[uid];
      if (move.left || this.c.S?.closed) {
        this.takeHome(uid, move.delta);
        this.markMove(uid, 0);
        this.saveMoney();
        this.drain();
        return;
      }
      // the engine adds the chips, or holds them back if a hand has started meanwhile, and seats a newcomer
      this.run(() => {
        const p = st.S.seats.find(q => q.uid === uid);
        if (p) {
          p.moneyReq = 0;
          p.moneyWait = (p.moneyWait || 0) + move.delta;
          applyMoney(p);
        } else {
          this.held[uid] = (this.held[uid] || 0) + move.delta;
          (st.SEATDOCS[uid] ||= {}).paid = this.held[uid];
        }
        reapplySeatDocs();
        commit();
      });
      this.syncChips([uid]); // after a lost answer the number may have been written in between, without these
      return this.tell(uid, { ok: true, done: move.delta, balance: await balanceOf(db, uid) });
    }
    const amt = -move.delta;
    let took = move.reserved;
    if (!took)
      this.run(() => {
        const p = st.S.seats.find(q => q.uid === uid);
        if (!this.canTake(p, amt)) return;
        payChips(p, amt);
        p.stack -= amt;
        ledger(p, 'cash', amt);
        p.moneyReq = 0;
        took = move.reserved = true;
        commit();
      });
    if (!took) return this.dropMove(uid, move, 'Not enough chips on the table.', 'chips');
    let ok = false;
    try {
      await this.lastWrite;
      ok = await completeCash(db, move, Date.now(), this.at);
    } catch (e) {
      return this.retryLater('cash');
    }
    delete this.moves[uid];
    if (!ok) {
      this.run(() => {
        const p = st.S.seats.find(q => q.uid === uid);
        if (p) {
          addBought(p, amt);
          const b = st.S.book[uid];
          if (b) b.out -= amt;
          commit();
        }
      });
      try {
        await cancelMove(db, move, 'Could not write the cash-out.');
      } catch (e) {
        /* the periodic check finds it */
      }
      return this.tell(uid, { ok: false, code: 'server' });
    }
    this.saveMoney();
    this.syncChips([uid]);
    this.tell(uid, { ok: true, done: move.delta, balance: await balanceOf(db, uid) });
  }
  // 离开牌桌: fold if still playing, then the whole stack goes back to the balance (regular tables
  // otherwise keep a stack on the table for next time). The answer comes once the balance is written.
  leaveTable(uid) {
    if (this.moves[uid]) this.moves[uid].left = true;
    this.run(() => {
      const d = st.SEATDOCS[uid];
      if (d) d.join = false;
      if (st.S.away) delete st.S.away[uid];
      reapplySeatDocs();
      const p = st.S.seats.find(q => q.uid === uid);
      if (
        p &&
        this.real &&
        !(p.inHand && !p.folded && (BETTING.includes(st.S.street) || st.S.street === 'dealing'))
      )
        cashOutStack(p);
      commit();
    });
    if (!this.real) return this.tell(uid, { ok: true, left: true });
    const pending = this.owed.findLast(o => o.uid === uid);
    if (pending) {
      pending.notifyLeave = true;
      this.saveMoney();
    } else {
      this.queueMoney(async () =>
        this.tell(uid, { ok: true, left: true, balance: await balanceOf(this.env.DB, uid) }),
      );
    }
  }
  // a stack taken home on leaving; any pending buy or cash-out is cancelled
  takeHome(uid, amt) {
    const S = this.c.S;
    if (S?.squid && !S.closing) this.syncChips(); // their squids are gone, and getting up costs the others less
    if (!amt) return this.syncChips([uid]);
    this.owed.push({ uid, amt, ref: txId() });
    delete this.scores[uid];
    if (this.moves[uid]) this.moves[uid].left = true;
  }
  flushOwed() {
    if (this.flushing) return;
    this.flushing = true;
    this.queueMoney(async () => {
      while (this.owed.length) {
        const o = this.owed[0];
        try {
          await this.lastWrite;
          await settleLeave(this.env.DB, o.uid, o.amt, Date.now(), o.ref, this.at, this.chipsOf(o.uid));
          const balance = await balanceOf(this.env.DB, o.uid);
          this.tell(o.uid, { ok: true, balance, left: o.notifyLeave });
        } catch (e) {
          this.retryLater('leave');
          break;
        }
        this.owed.shift();
        this.saveMoney();
      }
      this.saveMoney();
    }).finally(() => {
      this.flushing = false;
    });
  }
  // this table in players.table_at: a friends room's code, or a regular table's blinds
  get at() {
    return this.code.split(':').pop();
  }
  // A bot here is this table's own copy, counted apart from the same bot at every other table.
  holder(p) {
    return p.kind === 'bot' ? `${p.id}@${this.code}` : p.uid;
  }
  onChips(kind, p, amt) {
    const at = Date.now();
    if (kind === 'done') return this.closeHand(handRows(st.S));
    if (kind === 'cancelled' || kind === 'settled') return this.closeHand();
    if (kind === 'rebuy') {
      const id = txId();
      this.chipQ.push([
        {
          id,
          ref: id,
          from: BANK,
          to: this.holder(p),
          amt,
          why: 'Bot buy-in.',
          at,
          day: easternDay(new Date(at)),
        },
      ]);
      return;
    }
    if (this.hand && this.hand.n !== st.S.hand) this.closeHand();
    // day: the Eastern date the hand started; the hand belongs to that day (prevFlag)
    if (!this.hand)
      this.hand = { started: at, n: st.S.hand, id: gameId(), rows: [], day: easternDay(new Date(at)) };
    const g = this.hand.id,
      who = this.holder(p);
    const [from, to] = FROM_POT.has(kind) ? [g, who] : [who, g];
    this.hand.rows.push({ id: txId(), ref: g, from, to, amt, why: REMARK[kind], at });
  }
  // Everything paid into the hand's game_id has to come back out.
  // A hand cut short without 'done' (it never reached the end) has chip rows but no games rows.
  closeHand(games) {
    const h = this.hand;
    if (!h) return;
    this.hand = null;
    const left = h.rows.reduce((a, r) => a + (r.to === h.id ? r.amt : -r.amt), 0);
    if (left) report('pot.unbalanced', { left });
    const day = h.day || easternDay();
    if (this.ctx.waitUntil)
      report('hand', {
        ms: h.started ? Date.now() - h.started : null,
        seats: this.c.S?.seats?.length,
        ...this.metrics,
      });
    Object.assign(this.metrics, counters());
    this.chipQ.push(games ? { id: h.id, rows: h.rows, games, day } : h.rows.map(r => ({ ...r, day })));
  }
  flushChips() {
    if (this.flushingChips) return;
    this.flushingChips = true;
    this.queueMoney(async () => {
      while (this.chipQ.length) {
        const q = this.chipQ[0],
          db = this.env.DB,
          now = Date.now();
        // written now, but belonging to the day the hand started: the closing day's rows are marked
        const day = Array.isArray(q)
          ? (q[0] && q[0].day) || easternDay(new Date(q[0] ? q[0].at : now))
          : q.day || easternDay();
        const prev = prevFlag(day, now);
        try {
          await this.lastWrite;
          await (Array.isArray(q)
            ? writeChips(db, q, [], prev)
            : writeChips(db, q.rows, gameStatements(db, q.id, q.games, day, prev), prev));
        } catch (e) {
          this.retryLater('chips');
          break;
        }
        if (this.ctx.waitUntil)
          report('settlement.hand', { ms: Date.now() - now, queued: this.chipQ.length });
        this.chipQ.shift();
      }
      if (!this.chipQ.length) this.syncChips();
      this.saveMoney();
    }).finally(() => {
      this.flushingChips = false;
    });
  }
  // What someone has at this table, for the live board and the lobby: the stack, a buy-in held back for the next hand, or
  // what they paid while waiting for a seat. What they have put in the pot is theirs until they fold or lose, but not once
  // they got up: a pot they still win goes straight home. Less what getting up would cost them (js/squid.js): the lobby
  // offers just what would come home.
  chipsOf(uid) {
    const S = this.c.S,
      p = S?.seats.find(q => q.uid === uid);
    if (!p) return this.held[uid] || 0;
    const plays = this.liveHand() && p.inHand && !p.folded && (!p.leaving || S.kicked?.[uid]);
    const has = p.stack + (p.moneyWait || 0),
      home = has + (plays ? p.total : 0) - leaveFine(p, S, has);
    return home || Math.min(1, has); // with nothing here the lobby would not offer the way back
  }
  // to be written: everyone's, or that of one
  syncChips(uids = (this.c.S?.seats || []).filter(p => p.kind === 'human' && p.uid).map(p => p.uid)) {
    if (!this.real || !uids.length) return;
    for (const uid of uids) this.scores[uid] = this.chipsOf(uid);
    this.saveMoney();
    if (!this.retry) this.flushScores();
  }
  flushScores() {
    if (this.scoring) return;
    this.scoring = true;
    this.queueMoney(async () => {
      const db = this.env.DB;
      while (this.staging.length || Object.keys(this.scores).length) {
        // as it is by now: a buy-in may have gone through since
        const list = Object.keys(this.scores).map(uid => [uid, (this.scores[uid] = this.chipsOf(uid))]);
        if (list.length) {
          await setTableChips(db, list, this.at);
          for (const [uid, chips] of list) if (this.scores[uid] === chips) delete this.scores[uid];
        }
        if (this.staging.length) {
          for (const [id, chips, label] of this.staging[0].bots) await stage(db, id, chips, label);
          this.staging.shift();
        }
        this.saveMoney();
      }
    }).finally(() => {
      this.scoring = false;
    });
  }

  // ---- the day's close (DATABASE.md, "The day") ----
  // the room's own table, read directly (handLive() in js/table.js, without a run())
  liveHand() {
    const S = this.c.S;
    return !!S && (BETTING.includes(S.street) || S.street === 'dealing');
  }
  // every table wakes at 23:55, 00:00 and 00:05 Eastern, connected or not, until it has been through its night: then a
  // regular table waits for its owner's next visit (fetch starts them at a fresh one), and a friends room for anyone's.
  // It also wakes to retry a payment, and when someone's time away is up.
  armAlarm(now) {
    const S = this.c.S;
    const asleep = !S || (S.mode === 'bots' ? S.closed : !S.ownerUid);
    const mark = !this.real || asleep ? Infinity : nextDayMark(now);
    const away = S && S.mode === 'online' ? Object.values(S.away || {}).map(t => t + AWAY_MS) : [];
    const at = Math.min(mark, this.retry?.at ?? Infinity, ...away.filter(t => t > now));
    if (!Number.isFinite(at)) return;
    if (this.alarmAt === at) return;
    this.alarmAt = at;
    if (this.ctx.storage.setAlarm) this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    this.alarmAt = null;
    const now = Date.now();
    if (this.retry && this.retry.at <= now) {
      this.attempt = this.retry.attempt;
      this.retry = null;
      this.saveMoney();
    }
    this.tick(now);
    this.giveUpSeats(now);
    this.drain();
    await this.waitForMoney();
    if (!this.retry) this.attempt = 0;
  }
  async waitForMoney() {
    let last;
    do {
      last = this.money;
      await last;
    } while (last !== this.money);
  }
  // 23:55: no new hands; a table not mid-hand closes now, one mid-hand when the hand ends.
  // 00:00: a hand from the old day still running is overtime (the browser shows 超时牌桌). It may finish and count.
  // 00:05: one still running is called off, every bet going back, and the table closes. A friend room then reopens.
  tick(now) {
    const S = this.c.S;
    if (!S || !this.real) return;
    const phase = dayPhase(now),
      live = this.liveHand(),
      old = live && this.hand && this.hand.day < easternDay(new Date(now));
    if (phase === 'closing') {
      if (!S.closing)
        this.run(() => {
          st.S.closing = true;
          commit();
        });
      if (!live && !S.closed) this.closeTable();
      return;
    }
    if (old) {
      if (phase === 'overtime') {
        if (!S.overtime)
          this.run(() => {
            Object.assign(st.S, { closing: true, overtime: true });
            commit();
          });
        return;
      }
      this.run(() => cancelHand(CANCELLED));
      this.closeTable();
      this.reopen();
      return;
    }
    if (S.closing && !live) {
      if (!S.closed) this.closeTable();
      this.reopen();
    }
  }
  // Everyone goes home: stacks back to balances, and what each bot has to staging. Bots here are this table's
  // copies, scored by the chips in front of them. The browsers are sent back to the lobby.
  closeTable() {
    const bots = [];
    this.run(() => {
      for (const p of st.S.seats) {
        if (p.stack <= 0) continue;
        if (p.kind === 'bot') bots.push([p.id, p.stack]);
        else cashOutStack(p);
      }
      // also whoever is still waiting for a seat: what they paid goes home (checkHeld)
      for (const doc of Object.values(st.SEATDOCS)) doc.join = false;
      Object.assign(st.S, { closing: true, closed: true, overtime: false });
      reapplySeatDocs();
      commit();
    });
    for (const move of Object.values(this.moves)) move.left = true;
    // a bot's copy is named for this table on the board: 🤖 Joe · 林 2/5
    const S = this.c.S,
      owner = String((this.c.SEATDOCS[S.ownerUid] || {}).name || (S.names || {})[S.ownerUid] || '').replace(
        /^#/,
        '',
      );
    const stakes = S.stakes ? ` ${S.stakes.sb}/${S.stakes.bb}` : '';
    if (bots.length)
      this.staging.push({
        bots: bots.map(([id, chips]) => [id, chips, `${BOT_NAMES[id] || id} · ${owner}${stakes}`.trim()]),
      });
    this.saveMoney();
    this.drain();
    for (const ws of this.open()) {
      try {
        ws.send(JSON.stringify({ t: 'closed' }));
      } catch (e) {
        /* closed */
      }
    }
  }
  // the new day: a friends room keeps its code, its stakes, what is played and its password, and starts over with nobody
  // in it, since yesterday's ids never come back. Whoever comes in first owns it (fetch). A regular table stays closed
  // until its owner comes back (fetch then starts them at a fresh one)
  reopen() {
    const S = this.c.S;
    if (!S || S.mode === 'bots' || !S.closing) return;
    this.tokens = {};
    this.run(() => {
      const { room, stakes, rules } = st.S;
      newOnlineTable();
      Object.assign(st.S, { ownerUid: null, room, stakes, rules });
      setSEATDOCS({});
      setH([]);
      commit();
    });
  }

  // everyone gets the public table; each seated player also gets their own two cards
  broadcast() {
    const { S } = this.c;
    const frames = publicFrames(S, S.seats.map(publicSeat));
    for (const ws of this.ctx.getWebSockets()) this.sendTable(ws, this.ctx.getTags(ws)[0], frames);
  }
  sendTable(ws, uid, frames = null) {
    const { S, H } = this.c;
    if (!S) return;
    const i = S.seats.findIndex(p => p.uid === uid);
    const mine = i >= 0 && H[i]?.length ? { h: S.hand, c: H[i] } : null;
    const delta = this.ctx.getTags(ws)[1] === 'delta1';
    const lean = (delta || S.mode === 'bots') && !wantsRecords(ws);
    const current = (frames || publicFrames(S, S.seats.map(publicSeat)))(lean);
    const frame = tableFrame(current, mine, frames && this.baselines.get(ws), delta);
    try {
      ws.send(frame.text);
      if (delta) this.baselines.set(ws, { revision: frame.revision, snapshot: frame.snapshot });
      this.metrics.frames++;
      this.metrics.bytes += new TextEncoder().encode(frame.text).byteLength;
    } catch {
      this.baselines.delete(ws);
    }
  }

  // ---- connections ----
  open() {
    return this.ctx
      .getWebSockets()
      .filter(ws => !ws.closed && (ws.readyState === undefined || ws.readyState === 1));
  }
  here(uid) {
    return this.open().some(ws => this.ctx.getTags(ws)[0] === uid);
  }
  // The next three run inside room.run(). The last connection of someone at the table, or waiting for a seat, closed:
  goAway(uid) {
    const { S, SEATDOCS } = st;
    if (!S || !SEATDOCS[uid]?.join || S.away?.[uid]) return;
    S.away = { ...S.away, [uid]: Date.now() };
    commit();
  }
  comeBack(uid) {
    const { S } = st;
    if (!S?.away?.[uid]) return;
    delete S.away[uid];
    const p = S.seats.find(q => q.uid === uid);
    if (p) welcomeBack(p);
    commit();
    maybeStart();
  }
  // friends rooms: who has been away too long. Never in the middle of a hand they are in; the clock is playing it out.
  overdue(now) {
    const S = this.c.S;
    if (!S?.away || S.mode !== 'online') return [];
    return Object.keys(S.away).filter(uid => now - S.away[uid] >= AWAY_MS && !this.lockedIn(uid));
  }
  giveUpSeats(now) {
    const gone = this.overdue(now);
    if (!gone.length) return;
    this.run(() => {
      for (const uid of gone) {
        delete st.S.away[uid];
        if (st.SEATDOCS[uid]) st.SEATDOCS[uid].join = false;
      }
      reapplySeatDocs();
      commit();
    });
  }
  // Tell the browser why it cannot come in (a refused handshake would not carry a reason). The page hangs up when it has
  // read that; anyone who hasn't after a second is hung up on. Not at once: hanging up on a visitor who is gone already
  // is an error that nothing here can catch.
  reject(code) {
    const pair = new WebSocketPair(),
      ws = pair[1];
    const bye = setTimeout(() => ws.close(4000, code), 1000);
    for (const type of ['close', 'error']) ws.addEventListener(type, () => clearTimeout(bye));
    ws.accept();
    ws.send(JSON.stringify({ t: 'error', code }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  async fetch(req) {
    const url = new URL(req.url),
      solo = url.pathname === '/solo';
    const uid = String(url.searchParams.get('uid') || ''),
      token = String(url.searchParams.get('token') || '');
    const code = solo ? soloCode(uid, url) : url.pathname.split('/').pop();
    const bots = solo && url.searchParams.get('bots') === '1';
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(uid) || token.length < 16)
      return new Response('bad identity', { status: 400 });
    const create = url.searchParams.get('create') === '1',
      pw = String(url.searchParams.get('pw') || '').slice(0, 128);
    // Everyone at a table can see everyone's id, so the id alone proves nothing. The players row says whose it is: a
    // token that does not open it is turned away before it can open a table or be remembered here.
    const who = this.real ? await identify(this.env.DB, uid, token).catch(() => null) : null;
    if (who && who.taken) return this.reject('identity');
    // One at a time from here: each waits for the database on the way in, and may start the table over.
    const turn = this.door.then(() => this.letIn({ url, solo, uid, token, code, bots, create, pw, who }));
    this.door = turn.catch(() => {});
    return turn;
  }
  async letIn({ url, solo, uid, token, code, bots, create, pw, who }) {
    if (create && this.c.S && this.c.S.ownerUid !== uid) {
      // the code is someone else's room; it frees up when the day changes, or once that room has sat empty for a long time
      if (this.c.S.ownerUid && (this.open().length || Date.now() - this.seen < EXPIRE))
        return this.reject('taken');
      await this.restart();
    }
    if (!this.c.S && !create) return this.reject('noroom');
    if (this.real) {
      // from 23:55 until the new day opens, nobody new sits down and no table opens; someone already
      // at a table still in its last hand can come back to it
      const now = Date.now();
      if (this.c.S) this.tick(now);
      // a regular table closed on an earlier day: its owner starts the new day at a fresh one. Its stacks went
      // home when it closed; money still being written is kept
      if (
        solo &&
        this.c.S &&
        this.c.S.closed &&
        dayPhase(now) !== 'closing' &&
        (await isDayOpen(this.env.DB, now))
      )
        await this.restart();
      const S = this.c.S,
        member = S && this.tokens[uid] && !S.closed;
      if (
        !member &&
        (dayPhase(now) === 'closing' || (S && S.closing) || !(await isDayOpen(this.env.DB, now)))
      )
        return this.reject('closing');
      // yesterday's player, back after the new day opened: only to finish the hand they are in
      if (who?.player?.old && dayPhase(now) !== 'closing' && !(member && this.liveHand()))
        return this.reject('closing');
    }
    this.fixStakes();
    // without an answer from the database an id is bound to the first token it arrives with, so nobody can play someone
    // else's seat; if that was not the owner, the owner still gets it back
    if (this.tokens[uid] && this.tokens[uid] !== token) {
      if (!who?.player) return this.reject('identity');
      delete this.tokens[uid];
      for (const ws of this.open()) if (this.ctx.getTags(ws)[0] === uid) ws.close(4001, 'identity');
    }
    // the password is asked once; after that this browser's token is enough
    if (!this.tokens[uid] && this.c.S && this.pw && pw !== this.pw) return this.reject('password');
    if (!this.tokens[uid]) {
      this.tokens[uid] = token;
      this.persist({ tokens: this.tokens });
    }
    if (!this.c.S) {
      if (bots && this.real)
        await loadBotNames(this.env.DB, this.source).catch(e => report('bots.error', {}));
      const preset = stakesIn(url),
        stakes = { sb: preset.sb, bb: preset.bb };
      this.code = code;
      this.pw = pw;
      this.persist({ pw });
      this.run(() => {
        useStake(preset);
        if (bots) {
          newBotsTable();
          const human = st.S.seats.find(p => p.kind === 'human');
          if (human) human.uid = uid;
        } else newOnlineTable();
        Object.assign(st.S, { ownerUid: uid, room: code, stakes, rules: rulesIn(url) });
        adoptStake();
        commit();
        maybeStart();
      });
    } else if (solo && url.searchParams.has('squid')) this.c.S.rules = rulesIn(url); // from the next hand, or squid round, on
    // read again: a table starting over (above) may just have paid its stacks home
    let balance = null;
    if (this.real) {
      this.verified[uid] = !!who?.player;
      if (who?.player) balance = await balanceOf(this.env.DB, uid).catch(() => null);
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], url.searchParams.get('sync') === '1' ? [uid, 'delta1'] : [uid]);
    this.run(() => {
      // a friends room on a new day belongs to the first one in
      if (!st.S.ownerUid) {
        st.S.ownerUid = uid;
        commit();
      }
      this.comeBack(uid);
    });
    pair[1].send(JSON.stringify({ t: 'seat', doc: this.c.SEATDOCS[uid] || null }));
    this.sendTable(pair[1], uid);
    if (balance != null) pair[1].send(JSON.stringify({ t: 'money', ok: true, balance }));
    this.touch();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  touch() {
    this.seen = Date.now();
    this.persist({ seen: this.seen });
    this.report();
  }
  // keep the room list up to date: listed while anyone is connected, gone when the last one leaves
  report() {
    const lobby = this.env.LOBBY,
      S = this.c.S;
    if (!lobby || !this.code || (S && S.mode === 'bots')) return;
    const online = this.open().length;
    const info =
      online && S
        ? {
            code: this.code,
            n: S.seats.length,
            online,
            pw: !!this.pw,
            sb: S.stakes && S.stakes.sb,
            bb: S.stakes && S.stakes.bb,
            squid: !!S.rules?.squid,
            straddle: !!S.rules?.straddle,
            host: (this.c.SEATDOCS[S.ownerUid] || {}).name || '',
          }
        : { code: this.code, gone: true };
    const body = JSON.stringify(info);
    if (body === this.reported) return;
    this.reported = body;
    lobby
      .get(lobby.idFromName('lobby'))
      .fetch('https://lobby/update', { method: 'POST', body })
      .catch(() => {
        this.reported = '';
      });
  }

  webSocketMessage(ws, raw) {
    if (raw === 'ping') return ws.send('pong');
    if (typeof raw !== 'string' || raw.length > MESSAGE_MAX) return;
    const uid = this.ctx.getTags(ws)[0];
    let m;
    try {
      m = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!this.c.S || !m || typeof m !== 'object') return;
    if (m.t === 'seat') {
      const data = seatWrite(m.data);
      if (!data) return;
      if (this.real) {
        delete data.buyN;
        delete data.cashN;
      }
      this.run(() => {
        const docs = st.SEATDOCS,
          old = docs[uid] || {};
        // when they asked for a seat, by the room's clock: free seats go in that order
        const t = data.join && !old.join ? Date.now() : old.t || Date.now();
        // what somebody who is still waiting for a seat has paid for it
        const paid = this.held[uid] ? { paid: this.held[uid] } : {};
        docs[uid] = { ...(m.op === 'set' ? {} : old), ...data, t, ...paid };
        reapplySeatDocs();
      });
      return;
    }
    if (m.t === 'sync') {
      this.sendTable(ws, uid);
      return;
    }
    if (m.t === 'records') {
      try {
        ws.serializeAttachment({ records: !!m.on });
      } catch (e) {
        ws.records = !!m.on;
      }
      this.sendTable(ws, uid);
      return;
    }
    if (m.t === 'money') {
      this.requestMoney(uid, Number(m.delta));
      return;
    }
    if (m.t === 'leave') {
      this.leaveTable(uid);
      return;
    }
    if (m.t === 'cmd' && uid === this.c.S.ownerUid) {
      const a = Array.isArray(m.args) ? m.args : [];
      this.run(() => {
        switch (m.name) {
          case 'approve':
            approveBuy(String(a[0]), !!a[1]);
            break;
          case 'kick':
            if (a[0] !== uid) kick(String(a[0])); // the page has asked the owner to confirm
            break;
          case 'unkick':
            unkick(String(a[0]));
            break;
          case 'next':
            if (st.S.mode === 'bots' && st.S.street === 'done') startHand();
            break;
          case 'speed':
            setSPEED([250, 650, 1100].includes(+a[0]) ? +a[0] : 650);
            break;
          case 'clearstats':
            st.S.stats = {};
            commit();
            break;
        }
      });
    }
  }
  webSocketClose(ws) {
    try {
      ws.close();
    } catch (e) {
      /* already closed */
    }
    const uid = this.ctx.getTags(ws)[0];
    const still = this.open().some(w => w !== ws && this.ctx.getTags(w)[0] === uid);
    if (uid && !still && this.c.S) this.run(() => this.goAway(uid));
    this.touch();
  }
  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
