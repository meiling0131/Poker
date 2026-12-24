// 鱿鱼游戏, the squid game: a game on the side, by the rules of the poker show KPC (kpclive.com). A round has four squids
// more than players. Whoever wins a main pot takes one, or two from the first pot of the round and from the last. Run
// twice, the first board alone decides. A pot that is split there gives none, and the next one gives one more. Once they
// are all out, everyone without a squid pays everyone who has some; and should only one player be left without before
// that, that one pays at once. After two rounds the seats are drawn anew (engine.js).
// S.squid: round 1 or 2; total and left: of this round's squids, and those nobody has yet; more: what split pots added
// to the next one; got: how many each player has, by bookKey (0 for none yet); last: who took how many from the hand
// just played; over: the round is settled; msg: the dealer's lines about the fines paid with it (like S.msg); pool and
// due: fines on their way, and to whom.
import { UNIT, Z, cadd, payChips, takeChips } from './chips.js';
import { S } from './state.js';
import { bookKey, chipMove, handLive, log, rebuy, who } from './table.js';
import { fmt } from './util.js';

const EXTRA = 4;
export const ROUNDS = 2,
  PLAYERS = 3; // it takes this many
// A squid is worth a big blind; from the third on they are all worth more.
export const times = n => (n < 3 ? 1 : n < 5 ? 2 : n < 7 ? 4 : n < 9 ? 8 : 16);
export const worth = n => n * times(n);
// how many the next pot gives
export const nextPot = q => (q.left <= 2 ? q.left : Math.min(q.left, (q.left === q.total ? 2 : 1) + q.more));

// These take the table (T) as well: the server asks about one that is not running at the moment.
export const squidsOf = (p, T = S) => T.squid?.got[bookKey(p)];
// what everyone without a squid would pay if the round ended now
export const fineNow = (T = S) =>
  T.stakes.bb * T.seats.reduce((sum, p) => sum + worth(squidsOf(p, T) || 0), 0);
// What it costs someone to get up now: the same, or leaving would be the way out of every fine. Nothing for who is sent
// away by the owner, or home at the end of the day. Nobody pays more than the chips they have at the table.
export const leaveFine = (p, T = S, has = p.stack) =>
  !T.squid || T.squid.over || T.closing || T.kicked?.[p.uid] || squidsOf(p, T) !== 0
    ? 0
    : Math.min(has, fineNow(T));

// said to the table and written down
function say(text, cls, first) {
  const { msg } = S.squid;
  if (first) msg.unshift(text);
  else msg.push(text);
  log(text, cls);
}

// ---- money ----
// A fine is shared out by what everyone's squids are worth. Stacks can't change in the middle of a hand, so one paid
// then waits for its end.
function charge(p, amt) {
  const q = S.squid;
  if (!(amt > 0)) return;
  cadd(q.pool, payChips(p, amt));
  p.stack -= amt;
  p.fine -= amt;
  chipMove('fine', p, amt);
  let all = fineNow();
  for (const h of S.seats) {
    const part = S.stakes.bb * worth(squidsOf(h) || 0);
    if (!part) continue;
    const n = part === all ? amt : Math.min(amt, Math.round((amt * part) / all / UNIT) * UNIT),
      k = bookKey(h);
    q.due[k] = (q.due[k] || 0) + n;
    amt -= n;
    all -= part;
  }
}
function payOne(p) {
  const q = S.squid,
    k = bookKey(p),
    n = q.due[k];
  delete q.due[k];
  if (!n) return;
  p.stack += n;
  cadd(p.chips, takeChips(q.pool, n));
  p.fine += n;
  chipMove('prize', p, n);
}
export function payFines() {
  if (S.squid) S.seats.forEach(payOne);
}

// ---- a round ----
// The next hand begins one. Its bots come to it with a full buy-in (engine.js), and a person may (actions.js topUp).
export const roundDue = () => !!S.rules?.squid && (!S.squid || S.squid.over);
// A hand is dealt. Everyone in it takes part: whoever comes in the middle of a round brings one more squid.
export function squidDeal() {
  const was = S.squid,
    players = S.seats.filter(p => p.inHand).map(bookKey);
  // nobody left at the table has any: the round starts over
  const none = was && !was.over && was.left < was.total && !fineNow();
  if (was && !was.over && !none) {
    was.last = null;
    was.msg = [];
    for (const k of players)
      if (!(k in was.got)) {
        was.got[k] = 0;
        was.total++;
        was.left++;
      }
    return;
  }
  S.squid = null;
  if (!S.rules?.squid || players.length < PLAYERS) return;
  const total = players.length + EXTRA;
  S.squid = {
    round: !was ? 1 : was.over ? (was.round % ROUNDS) + 1 : was.round,
    total,
    left: total,
    more: 0,
    got: Object.fromEntries(players.map(k => [k, 0])),
    last: null,
    over: false,
    msg: [],
    pool: Z(),
    due: {},
  };
  log(`鱿鱼第 ${S.squid.round} 轮，共 ${total} 条`, 'h');
}
// The hand is over (engine.js finish) and its pots are paid; won: who won the main pot. True when that settled the round.
export function squidHandOver(won) {
  const q = S.squid;
  if (!q) return false;
  payFines(); // from who left during the hand
  // a regular table whose player got up: the bots don't go on without them
  if (S.mode === 'bots' && S.seats.some(p => p.kind === 'human' && p.leaving)) {
    S.squid = null;
    return false;
  }
  const k = won.length === 1 ? bookKey(won[0]) : null,
    n = nextPot(q);
  if (k in q.got) {
    q.got[k] += n;
    q.left -= n;
    q.more = 0;
    q.last = { k, n };
    log(`${who(won[0])} 抢到 ${n} 条鱿鱼`, 'w');
  } else {
    if (q.left > 1) q.more++;
    q.last = { k: null, n: 0 };
    log('鱿鱼留给下一个底池', 'w');
  }
  const without = S.seats.filter(p => !p.leaving && squidsOf(p) === 0);
  if (q.left && without.length > 1) return false;
  settle(without);
  return true;
}
function settle(without) {
  const q = S.squid,
    fine = fineNow(),
    paid = new Map(); // how much → who
  for (const p of without) {
    if (p.kind === 'bot') while (p.stack < fine) rebuy(p);
    const n = Math.min(p.stack, fine);
    charge(p, n);
    if (n) paid.set(n, [...(paid.get(n) || []), who(p)]);
  }
  payFines();
  q.over = true;
  say(`鱿鱼第 ${q.round} 轮结束${without.length ? '' : '，人人都有'}`, 'h', true);
  for (const [n, whom] of paid)
    say(`${whom.join('、')} 没抢到鱿鱼，${whom.length > 1 ? '各付' : '付'} ${fmt(n)}`, 'w');
}
// Someone gets up in the middle of a round (table.js cashOutStack), and what they have won goes with them.
export function squidLeaves(p) {
  const q = S.squid,
    k = bookKey(p);
  if (!q || !p.leaving || !(k in q.got)) return;
  payOne(p);
  const n = leaveFine(p);
  charge(p, n);
  if (n) say(`${who(p)} 没抢到鱿鱼就离开，付 ${fmt(n)}`, 'w');
  delete q.got[k];
  if (handLive()) return;
  payFines();
  if (n) chipMove('settled', null, 0);
  if (S.mode === 'bots') S.squid = null;
}
