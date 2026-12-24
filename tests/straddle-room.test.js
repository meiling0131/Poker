// 抓位 at a server's table (server/room.js): the one it is up to is asked, only their answer counts, and friends never
// wait for good, whoever leaves, comes or drops out in between. A table of bots does.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, runNextTimer } from '../tools/headless.js';
import { fakeCtx, settle, tokenOf } from './fake-room.js';
import { Room, START, asked, database, dealt, ids, money, open, play, room, seatOf, sit } from './people.js';
const { NEXT_MS } = await import('../js/config.js');
const { setPlayer } = await import('../server/player.js');
const { seatWrite } = await import('../server/seat.js');

const ON = '&squid=0&straddle=1',
  [a, b, c, d, e] = ids('abcde');
// A room of these people, and its first hand about to be dealt, with `up` after the big blind
async function waiting(uids = [a, b, c, d], up = a) {
  const t = await room(uids, 200, ON),
    n = uids.length;
  // before them the big blind, the small blind, the button, and who had it last
  t.r.c.S.dealerKey = uids[(uids.indexOf(up) + 2 * n - 4) % n];
  while (!asked(t.r)) assert.ok(runNextTimer());
  assert.equal(asked(t.r), up);
  return t;
}
const upTo = (r, uid) => assert.equal(asked(r), uid);
const straddles = (r, uid) => assert.equal(r.c.S.seats[r.c.S.strPos]?.uid, uid);
const drop = (r, p) => {
  p.ws.closed = true;
  r.webSocketClose(p.ws);
};

test('what a page may say about it', () => {
  const act = x => seatWrite({ act: { type: 'str', hand: 3, turn: 9, ...x } }).act;
  assert.deepEqual(act({ n: 1 }), { type: 'str', n: 1, hand: 3, turn: 9 });
  assert.deepEqual(act({ n: 0 }), { type: 'str', n: 0, hand: 3, turn: 9 });
  assert.deepEqual(act({ n: 'x', to: 5 }), { type: 'str', n: 0, hand: 3, turn: 9 });
});

test('the first hand waits for the one after the big blind, and for nobody else', async () => {
  const { r, people } = await waiting();
  upTo(r, a);
  const { S } = r.c;
  assert.deepEqual([S.street, S.hand], ['idle', 0]);
  assert.ok(S.nextAt - Date.now() > 6000);
  people[1].straddle(1);
  people[0].straddle(1, S.ask.turn - 1);
  people[2].send({ t: 'seat', op: 'update', data: { emo: { e: '😂', n: 1 } } });
  advance(5000);
  upTo(r, a);
  people[0].straddle(1);
  assert.deepEqual([S.street, S.hand, S.ask], ['preflop', 1, null]);
  straddles(r, a);
  assert.equal(seatOf(r, a).bet, 4);
});

test('no, and no answer', async () => {
  for (const say of [0, null]) {
    const { r, people } = await waiting();
    if (say == null) advance(NEXT_MS + 10);
    else people[0].straddle(say);
    assert.ok(dealt(r.c.S));
    assert.equal(r.c.S.strPos, -1);
    assert.equal(r.c.S.seats[r.c.S.actor].uid, a, 'an ordinary hand');
  }
});

test('between two hands: asked at once, and the answer waits for the others to have seen the last one', async () => {
  const { r, people } = await waiting();
  play(r, people, S => S.street === 'done');
  const { S } = r.c,
    { nextAt } = S;
  upTo(r, b);
  advance(3000);
  people[1].straddle(1);
  assert.deepEqual([S.street, S.nextAt, S.ask.yes], ['done', nextAt, true]);
  people[1].straddle(0);
  assert.equal(S.ask.yes, true, 'once said it stays');
  advance(NEXT_MS - 3010);
  assert.equal(S.street, 'done');
  advance(20);
  assert.ok(dealt(S));
  straddles(r, b);
  // and the one after that says nothing
  while (S.street !== 'done') {
    const p = people.find(q => q.uid === S.seats[S.actor]?.uid);
    if (p) p.act(S.currentBet > seatOf(r, p.uid).bet ? 'fold' : 'check');
    else runNextTimer();
  }
  upTo(r, c);
  advance(NEXT_MS + 10);
  assert.ok(dealt(S));
  assert.equal(S.strPos, -1);
});

test('an answer that comes too late is never taken for something else', async () => {
  const { r, people } = await waiting();
  const { S } = r.c,
    { turn } = S.ask;
  advance(NEXT_MS + 10);
  assert.equal(S.seats[S.actor].uid, a, 'it is their turn now');
  const before = JSON.stringify(S.seats);
  people[0].straddle(1, turn);
  people[0].straddle(0, turn);
  assert.equal(JSON.stringify(S.seats), before);
  assert.equal(S.seats[S.actor].uid, a);
  people[0].act('call');
  assert.equal(seatOf(r, a).bet, 2);
});

