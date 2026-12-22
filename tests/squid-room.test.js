// The squid game and the straddle at a server's table (server/room.js): the table plays what the lobby chose, a fine is
// written down like every other chip, and whoever gets up without a squid pays it, once.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { fakeCtx, settle } from './fake-room.js';
import {
  Room,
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
const { fineNow, leaveFine } = await import('../js/squid.js');
const { bookKey } = await import('../js/table.js');
const { checkBooks } = await import('../server/audit.js');

const BOTH = '&squid=1&straddle=1';
const over = S => S.street === 'done';
const sums = (db, why) =>
  db.rows(
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS sum FROM transactions WHERE remarks = '${why}'`,
  )[0];
// nothing is ever left inside a hand, or in a fine paid between two hands
const booksAreRight = async db =>
  assert.deepEqual(await checkBooks(db), { fixed: [], pots: [], stale: 0, stats: [] });
// between two hands, in the middle of a round: `got` says who has how many
async function midRound(r, people, got) {
  play(r, people, over);
  const q = r.c.S.squid;
  Object.assign(q, { total: 20, left: 12, over: false, got: { ...got } });
  await settle(r);
}

test('a friends room with both on: rounds are played and paid, new seats are drawn, and the books balance', async () => {
  const uids = ids('abcd'),
    { db, r, people } = await room(uids, 200, BOTH);
  assert.deepEqual(r.c.S.rules, { squid: true, straddle: true });
  const draws = new Set(); // after how many rounds
  let rounds = 0,
    fined = 0;
  for (let n = 1; n <= 60 && rounds < 4; n++) {
    play(r, people, S => {
      if (S.drawn) draws.add(rounds);
      return S.hand === n && dealt(S);
    });
    const { S } = r.c;
    if (S.seats.filter(p => p.inHand).length > 2) assert.ok(S.strPos >= 0);
    play(r, people, over);
    if (S.squid.over) {
      rounds++;
      fined -= S.seats.reduce((a, p) => a + Math.min(0, p.fine), 0);
      assert.equal(S.nextAt > Date.now() + 6000, true, 'longer than after any other hand');
    }
    await settle(r);
    assert.equal(money(db, r, uids), 4000);
    for (const p of S.seats) assert.equal(player(db, p.uid).table_chips, p.stack - leaveFine(p, S));
    for (const p of people) if (!seatOf(r, p.uid).stack) await sit(p, r, 200);
  }
  assert.equal(rounds, 4);
  assert.deepEqual([...draws], [2], 'new seats after two rounds, and only then');
  assert.ok(fined > 0);
  assert.equal(sums(db, 'Squid game fine.').sum, fined);
  assert.equal(sums(db, 'Squid game prize.').sum, fined);
  assert.ok(sums(db, 'Straddle.').n > 4);
  await booksAreRight(db);
});

test('getting up between two hands: the fine is paid at once, and the lobby had already said what would come home', async () => {
  const [a, b, c, d] = ids('abcd'),
    { db, r, people } = await room([a, b, c, d], 200, BOTH);
  await midRound(r, people, { [a]: 3, [b]: 1, [c]: 0, [d]: 0 });
  const had = Object.fromEntries([a, b, c, d].map(uid => [uid, seatOf(r, uid).stack])),
    fine = 2 * (6 + 1);
  assert.equal(leaveFine(seatOf(r, c), r.c.S), fine);
  r.syncChips();
  await settle(r);
  const promised = player(db, c).table_chips;
  assert.equal(promised, had[c] - fine);
  people[2].send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, c), 800 + promised);
  assert.equal(seatOf(r, a).stack, had[a] + 12, 'six sevenths of it');
  assert.equal(seatOf(r, b).stack, had[b] + 2);
  assert.equal(seatOf(r, d).stack, had[d]);
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c, d]), 4000);
  // someone with a squid just goes, and their squids are out of the game
  people[1].send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, b), 800 + had[b] + 2);
  assert.equal(fineNow(r.c.S), 12);
  assert.equal(player(db, d).table_chips, had[d] - 12, 'what getting up costs the others is less by then');
});

test('a fine of more than they have: getting up takes it all, but until then the lobby offers the way back', async () => {
  const [a, b, c] = ids('abc'),
    { db, r, people } = await room([a, b, c], 200, BOTH);
  await midRound(r, people, { [a]: 15, [b]: 1, [c]: 0 });
  const had = seatOf(r, c).stack;
  assert.ok(had > 0 && fineNow(r.c.S) > had);
  r.syncChips();
  await settle(r);
  assert.equal(player(db, c).table_chips, 1);
  people[2].send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, c), 800);
  assert.equal(player(db, c).table_chips, 0);
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c]), 3000);
});

test('getting up in the middle of a hand: the others get the fine when it ends', async () => {
  const [a, b, c, d] = ids('abcd'),
    { db, r, people } = await room([a, b, c, d], 200, BOTH);
  await midRound(r, people, { [a]: 1, [b]: 1, [c]: 0, [d]: 0 });
  play(r, people, S => dealt(S) && S.hand === 2 && S.seats[S.actor]?.uid === c);
  const { stack } = seatOf(r, c),
    fines = () => sums(db, 'Squid game fine.').sum;
  people[2].send({ t: 'leave' });
  await settle(r);
  assert.ok(seatOf(r, c).folded);
  assert.equal(balance(db, c), 800 + stack - 4, 'home at once, without the fine');
  assert.equal(r.c.S.squid.got[c], undefined);
  assert.deepEqual(r.c.S.squid.due, { [a]: 2, [b]: 2 });
  play(r, people, over);
  await settle(r);
  assert.ok(fines() >= 4);
  assert.deepEqual(r.c.S.squid.due, {});
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c, d]), 4000);
});

test('removed by the owner: no fine. Taking everything off the table first is no way round it', async () => {
  const [a, b, c, d] = ids('abcd'),
    { db, r, people } = await room([a, b, c, d], 200, BOTH);
  await midRound(r, people, { [a]: 2, [b]: 1, [c]: 0, [d]: 0 });
  // a whole number of buy-ins, so that all of it could be asked for
  const p = seatOf(r, d),
    q = seatOf(r, a);
  q.stack += p.stack - 200;
  p.stack = 200;
  p.chips = { 1: 0, 5: 0, 10: 0, 25: 8 };
  people[3].send({ t: 'money', delta: -200 });
  await settle(r);
  assert.equal(seatOf(r, d).stack, 200);
  assert.equal(people[3].ws.last('money').code, 'chips');
  const { stack } = seatOf(r, c);
  people[0].send({ t: 'cmd', name: 'kick', args: [c] });
  await settle(r);
  assert.equal(balance(db, c), 800 + stack);
  assert.equal(sums(db, 'Squid game fine.').n, 0);
});

test('a regular table plays what the lobby chose last; taking the chips home from there costs the same', async () => {
  const [uid] = ids('s'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    regular = '&create=1&bots=1&sb=1&bb=2',
    p = await sit(await open(r, '/solo', uid, regular + BOTH), r, 200);
  assert.deepEqual(r.c.S.rules, { squid: true, straddle: true });
  for (let i = 0; i < 500 && !over(r.c.S); i++)
    if (dealt(r.c.S) && r.c.S.seats[r.c.S.actor]?.uid === uid) p.act('fold');
    else runNextTimer();
  await settle(r);
  // back to it with the straddle off: from the next hand on
  await open(r, '/solo', uid, regular + '&squid=1&straddle=0');
  assert.deepEqual(r.c.S.rules, { squid: true, straddle: false });
  assert.ok(r.c.S.squid);
  // the lobby's own errand, bringing the chips home, says nothing about it
  const { S } = r.c;
  S.squid.got = Object.fromEntries(S.seats.map((q, i) => [bookKey(q), i % 3])); // yours is the first seat
  const stack = seatOf(r, uid).stack,
    fine = leaveFine(seatOf(r, uid), S);
  assert.equal(fine, 2 * (1 + 2 + 1 + 2));
  const errand = await open(r, '/solo', uid, '&sb=1&bb=2');
  assert.deepEqual(r.c.S.rules, { squid: true, straddle: false });
  errand.send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, uid), 800 + stack - fine);
  assert.equal(r.c.S.squid, null, 'the bots do not go on by themselves');
  await booksAreRight(db);
  assert.equal(player(db, uid).table_chips, 0);
});

test('the server starts again while everyone is on the way to a new seat: the next hand comes all the same', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids, 200, BOTH);
  play(r, people, S => S.street === 'idle' && !!S.drawn);
  await settle(r);
  assert.equal(r.c.S.squid, null);
  const { hand } = r.c.S,
    again = new Room(fakeCtx(r.ctx.store), { DB: db });
  await settle(again);
  const back = [];
  for (const uid of uids) back.push(await open(again, '/room/LEAVE', uid));
  play(again, back, S => S.hand === hand + 1 && dealt(S));
  assert.equal(again.c.S.squid.round, 1);
  assert.ok(runNextTimer());
});
