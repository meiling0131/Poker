// The squid game and the straddle at a server's table (server/room.js): the table plays what the lobby chose, a fine is
// written down like every other chip, and whoever gets up without a squid pays it, once.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { fakeCtx, settle, tokenOf } from './fake-room.js';
import {
  Room,
  START,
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
const { csum } = await import('../js/chips.js');
const { checkBooks } = await import('../server/audit.js');
const { completeBuy, openMove } = await import('../server/bank.js');
const { setPlayer } = await import('../server/player.js');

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
    { db, r, people } = await room(uids, 600, BOTH);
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
    assert.equal(money(db, r, uids), 4 * START);
    for (const p of S.seats) assert.equal(player(db, p.uid).table_chips, p.stack - leaveFine(p, S));
    for (const p of people) if (!seatOf(r, p.uid).stack) await sit(p, r, 600);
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
    { db, r, people } = await room([a, b, c, d], 600, BOTH);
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
  assert.equal(balance(db, c), START - 600 + promised);
  assert.equal(seatOf(r, a).stack, had[a] + 12, 'six sevenths of it');
  assert.equal(seatOf(r, b).stack, had[b] + 2);
  assert.equal(seatOf(r, d).stack, had[d]);
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c, d]), 4 * START);
  // someone with a squid just goes, and their squids are out of the game
  people[1].send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, b), START - 600 + had[b] + 2);
  assert.equal(fineNow(r.c.S), 12);
  assert.equal(player(db, d).table_chips, had[d] - 12, 'what getting up costs the others is less by then');
});

test('a fine of more than they have: getting up takes it all, but until then the lobby offers the way back', async () => {
  const [a, b, c] = ids('abc'),
    { db, r, people } = await room([a, b, c], 600, BOTH);
  await midRound(r, people, { [a]: 15, [b]: 1, [c]: 0 });
  const p = seatOf(r, c); // who has lost most of it to a
  seatOf(r, a).stack += p.stack - 40;
  Object.assign(p, { stack: 40, chips: { 1: 0, 5: 0, 10: 4, 25: 0 } });
  assert.ok(fineNow(r.c.S) > 40);
  r.syncChips();
  await settle(r);
  assert.equal(player(db, c).table_chips, 1);
  people[2].send({ t: 'leave' });
  await settle(r);
  assert.equal(balance(db, c), START - 600);
  assert.equal(player(db, c).table_chips, 0);
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c]), 3 * START);
});

test('getting up in the middle of a hand: the others get the fine when it ends', async () => {
  const [a, b, c, d] = ids('abcd'),
    { db, r, people } = await room([a, b, c, d], 600, BOTH);
  await midRound(r, people, { [a]: 1, [b]: 1, [c]: 0, [d]: 0 });
  play(r, people, S => dealt(S) && S.hand === 2 && S.seats[S.actor]?.uid === c);
  const { stack } = seatOf(r, c),
    fines = () => sums(db, 'Squid game fine.').sum;
  people[2].send({ t: 'leave' });
  await settle(r);
  assert.ok(seatOf(r, c).folded);
  assert.equal(balance(db, c), START - 600 + stack - 4, 'home at once, without the fine');
  assert.equal(r.c.S.squid.got[c], undefined);
  assert.deepEqual(r.c.S.squid.due, { [a]: 2, [b]: 2 });
  play(r, people, over);
  await settle(r);
  assert.ok(fines() >= 4);
  assert.deepEqual(r.c.S.squid.due, {});
  await booksAreRight(db);
  assert.equal(money(db, r, [a, b, c, d]), 4 * START);
});

test('removed by the owner: no fine. Taking everything off the table first is no way round it', async () => {
  const [a, b, c, d] = ids('abcd'),
    { db, r, people } = await room([a, b, c, d], 600, BOTH);
  await midRound(r, people, { [a]: 2, [b]: 1, [c]: 0, [d]: 0 });
  // a whole number of buy-ins, so that all of it could be asked for
  const p = seatOf(r, d),
    q = seatOf(r, a);
  q.stack += p.stack - 600;
  p.stack = 600;
  p.chips = { 1: 0, 5: 0, 10: 0, 25: 24 };
  people[3].send({ t: 'money', delta: -600 });
  await settle(r);
  assert.equal(seatOf(r, d).stack, 600);
  assert.equal(people[3].ws.last('money').code, 'chips');
  const { stack } = seatOf(r, c);
  people[0].send({ t: 'cmd', name: 'kick', args: [c] });
  await settle(r);
  assert.equal(balance(db, c), START - 600 + stack);
  assert.equal(sums(db, 'Squid game fine.').n, 0);
});