test('the one who is asked leaves, is removed, or drops out: the next one is asked, with as much time', async () => {
  for (const how of ['leave', 'kick', 'drop']) {
    const { db, r, people } = await waiting([a, b, c, d, e], c);
    advance(5000);
    if (how === 'leave') people[2].send({ t: 'leave' });
    if (how === 'kick') people[0].send({ t: 'cmd', name: 'kick', args: [c] });
    if (how === 'drop') drop(r, people[2]);
    await settle(r);
    while (asked(r) !== d) {
      assert.ok(!dealt(r.c.S), how);
      assert.ok(runNextTimer());
    }
    assert.ok(r.c.S.nextAt - Date.now() > 6000);
    people[3].straddle(1);
    assert.ok(dealt(r.c.S));
    straddles(r, d);
    assert.equal(money(db, r, [a, b, c, d, e]), 5 * START);
  }
});

test('gone for good while the last hand is still on the table: the next one is asked at once', async () => {
  for (const how of ['leave', 'kick']) {
    const { r, people } = await waiting([a, b, c, d, e], b),
      { S } = r.c;
    play(r, people, S => S.street === 'done');
    upTo(r, c);
    const { nextAt } = S;
    if (how === 'leave') people[2].send({ t: 'leave' });
    else people[0].send({ t: 'cmd', name: 'kick', args: [c] });
    await settle(r);
    upTo(r, d);
    assert.deepEqual([S.street, S.nextAt], ['done', nextAt], how);
    people[3].straddle(1);
    while (!dealt(S)) assert.ok(runNextTimer());
    straddles(r, d);
  }
});

test('gone and back in time: still their choice', async () => {
  const { r, people } = await waiting();
  drop(r, people[0]);
  advance(1000);
  const again = await open(r, '/room/LEAVE', a);
  upTo(r, a);
  again.straddle(1);
  assert.ok(dealt(r.c.S));
  straddles(r, a);
});

test('somebody sits down in between: it is up to whoever comes after the big blind now', async () => {
  const { db, r, people } = await waiting([b, c, d], d), // who has the button, too
    { S } = r.c;
  await setPlayer(db, a, tokenOf(a), 'a');
  await sit(await open(r, '/room/LEAVE', a), r, 200);
  assert.deepEqual(S.seats.map(p => p.uid), [b, c, d, a]); // prettier-ignore
  people[2].straddle(1);
  while (!asked(r)) {
    assert.ok(!dealt(S), 'd has nothing to say any more');
    assert.ok(runNextTimer());
  }
  upTo(r, c);
  people[1].straddle(1);
  assert.ok(dealt(S));
  assert.equal(S.dealer, 2);
  assert.deepEqual(S.seats.map(p => p.bet), [2, 4, 0, 1]); // prettier-ignore
});

test('a third player between two hands: asked at once, or with the deal when there is little time left', async () => {
  for (const [left, street] of [
    [6000, 'done'],
    [3000, 'idle'],
  ]) {
    const { db, r, people } = await room([a, b], 200, ON),
      { S } = r.c;
    play(r, people, S => S.street === 'done');
    assert.equal(S.ask, null, 'two of them have nothing to choose');
    S.nextAt = Date.now() + left;
    await setPlayer(db, c, tokenOf(c), 'c');
    people.push(await sit(await open(r, '/room/LEAVE', c), r, 200));
    while (!asked(r)) {
      assert.ok(!dealt(S));
      assert.ok(runNextTimer());
    }
    assert.equal(S.street, street);
    assert.ok(S.nextAt - Date.now() >= 5000, 'time to think');
    const uid = asked(r);
    people.find(p => p.uid === uid).straddle(1);
    while (!dealt(S)) assert.ok(runNextTimer());
    straddles(r, uid);
  }
});

test('the server starts again: whoever was asked can still answer, before the deal and in the pause', async () => {
  for (const when of ['idle', 'done']) {
    const { db, r, people } = await waiting();
    if (when === 'done') play(r, people, S => S.street === 'done');
    const uid = asked(r),
      { hand } = r.c.S;
    await settle(r);
    const again = new Room(fakeCtx(r.ctx.store), { DB: db }),
      back = [];
    await settle(again);
    for (const u of [a, b, c, d]) back.push(await open(again, '/room/LEAVE', u));
    while (asked(again) !== uid) {
      assert.ok(again.c.S.hand === hand, 'nothing is dealt without them');
      assert.ok(runNextTimer());
    }
    back.find(p => p.uid === uid).straddle(1);
    while (again.c.S.hand === hand) assert.ok(runNextTimer());
    straddles(again, uid);
    assert.equal(money(db, again, [a, b, c, d]), 4 * START);
  }
});

