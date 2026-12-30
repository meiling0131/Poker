// Chips are the money: physical chip counts, exact payments, change and tidying. No DOM, and no state but which chips
// this table plays with. Every stake has four kinds of its own (settings.js, PRESETS), for which three rules hold: the
// small blind is one of the smallest, every kind but the smallest is so many of the second smallest, and where one chip
// fewer of a kind doesn't help to pay an exact amount, two fewer don't either.
//
// At 2/5 a 5 is no number of 2s, so a 1 and a 3 can't be laid down there at all. Where a hand leaves someone with one
// (a call that takes all but three), it has a loose 1 in it, which is counted but never drawn, and which goes as soon as
// other chips can take it in (ownChips).
export const KINDS = [100, 50, 25, 10, 5, 2, 1]; // all there are
export let DV, // this table's, the largest first
  UNIT, // whatever is made of them is a whole number of these
  STEP; // a bet nobody has pushed chip by chip is a whole number of these
let MIX, // a buy-in: how many of each
  UNEVEN; // the smallest is no part of the next one up (2/5)
export function useChips(mix) {
  if (mix === MIX) return;
  MIX = mix;
  DV = KINDS.filter(d => mix[d]);
  const [next, small] = DV.slice(-2);
  UNEVEN = next % small > 0;
  UNIT = UNEVEN ? 1 : small;
  STEP = UNEVEN ? next : small;
}
useChips({ 1: 10, 5: 6, 10: 6, 25: 4 });

export const Z = () => Object.fromEntries(DV.map(d => [d, 0]));
export function csum(c) {
  let sum = 0;
  for (const d in c) sum += d * (c[d] || 0);
  return sum;
}
export function cadd(a, b) {
  for (const d in b) if (b[d]) a[d] = (a[d] || 0) + b[d];
  return a;
}
function csub(a, b) {
  for (const d in b) if (b[d]) a[d] -= b[d];
}
const kindsIn = c => KINDS.filter(d => c[d] > 0);

// ---- an amount in chips ----
// How many of the smallest go into x so that the others can make the rest: the first such number from n on, or else the
// last one before it; -1 where there is none.
function smallest(x, n = 0) {
  const [next, small] = DV.slice(-2),
    fits = k => k * small <= x && (x - k * small) % next === 0;
  for (let k = n; k < n + next; k++) if (fits(k)) return k;
  for (let k = n - 1; k >= 0; k--) if (fits(k)) return k;
  return -1;
}
const loose = x => smallest(x) < 0;
// x: first so many of the smaller kinds as `mix` says, as far as it goes, and the rest in as few as possible
function make(x, mix = {}) {
  const small = DV.at(-1),
    n = smallest(x, mix[small]);
  if (n < 0) return cadd(make(x - 1, mix), { 1: 1 });
  const out = Z();
  const take = (d, most) => {
    const k = Math.min(most, Math.floor(x / d));
    out[d] += k;
    x -= k * d;
  };
  take(small, n);
  for (const d of DV.slice(1, -1).reverse()) take(d, mix[d] || 0);
  for (const d of DV) take(d, Infinity);
  return out;
}
export const fewest = x => make(x);

