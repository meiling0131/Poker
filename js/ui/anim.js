// Table animations: hole cards dealt from the middle, board cards flipping in, bets sliding into the
// pot, the pot sliding to the winner, everyone going to a new seat, and the sounds that go with them (sfx in fx.js).
// The table is redrawn on every change, so an animation is a start time, not a DOM node: a card that is
// still mid-flight when it is redrawn gets a negative animation-delay and carries on where it was.
// Chips that move between redraws (a bet that is now in the pot) fly as copies in a fixed overlay.
import { BETTING, DEAL_STEP } from '../config.js';
import { sfx } from '../fx.js';
import { S, SESSION, view } from '../state.js';
import { squidsOf } from '../squid.js';
import { bookKey, potTotal } from '../table.js';
import { amountChips } from './chips-view.js';
import { fmt } from '../util.js';
import { squids } from './faces.js';
import { COUNTING } from './morph.js';

const DEAL_DUR = 380,
  ME_DUR = 760,
  FLIP_DUR = 440,
  FLIP_STEP = 150,
  COLLECT = 380,
  TO_WINNER = 520,
  MUCK = 420,
  FINES = 1300, // from the pot's arrival until the fines of a squid round are paid
  GATHER = 560,
  SHUFFLE = 320,
  TO_SEAT = 440,
  SEAT_STEP = 120;
const reduced = () => {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;
  } catch (e) {
    return false;
  }
};

let prev = null; // the table as last drawn: values copied (S is changed in place) plus where things were
let deal = { hand: -1 }; // {hand,t0,start:Map(seat -> [ms, ms])}
let flips = { hand: -1, t: {} };
let queue = []; // chips to fly once the new table is on screen
export const GREW = new Set(); // seats whose bet went up in this redraw (the chips pop out of the stack)
let rolls = []; // numbers to count up or down once the new table is on screen: [selector, from, to, delay]
let moving = null; // new seats have been drawn: where everyone sat, by bookKey

// ---- the squid game (js/squid.js) ----
// The squids of a pot belong to its winner once they have flown there, and fines are paid a moment later. Until then the
// table shows what was before. hand: the one this is about; k, n: who gets how many; at, paid: when.
let prize = { hand: -1 };
const notYet = when => prize.hand === S.hand && Date.now() < prize[when];
export const squidsNow = p => (squidsOf(p) || 0) - (prize.k === bookKey(p) && notYet('at') ? prize.n : 0);
// this player's have just landed
export const landed = p => prize.hand === S.hand && prize.k === bookKey(p) && !notYet('at');
export const finesPaid = () => S.street === 'done' && !!S.squid?.msg.length && !notYet('paid');
export const fineOf = p => (finesPaid() ? p.fine : 0);
export const stackNow = p => p.stack - (notYet('paid') && !p.leaving ? p.fine : 0);
// the table once more, `ms` from now, unless it has moved on
function again(ms) {
  const { hand } = S;
  setTimeout(() => {
    if (S && S.hand === hand && S.street === 'done') view.render();
  }, ms);
}

