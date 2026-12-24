// Getting up, being removed and changing tables at the wrong moment (server/room.js with the engine): whatever
// happens, every chip is somewhere, once.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { fakeCtx, settle } from './fake-room.js';
import { cards } from './helpers.js';
import {
  Room,
  START,
  allIn,
  balance,
  database,
  dealt,
  ids,
  money,
  open,
  play,
  player,
  room,
  seatOf,
  sit,
} from './people.js';
const { setDECK, setH } = await import('../js/state.js');

test('leaving while the cards of an all-in come: the pot is paid once', async () => {
  const uids = ids('ab'),
    { db, r, people } = await room(uids);
  allIn(r, people);
  runNextTimer(); // the flop
  people[1].send({ t: 'leave' });
  await settle(r);
  for (let i = 0; i < 6; i++) runNextTimer();
  await settle(r);
  assert.equal(money(db, r, uids), 2 * START);
  assert.equal(seatOf(r, uids[0]).stack, 400);
  assert.equal(db.rows(`SELECT hands FROM stats WHERE player_id = '${uids[0]}'`)[0].hands, 1);
});

test('all in and gone: the lobby shows no chips on the table', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids);
  play(r, people, S => S.street === 'done');
  await settle(r);
  assert.ok(player(db, uids[1]).table_chips > 0);
  allIn(r, people);
  people[1].send({ t: 'leave' });
  await settle(r);
  assert.equal(player(db, uids[1]).table_chips, 0);
});

test('all in, and the page is closed: the lobby still knows what they had before the hand', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids);
  play(r, people, S => S.street === 'done');
  const before = uids.map(uid => seatOf(r, uid).stack);
  allIn(r, people);
  r.webSocketClose(people[1].ws);
  seatOf(r, uids[2]).moneyWait = 200; // paid for as the hand was dealt: held back for the next one
  before[2] += 200;
  await settle(r); // the hand before is only written now
  assert.deepEqual(
    uids.map(uid => player(db, uid).table_chips),
    before,
  );
});

test('nothing left here, and chips at another table by now: they stay as that table wrote them', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids),
    broke = seatOf(r, uids[1]);
  play(r, people, S => S.street === 'done');
  await settle(r);
  assert.equal(player(db, uids[1]).table_at, 'LEAVE');
  while (broke.stack) {
    allIn(r, people);
    // whatever comes, it is not for the one in the middle
    r.run(() => {
      setH(['Ah Ad', '7c 2d', 'Kh Kd'].map(cards));
      setDECK(cards('3c 5s 4c 8s 5h Js 9d 3h 6s'));
    });
    play(r, people, S => S.street === 'done');
    await settle(r);
    for (const p of [people[0], people[2]]) if (!seatOf(r, p.uid).stack) await sit(p, r, 200);
  }
  assert.equal(player(db, uids[1]).table_chips, 0);
  r.webSocketClose(people[1].ws);
  db.sql.prepare("UPDATE players SET table_chips = 200, table_at = '1/2' WHERE id = ?").run(uids[1]);
  play(r, [people[0], people[2]], S => dealt(S));
  play(r, [people[0], people[2]], S => S.street === 'done');
  await settle(r);
  assert.equal(player(db, uids[1]).table_chips, 200);
});

test('the owner removes someone who is all in: the hand is still theirs to win', async () => {
  const uids = ids('ab');
  const ends = new Set();
  for (let n = 0; n < 60 && !(ends.has(START + 200) && ends.has(START - 200)); n++) {
    const { db, r, people } = await room(uids);
    allIn(r, people);
    people[0].send({ t: 'cmd', name: 'kick', args: [uids[1]] });
    assert.ok(!seatOf(r, uids[1]).folded);
    play(r, people, S => S.street === 'done');
    await settle(r);
    assert.ok(!seatOf(r, uids[1]), 'out once the hand is over');
    assert.equal(money(db, r, uids), 2 * START);
    assert.equal(player(db, uids[1]).table_chips, 0, 'won or lost, nothing is left here');
    ends.add(balance(db, uids[1]));
  }
  assert.ok(ends.has(START + 200), 'and what they win goes home with them');
});

test('the owner removes someone on their turn: folded, and the rest of the stack goes home', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids);
  play(r, people, S => dealt(S) && S.seats[S.actor]?.uid === uids[1]);
  const { stack } = seatOf(r, uids[1]);
  people[0].send({ t: 'cmd', name: 'kick', args: [uids[0]] });
  assert.ok(!seatOf(r, uids[0]).leaving, 'nobody removes themselves');
  people[0].send({ t: 'cmd', name: 'kick', args: [uids[1]] });
  await settle(r);
  assert.ok(seatOf(r, uids[1]).folded);
  assert.equal(balance(db, uids[1]), START - 200 + stack);
});

test('removed while away, then let back in: no seat and no chips without a new buy-in', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids);
  play(r, people, S => S.street === 'done');
  await settle(r);
  r.webSocketClose(people[1].ws); // a locked phone
  people[0].send({ t: 'cmd', name: 'kick', args: [uids[1]] });
  await settle(r);
  people[0].send({ t: 'cmd', name: 'unkick', args: [uids[1]] });
  play(r, [people[0], people[2]], S => S.hand === 2 && dealt(S));
  await settle(r);
  assert.ok(!seatOf(r, uids[1]));
  assert.equal(money(db, r, uids), 3 * START);
});

