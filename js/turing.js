// Turing: a heads-up bot trained offline by counterfactual regret minimisation on a GPU (tools/turing). It plays
// the 单挑 (heads-up) practice table in the browser as a WebAssembly module; at the 7-handed tables it plays the
// bots' common core (bots.js), since its trained strategy is for two players only.
//
// turing/turing.wasm is the engine (Rust, built by tools/turing/build.sh); turing/blueprints.bin is its strategy at
// eleven stack depths, 7 to 100 big blinds, and what it needs to solve the play before the flop (gzip). After the flop
// the engine solves the rest of the hand as it plays, about a second per decision; so on the page it runs in a Web
// Worker (turing/worker.js): the table asks as soon as Turing is to act (turingThink) and plays the answer when it comes
// (turingAnswer). It also hears how each hand went (turingHandOver), from which Turing learns how you play.
// Node (the tests) loads the module in-process instead and asks it directly (turingDecide).
import { strengthNow } from './cards.js';
import { GEN, H, S } from './state.js';
import { BB } from './settings.js';
import { canRaise, maxRaiseTo, minRaiseTo, potTotal } from './table.js';
import { BOT } from './config.js';

const VER = '8'; // bump when turing.wasm, worker.js or blueprints.bin change, so browsers fetch the new ones
const IMPORTS = { env: { now_ms: () => performance.now() } }; // the engine's clock, for its time budgets
let W = null,
  WK = null,
  LOADING = null,
  SEQ = 0,
  ASK = null;
const PENDING = new Map(); // the worker's answers still to come, by request id

export const isTuring = p => !!p && p.kind === 'bot' && p.id === BOT.TURING;

async function gunzip(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b; // already plain (a server that decompressed it on the way)
  const out = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}
// from bytes, in this thread (Node tests); ms: how long each re-solve may take (the module's own second if not
// given); resolves to the number of blueprints loaded
export async function loadTuringFrom(wasm, blueprints, ms) {
  const { instance } = await WebAssembly.instantiate(wasm, IMPORTS);
  const w = instance.exports,
    bp = await gunzip(blueprints);
  const p = w.alloc(bp.length);
  new Uint8Array(w.memory.buffer, p, bp.length).set(bp);
  const n = w.load(p, bp.length, (Math.random() * 2 ** 32) >>> 0);
  w.dealloc(p, bp.length);
  if (n <= 0) throw new Error('turing: no blueprints');
  if (ms) w.set_budget(ms);
  W = w;
  return n;
}
// the page: start the worker, which fetches both files (js/turing/ next to the page) once; a failure can be retried
export function loadTuring() {
  if (W || WK) return Promise.resolve(true);
  if (!LOADING)
    LOADING = new Promise((resolve, reject) => {
      const url = f => new URL(`js/turing/${f}?v=${VER}`, document.baseURI).href;
      const wk = new Worker(url('worker.js')),
        id = ++SEQ;
      const fail = e => {
        wk.terminate();
        LOADING = null;
        reject(new Error(String((e && e.message) || e || 'turing: worker failed')));
      };
      wk.onerror = fail;
      wk.onmessage = e => {
        const m = e.data;
        if (m.error) return fail(m.error);
        if (m.id !== id) return;
        WK = wk;
        LOADING = null;
        wk.onmessage = answered;
        wk.onerror = e => off(e.message || 'worker error');
        resolve(true);
      };
      wk.postMessage({
        id,
        op: 'load',
        wasm: url('turing.wasm'),
        blueprints: url('blueprints.bin'),
        seed: (Math.random() * 2 ** 32) >>> 0,
      });
    });
  return LOADING;
}
function answered(e) {
  const m = e.data;
  if (m.error) return off(m.error);
  const f = PENDING.get(m.id);
  if (f) {
    PENDING.delete(m.id);
    f(m);
  }
}
// a trap (a bug in the module) or a dead worker: Turing is off for the session, and the bots' core plays its seat
// from then on
function off(why) {
  console.warn('Turing off:', why);
  if (WK) WK.terminate();
  WK = null;
  ASK = null;
  for (const f of PENDING.values()) f({ k: -1 });
  PENDING.clear();
}
// a new 单挑 table: Turing forgets what it learned about the last opponent
export function turingNewTable() {
  ASK = null;
  if (WK) WK.postMessage({ op: 'new_match' });
  else if (W) W.new_match();
}

// one call into the in-thread module with an Int32Array; a trap turns Turing off as above
function call(name, v) {
  try {
    const b = new Uint8Array(v.buffer),
      p = W.alloc(b.length);
    new Uint8Array(W.memory.buffer, p, b.length).set(b);
    const r = W[name](p, b.length);
    W.dealloc(p, b.length);
    return r;
  } catch (e) {
    console.warn('Turing off:', e);
    W = null;
    return -1;
  }
}

// the hand in the module's terms: for every action, (mine, street 0-3, type, that player's chips in the pot after)
const STREET = { 0: 0, 3: 1, 4: 2, 5: 3 },
  TYPE = { fold: 0, check: 1, call: 2, raise: 3 };