test('the server starts again and nobody says anything: the hand comes all the same', async () => {
  // everyone has to connect again, or their connections outlive it
  for (const lost of [true, false]) {
    const { db, r } = await waiting();
    await settle(r);
    const again = new Room(lost ? fakeCtx(r.ctx.store) : r.ctx, { DB: db });
    await settle(again);
    if (lost) for (const u of [a, b, c, d]) await open(again, '/room/LEAVE', u);
    else upTo(again, a);
    for (let i = 0; i < 200 && !dealt(again.c.S); i++) runNextTimer();
    assert.ok(dealt(again.c.S));
    assert.equal(again.c.S.strPos, -1);
  }
});

test('the others drop out while one is asked: when they are back the table goes on', async () => {
  const { r, people } = await waiting();
  for (const p of people.slice(1)) drop(r, p);
  advance(20000);
  assert.deepEqual([r.c.S.street, r.c.S.ask], ['idle', null], 'nobody to play with');
  for (const u of [b, c, d]) await open(r, '/room/LEAVE', u);
  play(r, people, S => dealt(S));
  straddles(r, a);
});

test('the last hand of the day asks nobody about another', async () => {
  const { r, people } = await waiting();
  play(r, people, dealt);
  r.c.S.closing = true;
  play(r, people, S => S.street === 'done');
  assert.equal(r.c.S.ask, null);
});

test('a regular table waits before the deal too: over a restart, a dropped line, and as long as it takes', async () => {
  const [uid] = ids('s'),
    db = await database([uid]),
    path = '&create=1&bots=1&sb=1&bb=2' + ON;
  let r = new Room(fakeCtx(), { DB: db }),
    p = await open(r, '/solo', uid, path);
  r.c.S.dealerKey = r.c.S.seats[3].id; // so the next button is in seat 4, and the first hand yours to straddle
  await sit(p, r, 200);
  const stays = () => {
    while (!asked(r)) assert.ok(runNextTimer());
    advance(60000);
    upTo(r, uid);
    assert.deepEqual([r.c.S.street, r.c.S.hand, r.c.S.nextAt], ['idle', 0, 0]);
  };
  stays();
  await settle(r);
  // the server slept and wakes up with the page still there; then a new version hangs up on it
  for (const ctx of [r.ctx, fakeCtx(r.ctx.store)]) {
    r = new Room(ctx, { DB: db });
    await settle(r);
    if (!r.here(uid)) p = await open(r, '/solo', uid, path);
    stays();
  }
  drop(r, p);
  advance(60000);
  p = await open(r, '/solo', uid, path);
  stays();
  p.straddle(1);
  assert.equal(r.c.S.hand, 1);
  straddles(r, uid);
});

test('a regular table: both buttons deal, and only yours', async () => {
  const [uid] = ids('s'),
    db = await database([uid]),
    r = new Room(fakeCtx(), { DB: db }),
    path = '&create=1&bots=1&sb=1&bb=2',
    p = await sit(await open(r, '/solo', uid, path + ON), r, 200),
    { S } = r.c,
    next = () => p.send({ t: 'cmd', name: 'next' });
  const seen = { yes: 0, no: 0, others: 0 };
  let say = 1;
  for (let i = 0; i < 6000 && (!seen.others || seen.yes < 3 || seen.no < 3); i++) {
    if (S.street === 'done') {
      const mine = asked(r) === uid,
        { hand } = S;
      assert.ok(mine || !S.ask, 'the bots need no asking');
      if (!seatOf(r, uid).stack) {
        p.send({ t: 'money', delta: 200 });
        await settle(r);
        continue;
      }
      if (mine && say) p.straddle(1);
      else next();
      assert.equal(S.hand, hand + 1);
      if (mine) {
        assert.equal(S.seats[S.strPos] === seatOf(r, uid), !!say);
        seen[say ? 'yes' : 'no']++;
        say = 1 - say;
      } else seen.others++;
    } else if (asked(r) === uid)
      p.straddle(0); // the first hand
    else if (dealt(S) && S.seats[S.actor]?.uid === uid) p.act('fold');
    else assert.ok(runNextTimer());
  }
  assert.ok(seen.yes >= 3 && seen.no >= 3 && seen.others, JSON.stringify(seen));
  // back to it with the straddle off: the question is off the table too
  while (!(S.street === 'done' && asked(r) === uid)) {
    if (S.street === 'done') next();
    else if (dealt(S) && S.seats[S.actor]?.uid === uid) p.act('fold');
    else assert.ok(runNextTimer());
  }
  drop(r, p);
  const back = await open(r, '/solo', uid, path + '&squid=0&straddle=0');
  assert.equal(S.ask, null);
  drop(r, back);
  await open(r, '/solo', uid, path + ON);
  upTo(r, uid);
});