test('removed in the middle of a hand, asks to sit down again, and is let back in: no chips without a new buy-in', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids);
  play(r, people, S => dealt(S) && S.seats[S.actor]?.uid !== uids[1]);
  people[0].send({ t: 'cmd', name: 'kick', args: [uids[1]] });
  // 买入, while their seat is still there for the rest of the hand
  people[1].send({ t: 'seat', op: 'set', data: { name: 'b', join: true, act: null } });
  people[1].send({ t: 'money', delta: 200 });
  await settle(r);
  play(r, people, S => S.street === 'done');
  people[0].send({ t: 'cmd', name: 'unkick', args: [uids[1]] });
  play(r, people, S => S.hand === 2 && dealt(S));
  await settle(r);
  assert.ok(!seatOf(r, uids[1]), 'the last buy-in went home with the last seat');
  assert.equal(money(db, r, uids), 3 * START);
});

test('the dealer gets up: the button goes to the next player, not back to somebody who has had it', async () => {
  const { r, people } = await room(ids('abcdef')),
    button = () => r.c.S.seats[r.c.S.dealer].uid;
  play(r, people, dealt);
  const order = r.c.S.seats.map(p => p.uid),
    first = order.indexOf(button());
  people.find(p => p.uid === order[first]).send({ t: 'leave' });
  const left = people.filter(p => p.uid !== order[first]);
  for (let k = 1; k <= 3; k++) {
    play(r, left, S => S.hand === k + 1 && dealt(S));
    assert.equal(button(), order[(first + k) % 6]);
  }
});

test('leaving one regular table for another: the old hand does not write over the new chips', async () => {
  const [uid] = ids('s'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    p = await sit(await open(r, '/solo', uid, '&create=1&bots=1&sb=2&bb=5'), r, 500),
    busy = S => dealt(S) && !S.board.length && S.seats.filter(q => q.inHand && !q.folded).length > 3;
  for (let i = 0; i < 2000 && !busy(r.c.S); i++) {
    if (r.c.S.street === 'done') p.send({ t: 'cmd', name: 'next', args: [] });
    runNextTimer();
  }
  p.send({ t: 'leave' });
  await settle(r);
  assert.equal(player(db, uid).table_chips, 0);
  db.sql.prepare("UPDATE players SET table_chips = 200, table_at = '1/2' WHERE id = ?").run(uid); // the next table, once they sit there
  for (let i = 0; i < 400 && dealt(r.c.S); i++) runNextTimer(); // the bots finish the old hand
  assert.equal(r.c.S.street, 'done');
  await settle(r);
  assert.equal(player(db, uid).table_chips, 200);
});

test('back to the lobby without an answer from a regular table: the seat is kept, and its chips are still counted', async () => {
  const [uid] = ids('k'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    p = await sit(await open(r, '/solo', uid, '&create=1&bots=1&sb=1&bb=2'), r, 200);
  play(r, [p], S => dealt(S) && S.actor === 0 && seatOf(r, uid).total > 0);
  p.send({ t: 'seat', op: 'update', data: { join: false } });
  r.webSocketClose(p.ws);
  play(r, [], S => S.street === 'done');
  await settle(r);
  const { stack } = seatOf(r, uid);
  assert.ok(stack > 0 && stack < 200);
  assert.equal(player(db, uid).table_chips, stack);
});

test('leaving before the first buy-in has been checked: nothing is bought', async () => {
  const [uid] = ids('q'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    p = await open(r, '/solo', uid, '&create=1&bots=1&sb=1&bb=2');
  p.send({ t: 'seat', op: 'set', data: { name: 'q', join: true } });
  p.send({ t: 'money', delta: 200 });
  p.send({ t: 'leave' });
  await settle(r);
  assert.equal(seatOf(r, uid).stack, 0);
  assert.equal(balance(db, uid), START);
});

test('leaving with a buy-in still held back for the next hand: it goes home too', async () => {
  const [uid] = ids('h'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    p = await sit(await open(r, '/solo', uid, '&create=1&bots=1&sb=1&bb=2'), r, 200);
  const waiting = S => dealt(S) && S.seats[S.actor]?.kind === 'bot' && !seatOf(r, uid).folded;
  for (let i = 0; i < 2000 && !waiting(r.c.S); i++) {
    if (r.c.S.street === 'done') p.send({ t: 'cmd', name: 'next', args: [] });
    runNextTimer();
  }
  seatOf(r, uid).moneyWait = 200; // paid for as the hand was dealt
  db.sql.prepare('UPDATE players SET balance = balance - 200 WHERE id = ?').run(uid);
  const before = balance(db, uid),
    { stack } = seatOf(r, uid);
  p.send({ t: 'leave' });
  await settle(r);
  assert.equal(seatOf(r, uid).moneyWait, 0);
  assert.equal(balance(db, uid), before + stack + 200);
});