export const streetOf = board => STREET[board.length] ?? 0;
function actsOf(i) {
  const out = [];
  for (const a of S.acts || []) out.push(a.k === i ? 1 : 0, a.s, TYPE[a.t] ?? 1, a.tot);
  return out;
}
const board5 = b => [0, 1, 2, 3, 4].map(k => b[k] ?? -1);
const startOf = k => (S.hstart && S.hstart[k]) || 0;

// To the engine the size of a bet says nothing about the hand behind it, unless it is all in before the river. So it
// answers a bet of any size with about the same hands: facing fifty pots it called with one hand in two. For a bet of
// more than HUGE pots (it moves in for no more itself) the hand has to be worth it too: facing x pots, one of the best
// 1 in 1 + x of all hands. That is often enough for bluffing with such a bet not to pay.
const HUGE = 2;
function tooDear(hole, toCall, allIn) {
  const n = S.board.length,
    pots = toCall / (potTotal() - toCall);
  return n > 2 && !(allIn && n < 5) && pots > HUGE && strengthNow(hole, S.board) < pots / (1 + pots);
}
// the module's decide input for Turing in seat i, with what it has to call and whether that is too much for its hand;
// null when there is nothing to ask
function question(p, i) {
  if (!S || !S.hu) return null;
  const o = S.seats.findIndex((q, k) => k !== i && q.inHand);
  if (o < 0 || !H[i] || H[i].length !== 2) return null;
  const q = S.seats[o],
    toCall = Math.min(Math.max(0, S.currentBet - p.bet), p.stack),
    acts = actsOf(i);
  return {
    toCall,
    dear: tooDear(H[i], toCall, !q.stack || toCall === p.stack),
    v: Int32Array.from([
      1,
      H[i][0],
      H[i][1],
      ...board5(S.board),
      BB,
      i === S.sbPos ? 1 : 0,
      startOf(i),
      startOf(o),
      toCall,
      p.stack,
      q.stack,
      p.bet,
      q.bet,
      minRaiseTo(p),
      maxRaiseTo(p),
      canRaise(p) ? 1 : 0,
      potTotal(),
      acts.length / 4,
      ...acts,
    ]),
  };
}
// the module's answer (0 fold or check, 1 call or check, 2 raise to amount) as the table's {type, to}; null when
// it has none (the core plays it)
function action({ toCall, dear }, k, amount) {
  if (k === 0 || (k > 0 && dear)) return { type: toCall > 0 ? 'fold' : 'check' };
  if (k === 1) return { type: toCall > 0 ? 'call' : 'check' };
  if (k === 2) return { type: 'raise', to: amount };
  return null;
}
// Turing's action at the 单挑 table from the in-thread module (Node), or null
export function turingDecide(p, i) {
  if (!W) return null;
  const q = question(p, i);
  if (!q) return null;
  const k = call('decide', q.v);
  return action(q, k, k === 2 && W ? W.amount() : 0);
}

// the page: Turing's answers come from the worker, so later (turingThink, then turingAnswer)
export const turingAsync = () => !!WK;
const turnKey = () => `${GEN}/${S.hand}/${S.turn}`;
function ask(p, i) {
  const q = WK && question(p, i);
  if (!q) return Promise.resolve(null);
  const id = ++SEQ;
  return new Promise(res => {
    PENDING.set(id, m => res(action(q, m.k, m.amount)));
    WK.postMessage({ id, op: 'decide', v: q.v });
  });
}
// Turing (seat i) is to act: the worker starts on it now, while the table shows Turing thinking
export function turingThink(p, i) {
  ASK = WK ? { key: turnKey(), i, answer: ask(p, i) } : null;
}
// a promise of its action for this turn: {type, to}, or null (the core plays it)
export function turingAnswer(p, i) {
  if (ASK && ASK.key === turnKey() && ASK.i === i) {
    const a = ASK.answer;
    ASK = null;
    return a;
  }
  return ask(p, i);
}
// the hand is over (engine.js finish): what the opponent did, and their cards if they reached a showdown; Turing's own
// cards tell it which the opponent could not hold. In Node, 0 when the engine took it
export function turingHandOver() {
  if (!(W || WK) || !S || !S.hu || !S.acts) return;
  const i = S.seats.findIndex(isTuring),
    o = S.seats.findIndex((q, k) => k !== i);
  if (i < 0 || o < 0) return;
  const q = S.seats[o],
    shown = q.sd && q.shown && q.shown.length === 2 ? q.shown : [-1, -1],
    own = H[i] && H[i].length === 2 ? H[i] : [-1, -1],
    acts = actsOf(i);
  const v = Int32Array.from([
    2,
    i === S.sbPos ? 1 : 0,
    BB,
    own[0],
    own[1],
    shown[0],
    shown[1],
    ...board5(S.board),
    startOf(i),
    startOf(o),
    acts.length / 4,
    ...acts,
  ]);
  if (WK) WK.postMessage({ op: 'observe', v });
  else return call('observe', v);
}