// Players may take their time, but then one of them acts, or the next hand is dealt. When more than that is new, nobody
// was looking. (A player who has left folds along with the one before, so two at once are still nothing special.)
function missedSome() {
  const hands = S.hand - prev.hand,
    acts = S.seats.reduce((n, p, i) => n + (p.hist || []).length - (hands ? 0 : prev.hist[i] || 0), 0);
  return hands < 0 || hands > 1 || acts > 2;
}
// Called before the table is drawn: what changed since the last drawing?
export function sync() {
  GREW.clear();
  rolls = [];
  if (!S) {
    prev = null;
    return;
  }
  const now = Date.now();
  // another table, or back from a while away (another tab, another app): just show the table as it is now, silently.
  // (Reduced motion still gets the sounds: its animations are switched off in the CSS.)
  if (!prev || prev.session !== SESSION || document.hidden || (now - prev.t > 4000 && missedSome())) return;
  if (S.drawn && S.drawn !== prev.drawn) {
    moving = prev.seatAt;
    return;
  }
  S.seats.forEach((p, i) => {
    if ((p.bet || 0) > (prev.bets[i] || 0) && prev.hand === S.hand) GREW.add(i);
  });
  if (S.hand !== prev.hand) {
    flips = { hand: S.hand, t: {} };
    if (BETTING.includes(S.street) && !S.board.length) {
      startDeal(now);
      // a card sound as the cards fly, never closer than DEAL_SOUND_GAP: nearer cards share one
      let last = -Infinity;
      for (const t of [...deal.start.values()].flat().sort((x, y) => x - y))
        if (t - last >= DEAL_SOUND_GAP) {
          sfx('deal', t);
          last = t;
        }
    }
    return;
  }
  // between two hands players come and go: the same seat is somebody else now
  if (prev.who !== S.seats.map(bookKey).join()) return;
  actionSounds();
  // bets that were on the table and are now in the pot — or, when the hand just ended with one
  // winner, straight to that player
  const ended = prev.street !== 'done' && S.street === 'done',
    winners = S.seats.map((p, i) => (p.win ? i : -1)).filter(i => i >= 0);
  const lone = ended && winners.length === 1 ? winners[0] : null;
  let collected = false;
  S.seats.forEach((p, i) => {
    if (prev.bets[i] > 0 && !(p.bet > 0) && prev.betAt[i]) {
      collected = true;
      queue.push({ kind: 'bet', i, from: prev.betAt[i], html: prev.betHTML[i], to: lone });
    }
  });
  // cards that were in front of a player who has now folded slide into the muck
  S.seats.forEach((p, i) => {
    if (prev.cardAt[i] && p.folded && !prev.folded[i])
      queue.push({ kind: 'muck', from: prev.cardAt[i], html: prev.cardHTML[i] });
  });
  let at = now + (collected ? COLLECT - 80 : 0),
    flipped = false;
  const grow = (key, len, was) => {
    for (let k = was; k < len; k++) {
      flips.t[key + k] = at;
      sfx('card', at - now);
      at += FLIP_STEP;
      flipped = true;
    }
  };
  grow('a', S.board.length, prev.board);
  if (S.board2)
    grow(
      'b',
      S.board2.length,
      prev.board2 != null ? prev.board2 : S.runout && S.runout.base ? S.runout.base.length : 0,
    );
  let winAt = 0;
  if (ended) {
    const delay = Math.max(0, at - now) + (flipped ? FLIP_DUR : 0) + (collected ? 120 : 0);
    const inPot = prev.pot - prev.bets.reduce((x, y) => x + y, 0); // what was already in the middle
    if (lone == null || inPot > 0)
      S.seats.forEach((p, i) => {
        if (p.win)
          queue.push({ kind: 'pot', to: i, delay, amount: lone != null ? inPot : p.won || prev.pot });
      });
    if (winners.length) sfx('pot', lone != null && inPot <= 0 ? 0 : delay); // as the chips leave for the winner
    winAt = delay + TO_WINNER * 0.6;
    if (S.squid) {
      const { last, msg } = S.squid,
        at = delay + TO_WINNER;
      prize = { hand: S.hand, ...last, at: now + at, paid: msg.length ? now + at + FINES : 0 };
      if (last?.n) {
        queue.push({ kind: 'squids', to: S.seats.findIndex(p => bookKey(p) === last.k), delay, n: last.n });
        again(at);
      }
      if (msg.length) again(at + FINES);
    }
  }
  // the fines of a squid round go to the middle, and from there to everyone who has squids
  const fines = S.seats.map((p, i) => fineOf(p) - prev.fines[i]),
    paidIn = fines.some(n => n < 0) ? COLLECT + 60 : 0;
  fines.forEach((n, i) => {
    if (n < 0) queue.push({ kind: 'fine', from: i, amount: -n });
    if (n > 0) queue.push({ kind: 'pot', to: i, delay: paidIn, amount: n });
  });
  if (fines.some(n => n > 0)) {
    sfx('pot', paidIn);
    winAt = paidIn + TO_WINNER * 0.6;
  }
  // stacks and the pot count to their new values (a winner's stack waits for the chips to arrive)
  S.seats.forEach((p, i) => {
    const was = prev.stacks[i],
      is = stackNow(p);
    if (was != null && was !== is)
      rolls.push([`[data-i="${i}"] .stk .num`, was, is, fines[i] > 0 || (p.win && !fines[i]) ? winAt : 0]);
  });
  const pot = potTotal();
  if (prev.pot !== pot && pot > 0)
    rolls.push(['#table .pot .num', prev.pot, pot, collected ? COLLECT - 80 : 0]);
}
// every action since the last drawing, in order: fold, check, chips in (call, raise), or all in
const ACTION_STEP = 120,
  DEAL_SOUND_GAP = 110;
