// People at the tables of a server with a database: they come in, sit down with chips and play.
import './clock.js';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { fakeCtx, lastSocket, settle, tokenOf } from './fake-room.js';

export const { Room } = await import('../server/room.js');
const { BETTING } = await import('../js/config.js');
const { fakeD1 } = await import('./fake-d1.js');
const { setPlayer } = await import('../server/player.js');
const { seedBots } = await import('../server/bots.js');
// what everyone begins the day with
export const { START_CASH: START } = await import('../js/config.js');

export const ids = names => [...names].map(n => `uleaving0000000${n}`);
export const dealt = S => BETTING.includes(S.street);
export const seatOf = (r, uid) => r.c.S.seats.find(p => p.uid === uid);
export const player = (db, uid) =>
  db.sql.prepare('SELECT balance, table_chips, table_at FROM players WHERE id = ?').get(uid);
export const balance = (db, uid) => player(db, uid).balance;

export async function database(uids) {
  const db = fakeD1();
  await seedBots(db);
  for (const uid of uids) await setPlayer(db, uid, tokenOf(uid), uid.slice(-1));
  return db;
}
export async function open(r, path, uid, query = '') {
  await r.fetch({ url: `https://verve.test${path}?uid=${uid}&token=${tokenOf(uid)}${query}` });
  const ws = lastSocket();
  const send = m => r.webSocketMessage(ws, JSON.stringify(m));
  return {
    uid,
    ws,
    send,
    act: (type, to = 0) => act(r, send, type, to),
    straddle: (n, turn = r.c.S.ask?.turn) => act(r, send, 'str', 0, { n, turn }),
  };
}
const act = (r, send, type, to, more) =>
  send({
    t: 'seat',
    op: 'update',
    data: { act: { type, to, turn: r.c.S.turn, hand: r.c.S.hand, ...more } },
  });
export async function sit(p, r, buy) {
  p.send({ t: 'seat', op: 'set', data: { name: p.uid.slice(-1), join: true, act: null } });
  p.send({ t: 'money', delta: buy });
  await settle(r);
  return p;
}
// a friends room at 1/2 with everybody seated, the first one its owner; more: what else its address says
export async function room(uids, buy = 200, more = '') {
  const db = await database(uids),
    r = new Room(fakeCtx(), { DB: db }),
    people = [];
  for (const uid of uids)
    people.push(
      await sit(await open(r, '/room/LEAVE', uid, people.length ? '' : '&create=1&sb=1&bb=2' + more), r, buy),
    );
  return { db, r, people };
}
// who is being asked whether they straddle, and has not said
export const asked = r => (r.c.S.ask && !('yes' in r.c.S.ask) ? r.c.S.ask.key : null);
// everyone checks and calls until something is so, and straddles where they may
export function play(r, people, until) {
  for (let guard = 0; guard < 5000 && !until(r.c.S); guard++) {
    const S = r.c.S,
      seat = dealt(S) && S.actor >= 0 ? S.seats[S.actor] : null,
      p = seat && people.find(q => q.uid === seat.uid),
      up = people.find(q => q.uid === asked(r));
    if (p) p.act(S.currentBet > seat.bet ? 'call' : 'check');
    else if (up) up.straddle(1);
    else runNextTimer();
  }
  assert.ok(until(r.c.S));
}
// the next hand with everything in, up to the cards coming one by one
export function allIn(r, people) {
  play(r, people, dealt);
  for (let guard = 0; guard < 50 && !r.c.S.runout; guard++) {
    const seat = r.c.S.seats[r.c.S.actor];
    if (seat) people.find(p => p.uid === seat.uid).act('raise', 1e6);
    else runNextTimer();
  }
  for (const p of people) act(r, p.send, 'rit', 0, { n: 1, turn: r.c.S.runout.turn });
  assert.equal(r.c.S.runout.stage, 'deal');
}
export const money = (db, r, uids) =>
  uids.reduce((sum, uid) => sum + balance(db, uid), 0) +
  r.c.S.seats.reduce((sum, p) => sum + p.stack + (dealt(r.c.S) ? p.total : 0), 0);