test('a regular table plays what the lobby chose last; taking the chips home from there costs the same', async () => {
  const [uid] = ids('s'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    regular = '&create=1&bots=1&sb=1&bb=2',
    p = await sit(await open(r, '/solo', uid, regular + BOTH), r, 600);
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
  assert.equal(balance(db, uid), START - 600 + stack - fine);
  assert.equal(r.c.S.squid, null, 'the bots do not go on by themselves');
  await booksAreRight(db);
  assert.equal(player(db, uid).table_chips, 0);
});

test('a squid table takes three times the buy-in, and its bots bring as much', async () => {
  for (const [stakes, buy] of [
    ['&sb=1&bb=2', 600],
    ['&sb=2&bb=5', 1500],
    ['&sb=5&bb=10', 3000],
  ]) {
    const [uid] = ids('s'),
      db = await database([uid]),
      r = new Room(fakeCtx(), { DB: db }),
      p = await sit(await open(r, '/solo', uid, '&create=1&bots=1&squid=1' + stakes), r, buy / 3);
    assert.equal(p.ws.last('money').code, 'amount');
    assert.equal(balance(db, uid), START);
    p.send({ t: 'money', delta: buy });
    await settle(r);
    assert.equal(balance(db, uid), START - buy);
    for (let i = 0; i < 200 && !dealt(r.c.S); i++) runNextTimer();
    for (const q of r.c.S.seats) assert.equal(q.stack + q.total, buy);
    await settle(r);
    assert.equal(sums(db, 'Bot buy-in.').sum, 6 * buy);
  }
});

// a friends room where a round is over and somebody has less than they came with, but not nothing
async function roundOver(uids) {
  const { db, r, people } = await room(uids, 600, '&squid=1'),
    short = () => r.c.S.seats.find(p => p.stack > 0 && p.stack < 600);
  for (let n = 0; n < 200; n++) {
    play(r, people, S => over(S) && S.hand > n);
    await settle(r);
    if (r.c.S.squid.over && short()) break;
    for (const p of people) if (!seatOf(r, p.uid).stack && balance(db, p.uid) >= 600) await sit(p, r, 600);
  }
  const uid = short().uid;
  return { db, r, people, uid, me: people.find(p => p.uid === uid) };
}

test('making a stack up between two rounds: the server takes just what is missing, once, out of the balance', async () => {
  const uids = ids('abc'),
    { db, r, uid, me } = await roundOver(uids),
    had = balance(db, uid),
    need = 600 - seatOf(r, uid).stack,
    all = money(db, r, uids);
  for (const other of [need - 1, need + 1, -need]) {
    me.send({ t: 'money', delta: other });
    await settle(r);
    assert.equal(me.ws.last('money').code, 'amount');
  }
  db.sql.prepare('UPDATE players SET balance = ? WHERE id = ?').run(need - 1, uid);
  me.send({ t: 'money', delta: need });
  await settle(r);
  assert.equal(me.ws.last('money').code, 'funds');
  db.sql.prepare('UPDATE players SET balance = ? WHERE id = ?').run(had, uid);
  me.send({ t: 'money', delta: need });
  me.send({ t: 'money', delta: need }); // tapped twice
  await settle(r);
  const p = seatOf(r, uid);
  assert.deepEqual([p.stack, csum(p.chips), p.moneyReq || 0], [600, 600, 0]);
  assert.equal(balance(db, uid), had - need);
  assert.equal(player(db, uid).table_chips, 600);
  assert.equal(r.c.S.ledger[0].amt, need);
  assert.equal(money(db, r, uids), all);
  await booksAreRight(db);
});

test('a stack made up just as the next hand is dealt: held back until it is over, and never lost', async () => {
  for (const leaves of [false, true]) {
    const uids = ids('abc'),
      { db, r, people, uid, me } = await roundOver(uids),
      need = 600 - seatOf(r, uid).stack,
      all = money(db, r, uids);
    // the database takes its time
    let answer, asked;
    const slow = new Promise(resolve => (answer = resolve)),
      waits = new Promise(resolve => (asked = resolve)),
      batch = db.batch;
    db.batch = async list => {
      if (list.some(s => /SET balance=balance-/.test(s.q))) {
        asked();
        await slow;
      }
      return batch(list);
    };
    me.send({ t: 'money', delta: need });
    await waits;
    play(r, people, S => dealt(S) && S.seats[S.actor]?.uid === uid);
    const { stack, total } = seatOf(r, uid);
    answer();
    await settle(r);
    assert.equal(seatOf(r, uid).stack, stack, 'nobody gets chips in the middle of a hand');
    assert.equal(player(db, uid).table_chips, stack + need + total - leaveFine(seatOf(r, uid), r.c.S));
    if (leaves) me.send({ t: 'leave' });
    else play(r, people, over);
    await settle(r);
    if (leaves) assert.equal(seatOf(r, uid).stack, 0);
    else assert.ok(r.c.S.ledger.some(l => l.k === uid && l.kind === 'buy' && l.amt === need));
    play(r, people, over);
    await settle(r);
    assert.equal(money(db, r, uids), all);
    await booksAreRight(db);
  }
});

test('the squid game switched on while a buy-in waits for the end of a hand: it is worth what was paid for it', async () => {
  const [uid] = ids('w'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    regular = '&create=1&bots=1&sb=1&bb=2',
    p = await sit(await open(r, '/solo', uid, regular), r, 200);
  play(r, [p], S => dealt(S) && S.seats[S.actor]?.uid === uid);
  p.send({ t: 'money', delta: 200 });
  await settle(r);
  assert.equal(seatOf(r, uid).moneyReq, 200);
  await open(r, '/solo', uid, regular + '&squid=1');
  assert.equal(r.buy, 600);
  const { stack } = seatOf(r, uid);
  p.act('fold');
  await settle(r);
  assert.equal(seatOf(r, uid).stack, stack + 200);
  assert.equal(balance(db, uid), START - 400);
  await booksAreRight(db);
});

test('waiting for a seat in a squid room: what was paid is there when a seat is', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids.slice(0, 2), 600, '&squid=1');
  await setPlayer(db, uids[2], tokenOf(uids[2]), 'c');
  play(r, people, dealt);
  const late = await sit(await open(r, '/room/LEAVE', uids[2]), r, 600);
  assert.equal(seatOf(r, uids[2]), undefined);
  assert.deepEqual([r.held[uids[2]], balance(db, uids[2])], [600, START - 600]);
  // its page says who it is once more, as after a dropped line: what it says it has paid counts for nothing, here or later
  const claim = { t: 'seat', op: 'set', data: { name: 'c', join: true, act: null, buyN: 5, paid: 9999 } };
  late.send(claim);
  play(r, people, S => over(S) || S.seats.length > 2);
  play(r, [...people, late], S => S.seats.length > 2 && dealt(S));
  const p = seatOf(r, uids[2]);
  assert.equal(p.stack + p.total, 600);
  late.send(claim);
  assert.equal(p.stack + p.total + (p.moneyWait || 0), 600);
  await settle(r);
  assert.equal(money(db, r, uids), 3 * START);
  await booksAreRight(db);
});