function actionSounds() {
  let at = 0;
  S.seats.forEach((p, i) => {
    const h = p.hist || [];
    for (let k = prev.hist[i] || 0; k < h.length; k++) {
      const t = h[k].t,
        last = k === h.length - 1;
      const name =
        t === 'fold'
          ? 'fold'
          : t === 'check'
            ? 'check'
            : t === 'call' || t === 'raise'
              ? last && p.allIn
                ? 'allin'
                : 'bet'
              : null;
      if (name) {
        sfx(name, at);
        at += ACTION_STEP;
      }
    }
  });
}
// A number (a stack, the pot) counting from its old amount to its new one. While it counts, redraws leave its
// text alone (morph.js) and it counts to whatever the latest drawing says (data-n); a newer count on the same
// number takes over from what is on screen.
const COUNTS = new WeakMap();
function roll(sel, from, to, delay) {
  const el = document.querySelector(sel);
  if (!el || reduced()) return;
  if (COUNTS.has(el)) from = Number(el.textContent.replace(/[^\d-]/g, '')) || from;
  const ms = Math.min(700, 300 + Math.abs(to - from)),
    t0 = performance.now() + delay,
    me = {};
  COUNTS.set(el, me);
  COUNTING.add(el);
  const step = t => {
    if (COUNTS.get(el) !== me) return;
    const target = el.dataset.n != null ? Number(el.dataset.n) : to;
    const k = Math.min(1, Math.max(0, (t - t0) / ms)),
      e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(Math.round(from + (target - from) * e));
    if (k < 1 && el.isConnected) return requestAnimationFrame(step);
    COUNTS.delete(el);
    COUNTING.delete(el);
  };
  requestAnimationFrame(step);
}
function startDeal(now) {
  const n = S.seats.length,
    order = [];
  for (let k = 1; k <= n; k++) {
    const i = (S.dealer + k) % n;
    if (S.seats[i].inHand) order.push(i);
  }
  const L = order.length,
    step = L > 1 ? DEAL_STEP : 0,
    start = new Map();
  order.forEach((i, j) => start.set(i, [j * step, (L + j) * step]));
  deal = { hand: S.hand, t0: now, start };
}
// class and style for hole card k of seat i (me: dealt face down, then turned over)
export function dealCard(i, k, me) {
  if (!S || deal.hand !== S.hand) return '';
  const s = deal.start.get(i);
  if (!s) return '';
  const left = s[k] - (Date.now() - deal.t0);
  if (left + (me ? ME_DUR : DEAL_DUR) <= 0) return '';
  return ` data-deal="1" style="--d:${Math.round(left)}ms"`;
}
// class and style for board card k (key 'a' = the board, 'b' = the second board when running it twice)
export function flipCard(key, k) {
  if (!S || flips.hand !== S.hand) return '';
  const t = flips.t[key + k];
  if (t == null) return '';
  const left = t - Date.now();
  if (left + FLIP_DUR <= 0) return '';
  return ` data-flip="1" style="--d:${Math.round(left)}ms"`;
}

