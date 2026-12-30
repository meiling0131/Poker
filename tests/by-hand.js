// A practice table where everyone, bots too, plays by the test. Import tools/headless.js first.
import { runNextTimer } from '../tools/headless.js';

const { enterBots } = await import('../js/modes.js');
await import('../js/bots.js');
const { doAction, proceed, startHand } = await import('../js/engine.js');
const state = await import('../js/state.js');
const { bookKey } = await import('../js/table.js');
const { tidyTarget } = await import('../js/chips.js');

// A new table with these rules: you in seat 0 and bots in the others, 200 chips each unless `stacks` says otherwise, and
// the button at `dealer` once a hand is dealt
export function sitDown(rules, { stacks = {}, seats = 7, dealer = 5 } = {}) {
  state.setSPEED(0);
  enterBots('practice');
  const { S } = state;
  S.rules = rules;
  S.seats.length = seats;
  S.seats.forEach((p, i) =>
    Object.assign(p, { stack: stacks[i] ?? 200, chips: tidyTarget(stacks[i] ?? 200) }),
  );
  S.dealerKey = bookKey(S.seats[(dealer + seats - 1) % seats]);
}
export async function deal(rules, how) {
  await null; // a hand that has just been dealt lets go of the table (startHand is async)
  sitDown(rules, how);
  await startHand();
}
// whoever's turn it is does this → whose it was
export function act(type, to) {
  const { S } = state;
  while (S.actor < 0 && S.street !== 'done') runNextTimer();
  clearTimeout(state.TT);
  state.setGEN(state.GEN + 1); // the bots' own timers mean nothing now
  const seat = S.actor;
  doAction(S.seats[seat], type, to);
  proceed();
  return seat;
}