test('a room saved when buy-ins were counted: what was on its way is still worth what was paid for it', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids.slice(0, 2));
  await setPlayer(db, uids[2], tokenOf(uids[2]), 'c');
  play(r, people, dealt);
  // one buy-in of 200 held back for somebody who is playing, one paid by somebody waiting for a seat
  const { S, SEATDOCS } = r.c;
  S.rules = { squid: true };
  for (const uid of uids.slice(1))
    await completeBuy(db, await openMove(db, uid, 200, Date.now()), Date.now(), 'LEAVE');
  seatOf(r, uids[1]).qBuy = 1;
  SEATDOCS[uids[2]] = { name: 'c', join: true, buyN: 1, cashN: 0, t: Date.now() };
  r.held[uids[2]] = 200;
  r.after();
  await settle(r);
  const again = new Room(fakeCtx(r.ctx.store), { DB: db });
  await settle(again);
  const back = [];
  for (const uid of uids) back.push(await open(again, '/room/LEAVE', uid));
  play(again, back, S => over(S) && S.seats.length > 2);
  assert.equal(seatOf(again, uids[2]).stack, 200);
  await settle(again);
  assert.equal(money(db, again, uids), 3 * START);
  await booksAreRight(db);
});

test('the server starts again while everyone is on the way to a new seat: the next hand comes all the same', async () => {
  const uids = ids('abc'),
    { db, r, people } = await room(uids, 600, BOTH);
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