// Called after the table (or your seat) is on screen: aim the dealt cards, fly the chips, remember
// where everything is for next time. Everything is measured before anything is changed: a measurement
// that follows a change makes the browser lay the page out again.
export function after() {
  if (!S) return;
  const mid = r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const deck = document.querySelector('#table .board'),
    d = deck && mid(deck.getBoundingClientRect());
  // the flight keyframe only scales and turns: the centre is right
  const aim = d
    ? [...document.querySelectorAll('[data-deal]')]
        .filter(el => !el.style.getPropertyValue('--dx'))
        .map(el => [el, mid(el.getBoundingClientRect())])
    : [];
  const pot = document.querySelector('#table .pot'),
    seats = [...document.querySelectorAll('.seat[data-i]')].map(el => [
      el,
      bookKey(S.seats[el.dataset.i]),
      mid(el.getBoundingClientRect()),
    ]),
    flights = [];
  if (queue.length && pot && !reduced()) {
    const to = mid(pot.getBoundingClientRect());
    const homeOf = i => {
      const el = document.querySelector(`[data-home="${i}"]`);
      return el ? mid(el.getBoundingClientRect()) : null;
    };
    for (const q of queue) {
      if (q.kind === 'bet')
        flights.push([
          q.html,
          q.from,
          (q.to != null && homeOf(q.to)) || to,
          0,
          q.to != null ? TO_WINNER : COLLECT,
        ]);
      else if (q.kind === 'muck') flights.push([q.html, q.from, to, 0, MUCK, true]);
      else {
        const at = homeOf(q.to ?? q.from),
          chips = () =>
            `<div class="bet">${amountChips(q.amount)}<span class="num">${fmt(q.amount)}</span></div>`;
        if (!at) continue;
        if (q.kind === 'fine') flights.push([chips(), at, to, 0, COLLECT]);
        else if (q.kind === 'squids')
          flights.push([
            `<div class="gives">${squids(q.n)}</div>`,
            prev.givesAt || to,
            at,
            q.delay,
            TO_WINNER,
          ]);
        else flights.push([chips(), to, at, q.delay, TO_WINNER]);
      }
    }
  }
  queue = [];
  const gives = document.querySelector('#table .gives');
  // the table as drawn now
  const betAt = {},
    betHTML = {},
    cardAt = {},
    cardHTML = {};
  document.querySelectorAll('[data-bet-seat]').forEach(el => {
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    betAt[el.dataset.betSeat] = mid(r);
    betHTML[el.dataset.betSeat] = el.outerHTML;
  });
  document.querySelectorAll('.seat[data-i] .mc').forEach(el => {
    const r = el.getBoundingClientRect();
    if (!r.width || !el.children.length) return;
    const i = el.closest('.seat').dataset.i;
    cardAt[i] = mid(r);
    cardHTML[i] =
      `<div class="seat${el.closest('.whole') ? ' whole' : ''}">${el.outerHTML.replace(/ data-deal="1" style="[^"]*"/g, '')}</div>`;
  });
  prev = {
    t: Date.now(),
    session: SESSION,
    who: S.seats.map(bookKey).join(),
    hand: S.hand,
    street: S.street,
    hist: S.seats.map(p => (p.hist || []).length),
    board: S.board.length,
    board2: S.board2 ? S.board2.length : null,
    pot: potTotal(),
    bets: S.seats.map(p => p.bet || 0),
    stacks: S.seats.map(stackNow),
    fines: S.seats.map(fineOf),
    drawn: S.drawn,
    seatAt: Object.fromEntries(seats.map(([, k, at]) => [k, at])),
    givesAt: gives && mid(gives.getBoundingClientRect()),
    folded: S.seats.map(p => !!p.folded),
    betAt,
    betHTML,
    cardAt,
    cardHTML,
  };
  // now the changes
  for (const [el, at] of aim) {
    el.style.setProperty('--dx', Math.round(d.x - at.x) + 'px');
    el.style.setProperty('--dy', Math.round(d.y - at.y) + 'px');
  }
  for (const f of flights) fly(...f);
  for (const r of rolls.splice(0)) roll(...r);
  if (moving && d && !reduced()) newSeats(seats, moving, d);
  moving = null;
}
// Everyone goes to the middle, the order there changes, and one after the other they sit down where they were drawn.
function newSeats(seats, was, middle) {
  const all = GATHER + SHUFFLE + SEAT_STEP * (seats.length - 1) + TO_SEAT;
  seats.forEach(([el, k, at], j) => {
    const from = was[k];
    if (!from) return;
    const to = (x, y, more = '') => `translate(${Math.round(x - at.x)}px,${Math.round(y - at.y)}px)${more}`,
      side = j % 2 ? 1 : -1,
      heap = s => to(middle.x + 22 * s, middle.y, ` rotate(${9 * s}deg) scale(.86)`),
      leaves = GATHER + SHUFFLE + SEAT_STEP * j,
      easing = 'cubic-bezier(.5,0,.2,1)';
    sfx('deal', leaves);
    el.animate(
      [
        { transform: to(from.x, from.y), easing },
        { transform: heap(side), offset: GATHER / all, easing },
        { transform: heap(-side), offset: (GATHER + SHUFFLE / 2) / all, easing },
        { transform: heap(side), offset: (GATHER + SHUFFLE) / all },
        { transform: heap(side), offset: leaves / all, easing },
        { transform: 'none', offset: (leaves + TO_SEAT) / all },
        { transform: 'none' },
      ],
      { duration: all },
    );
    // names and chips would lie on top of each other there
    for (const text of el.querySelectorAll('.nm,.stk'))
      text.animate(
        [
          { opacity: 1 },
          { opacity: 0, offset: GATHER / 2 / all },
          { opacity: 0, offset: (leaves + TO_SEAT / 2) / all },
          { opacity: 1, offset: (leaves + TO_SEAT) / all },
          { opacity: 1 },
        ],
        { duration: all },
      );
  });
}
let layer = null;
function fly(html, from, to, delay, dur, fade) {
  if (!layer || !layer.isConnected) {
    layer = document.createElement('div');
    layer.className = 'fx';
    document.body.appendChild(layer);
  }
  const el = document.createElement('div');
  el.className = 'fly';
  el.innerHTML = html;
  el.style.left = from.x + 'px';
  el.style.top = from.y + 'px';
  layer.appendChild(el);
  // tossed, not slid: along an arc that rises with the distance, growing a little at the top as if nearer
  const dx = to.x - from.x,
    dy = to.y - from.y,
    lift = Math.min(fade ? 30 : 70, Math.hypot(dx, dy) * (fade ? 0.12 : 0.22));
  const end = fade ? 0.5 : 0.8,
    frames = [];
  for (let k = 0; k <= 6; k++) {
    const t = k / 6,
      up = 4 * t * (1 - t),
      s = 1 + (end - 1) * t + (fade ? 0 : 0.1) * up;
    frames.push({
      transform: `translate(calc(-50% + ${(dx * t).toFixed(1)}px),calc(-50% + ${(dy * t - lift * up).toFixed(1)}px)) scale(${s.toFixed(3)}) rotate(${fade ? Math.round(20 * t) : 0}deg)`,
      opacity: fade ? 1 - t * t : 1 - 0.15 * t,
    });
  }
  const a = el.animate(frames, {
    duration: dur,
    delay,
    easing: fade ? 'cubic-bezier(.4,0,.8,.6)' : 'cubic-bezier(.45,0,.25,1)',
    fill: 'both',
  });
  a.onfinish = a.oncancel = () => el.remove();
}