// ---- paying ----
// Every payment moves real chips, and change is only made when no exact set exists.
// exactPick: chips from `pool` worth exactly `amt`, preferring the largest; null if there is no such set.
export function exactPick(pool, amt) {
  const kinds = kindsIn(pool),
    out = Z();
  const from = (k, left) => {
    if (!left) return true;
    if (k === kinds.length) return false;
    const d = kinds[k],
      most = Math.min(pool[d], Math.floor(left / d));
    for (let n = most; n >= 0 && n > most - 2; n--)
      if (from(k + 1, left - n * d)) {
        out[d] = n;
        return true;
      }
    return false;
  };
  return from(0, amt) ? out : null;
}
// Take exactly `amt` out of `pool` (which changes). Without an exact set, what fits goes out, the largest first, and for
// the rest the smallest of the other chips are changed, no more of them than it takes.
export function takeChips(pool, amt) {
  const exact = exactPick(pool, amt);
  if (exact) {
    csub(pool, exact);
    return exact;
  }
  const kinds = kindsIn(pool),
    out = Z();
  let rest = amt, // still to pay
    heap = 0; // put aside to be changed
  for (const d of kinds) {
    const n = Math.min(pool[d], Math.floor(rest / d));
    pool[d] -= n;
    out[d] = n;
    rest -= n * d;
  }
  for (;;) {
    const more = kinds.findLast(d => pool[d] > 0),
      back = kinds.findLast(d => out[d] > 0);
    if (more && (heap < rest || loose(heap - rest))) {
      pool[more]--;
      heap += more;
    } else if (back && loose(rest)) {
      out[back]--;
      rest += back;
      heap += back;
    } else break;
  }
  cadd(pool, fewest(Math.max(0, heap - rest)));
  return cadd(out, fewest(rest));
}
// the chips a player pushed, taken off their stack, when they own them and they cover the amount
function pushed(chips, picked, amt) {
  if (!picked || !(csum(picked) >= amt)) return null;
  const hand = {};
  for (const d in picked) {
    const n = Number(picked[d]) || 0;
    if (n < 0 || n > (chips[d] || 0) || n !== Math.floor(n)) return null;
    hand[d] = n;
  }
  csub(chips, hand);
  return hand;
}
// take `amt` worth of chips out of a seat; honours the chips the player pushed when they cover it
export function payChips(p, amt, picked) {
  const hand = pushed(p.chips, picked, amt);
  if (!hand) return takeChips(p.chips, amt);
  const out = takeChips(hand, amt);
  cadd(p.chips, hand);
  return out;
}
// `amt` more into the bet in front of a seat. Without an exact set, what lies there comes back and larger chips go in for
// the whole bet, as at any card table. At an uneven table that is how it is always done: a small blind of 2 that raises
// to 15 takes its 2 back and puts in three 5s.
export function layDown(p, amt, picked) {
  const hand = pushed(p.chips, picked, amt);
  if (hand) {
    let ok = exchange(hand, p.betChips, amt);
    if (!ok && !loose(amt) && !loose(csum(hand) - amt)) ok = cadd(p.betChips, takeChips(hand, amt));
    cadd(p.chips, hand);
    if (ok) return;
  }
  if (!exchange(p.chips, p.betChips, amt)) cadd(p.betChips, takeChips(p.chips, amt));
}
function exchange(chips, bet, amt) {
  const exact = UNEVEN ? null : exactPick(chips, amt);
  if (exact) {
    csub(chips, exact);
    return cadd(bet, exact);
  }
  const all = cadd({ ...chips }, bet),
    whole = exactPick(all, amt + csum(bet));
  if (!whole) return null;
  for (const d in all) {
    bet[d] = whole[d] || 0;
    chips[d] = all[d] - bet[d];
  }
  return bet;
}
// pay a winner out of the pot's own chips: win ten 10s, keep ten 10s
export function giveFromPot(p, amt, pool) {
  p.stack += amt;
  p.won = (p.won || 0) + amt;
  cadd(p.chips, takeChips(pool, amt));
}

// ---- a stack ----
// 整理筹码: whatever the stack holds, rebuild it as a buy-in comes: first the smaller chips (at 1/2 白10 红6 蓝6), to bet
// in small steps, then the largest; a remainder too small for one of those tops up the others. Only the total is kept.
export const tidyTarget = total => make(total, MIX);
export const tidied = chips => tidyTarget(csum(chips));
// Chips bought in: an empty seat sits down with the usual mix; a top-up comes in the largest chips and leaves those
// already there as they are.
export function addBought(p, amt) {
  const empty = p.stack <= 0;
  p.stack += amt;
  if (empty) p.chips = tidyTarget(amt);
  else ownChips(cadd(p.chips, fewest(amt)));
}
export function tidyChips(p) {
  const t = tidied(p.chips);
  const same = DV.every(d => t[d] === p.chips[d]);
  if (!same) p.chips = t;
  return !same;
}
// A loose 1, or chips from before this stake had its own: changed for this table's, along with as few others as it takes.
export function ownChips(c) {
  let x = 0; // what is to be changed
  for (const d of KINDS)
    if (DV.includes(d)) c[d] ||= 0;
    else {
      x += d * (c[d] || 0);
      delete c[d];
    }
  while (loose(x)) {
    const d = DV.findLast(d => c[d] > 0);
    if (!d) break;
    c[d]--;
    x += d;
  }
  cadd(c, fewest(x));
}
// Choose chips from what a seat owns for a bet of `amt` more, `bet` lying there already: exactly that, or else as little
// over it as possible; what is over comes back.
export function pickChips(owned, amt, bet = {}) {
  const whole = UNEVEN && exactPick(cadd({ ...owned }, bet), amt + csum(bet));
  if (whole) {
    for (const d in bet) whole[d] = Math.max(0, (whole[d] || 0) - bet[d]);
    return whole;
  }
  const exact = exactPick(owned, amt);
  if (exact) return exact;
  const out = Z();
  let rest = amt;
  for (const d of DV) {
    out[d] = Math.min(owned[d] || 0, Math.floor(rest / d));
    rest -= out[d] * d;
  }
  const more = DV.findLast(d => owned[d] > out[d]);
  if (more) out[more]++;
  return out;
}
