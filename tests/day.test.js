// The day's close (server/day.js and the rooms' alarms in server/room.js) on a fake Eastern clock:
// 23:55 no new hands and tables close, 00:00 overtime, 00:05 a hand still running is called off, then the
// leaderboard and the closing day's rows deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
import { fakeCtx, lastSocket, settle, tokenOf } from './fake-room.js';

// the clock: Date.now() is whatever the test says; ET(...) is an Eastern wall time during daylight saving
let NOW = Date.parse('2026-10-15T12:00:00-04:00');
Date.now = () => NOW;
const ET = s => Date.parse(`${s}-04:00`);

const { Room } = await import('../server/room.js');
const { BETTING, START_CASH: START } = await import('../js/config.js');
const { cancelHand } = await import('../js/engine.js');
const { fakeD1 } = await import('./fake-d1.js');
const { setPlayer, getPlayer } = await import('../server/player.js');
const { seedBots } = await import('../server/bots.js');
const { settleLeave } = await import('../server/bank.js');
const { dayTick, dayOpen, stage } = await import('../server/day.js');
const { dayPhase } = await import('../js/util.js');

const balance = (db, uid) => db.sql.prepare('SELECT balance FROM players WHERE id = ?').get(uid)?.balance;
const rows = (db, q) => db.rows(q).map(r => ({ ...r }));

async function solo(db, uid) {
  assert.ok((await setPlayer(db, uid, tokenOf(uid), uid.slice(1, 5))).player, 'named');
  const r = new Room(fakeCtx(), { DB: db });
  await r.fetch({
    url: `https://verve.test/solo?uid=${uid}&token=${tokenOf(uid)}&create=1&bots=1&sb=1&bb=2`,
  });
  const ws = r.ctx.getWebSockets().at(-1);
  const send = m => r.webSocketMessage(ws, JSON.stringify(m));
  const money = async delta => {
    send({ t: 'money', delta });
    await settle(r);
    return ws.last('money');
  };
  send({ t: 'seat', op: 'set', data: { name: uid.slice(1, 5), join: true, t: 1, act: null } });
  return { r, ws, send, money, me: () => r.c.S.seats.find(p => p.uid === uid) };
}
function deal(t) {
  for (let i = 0; i < 200 && !BETTING.includes(t.r.c.S.street); i++) {
    t.send({ t: 'cmd', name: 'next', args: [] });
    runNextTimer();
  }
}
// a player still thinking: play the table on to their turn, then stop their clock. The 45s clock runs on
// the virtual timers every table shares, so a long hand at another table would otherwise run it out.
function thinking(t, uid) {
  for (
    let i = 0;
    i < 500 && BETTING.includes(t.r.c.S.street) && t.r.c.S.seats[t.r.c.S.actor]?.uid !== uid;
    i++
  )
    runNextTimer();
  clearTimeout(t.r.c.TT);
}
// play on (the player folds when asked) until the hand is over
async function finishHand(t, uid) {
  for (let guard = 0; guard < 5000 && t.r.c.S.street !== 'done'; guard++) {
    const live = t.ws.last('table')?.S;
    if (live && BETTING.includes(live.street) && live.actor >= 0 && live.seats[live.actor].uid === uid) {
      t.send({
        t: 'seat',
        op: 'update',
        data: { act: { type: 'fold', to: 0, turn: live.turn, hand: live.hand } },
      });
      continue;
    }
    runNextTimer();
  }
  await settle(t.r);
}

test('the clock: closing 23:55–24:00, overtime 00:00–00:05, open otherwise', () => {
  assert.equal(dayPhase(ET('2026-10-15T23:54:59')), 'open');
  assert.equal(dayPhase(ET('2026-10-15T23:55:00')), 'closing');
  assert.equal(dayPhase(ET('2026-10-16T00:00:00')), 'overtime');
  assert.equal(dayPhase(ET('2026-10-16T00:05:00')), 'open');
  assert.equal(dayOpen({ closed_day: '2026-10-14' }, ET('2026-10-15T12:00:00')), true);
  assert.equal(dayOpen({ closed_day: '2026-10-14' }, ET('2026-10-15T23:56:00')), false, 'closing');
  assert.equal(
    dayOpen({ closed_day: '2026-10-14' }, ET('2026-10-16T00:01:00')),
    false,
    'the 15th has not been closed yet',
  );
  assert.equal(dayOpen({ closed_day: '2026-10-15' }, ET('2026-10-16T00:01:00')), true);
});

test('staging keeps every bot tied on the top score; a higher score clears the rest', async () => {
  const db = fakeD1();
  await stage(db, 'ua', 1200);
  await stage(db, 'ub', 1200);
  await stage(db, 'uc', 900);
  assert.deepEqual(
    rows(db, 'SELECT player_id FROM staging ORDER BY player_id').map(r => r.player_id),
    ['ua', 'ub'],
  );
  await stage(db, 'ua', 1500);
  assert.deepEqual(rows(db, 'SELECT player_id, score FROM staging'), [{ player_id: 'ua', score: 1500 }]);
  await stage(db, 'ubot000000000joe', 1500);
  assert.equal(rows(db, 'SELECT * FROM staging').length, 2);
});

test('a night: tables close at 23:55, an overtime hand that finishes counts, one still running at 00:05 is called off', async () => {
  NOW = ET('2026-10-15T23:40:00');
  const db = fakeD1();
  await seedBots(db);
  assert.deepEqual(await dayTick(db), [], 'first run: today is open');
  const A = 'udaya00000000001',
    B = 'udayb00000000002',
    C = 'udayc00000000003',
    I = 'udayi00000000004';
  const a = await solo(db, A),
    b = await solo(db, B),
    c = await solo(db, C);
  assert.ok(await setPlayer(db, I, tokenOf(I), 'idle'), 'a player who never sits down');
  for (const t of [a, b, c]) assert.equal((await t.money(400)).done, 400);

  // A plays a hand at 23:50 and is between hands at 23:55
  NOW = ET('2026-10-15T23:50:00');
  deal(a);
  await finishHand(a, A);
  // B and C are mid-hand when 23:55 comes
  NOW = ET('2026-10-15T23:54:00');
  deal(b);
  deal(c);
  thinking(b, B);
  thinking(c, C);
  assert.ok(BETTING.includes(b.r.c.S.street) && BETTING.includes(c.r.c.S.street));

  NOW = ET('2026-10-15T23:55:00');
  const aStack = a.me().stack;
  assert.deepEqual(
    (await dayTick(db)).map(d => d[0]),
    ['close'],
  );
  for (const t of [a, b, c]) t.r.tick(NOW);
  await settle(a.r);
  await settle(b.r);
  await settle(c.r);
  assert.ok(a.r.c.S.closed, 'A was between hands: the table closes at once');
  assert.ok(a.ws.last('closed'), 'and A is sent to the lobby');
  assert.equal(a.me().stack, 0);
  assert.equal(balance(db, A), START - 400 + aStack, "A's stack went home");
  assert.ok(b.r.c.S.closing && !b.r.c.S.closed, 'B is mid-hand: the table is closing');
  b.send({ t: 'cmd', name: 'next', args: [] });
  assert.equal(
    rows(db, 'SELECT COUNT(*) AS n FROM players WHERE is_previous_day = 0 AND is_bot = 0')[0].n,
    0,
    "every person is the closing day's",
  );
  assert.equal(
    rows(db, 'SELECT COUNT(*) AS n FROM players WHERE is_previous_day = 1 AND is_bot = 1')[0].n,
    0,
    'bots are never marked',
  );
  assert.equal(
    (await setPlayer(db, 'udayn00000000005', tokenOf('udayn00000000005'), 'late')).error,
    'closing',
    'no names while the day closes',
  );
  const late = new Room(fakeCtx(), { DB: db });
  await late.fetch({ url: `https://verve.test/solo?uid=${I}&token=${tokenOf(I)}&create=1&bots=1&sb=1&bb=2` });
  assert.equal(lastSocket().last('error').code, 'closing', 'no new tables while the day closes');

  // 00:00: both still playing, so both are overtime. The new day opens.
  NOW = ET('2026-10-16T00:00:30');
  b.r.tick(NOW);
  c.r.tick(NOW);
  assert.ok(b.r.c.S.overtime && c.r.c.S.overtime, 'the browsers show 超时牌桌');
  const N = 'udayn00000000005';
  assert.ok((await setPlayer(db, N, tokenOf(N), 'new')).player, 'the new day takes names');
  assert.equal(
    (await getPlayer(db, A, tokenOf(A))).old,
    true,
    "A's row is the old day's: the browser starts a new id",
  );
  const n = await solo(db, N);
  assert.equal((await n.money(200)).done, 200);
  NOW = ET('2026-10-16T00:01:00');
  deal(n);
  await finishHand(n, N);

  // B's hand finishes in overtime: it counts for the closing day
  NOW = ET('2026-10-16T00:02:00');
  const bHand = b.r.hand && b.r.hand.id;
  await finishHand(b, B);
  await settle(b.r);
  assert.ok(b.r.c.S.closed && b.ws.last('closed'), "B's table closed once the hand ended");
  assert.equal(
    rows(db, `SELECT COUNT(*) AS n FROM games WHERE game_id = '${bHand}' AND is_previous_day = 1`)[0].n,
    7,
    "B's overtime hand is the old day's, games rows and all",
  );

  // 00:05: C's hand is still running: called off, every bet back
  const cBefore = c.me().stack + c.me().total,
    cHand = c.r.hand.id;
  NOW = ET('2026-10-16T00:05:00');
  c.r.tick(NOW);
  await settle(c.r);
  assert.ok(c.r.c.S.closed && c.ws.last('closed'));
  assert.equal(
    rows(db, `SELECT COUNT(*) AS n FROM games WHERE game_id = '${cHand}'`)[0].n,
    0,
    'a called-off hand writes no games rows',
  );
  assert.equal(
    rows(
      db,
      `SELECT SUM(CASE WHEN receiver_id = ref THEN amount ELSE -amount END) AS left FROM transactions WHERE ref = '${cHand}'`,
    )[0].left,
    0,
    'every chip went back',
  );
  assert.equal(balance(db, C), START - 400 + cBefore, 'C has their stack and their bets back');

  // 00:06: the books, the leaderboard, and the closing day's rows go
  const staged = rows(db, 'SELECT * FROM staging');
  assert.ok(staged.length && staged.every(s => s.player_id.startsWith('ubot')));
  // C and the idle one have not played a hand to its end: neither is ranked
  const top = Math.max(...staged.map(s => s.score), ...[A, B].map(uid => balance(db, uid)));
  const nTx = rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE is_previous_day = 0`)[0].n;
  NOW = ET('2026-10-16T00:06:00');
  const done = await dayTick(db);
  assert.deepEqual(
    done.map(d => d[0]),
    ['finish'],
  );
  assert.deepEqual(done[0][2].books.fixed, []);
  const board = rows(db, 'SELECT * FROM leaderboard');
  assert.deepEqual([...new Set(board.map(r => r.period))].sort(), ['all_time', 'month', 'week', 'yesterday']);
  assert.ok(board.every(r => r.balance === top && r.day === '2026-10-15'));
  for (const tbl of ['games', 'stats', 'transactions'])
    assert.equal(
      rows(db, `SELECT COUNT(*) AS n FROM ${tbl} WHERE is_previous_day = 1`)[0].n,
      0,
      `${tbl}: the old day is gone`,
    );
  assert.deepEqual(
    rows(db, 'SELECT id FROM players WHERE is_bot = 0').map(r => r.id),
    [N],
    "only the new day's player is left",
  );
  assert.equal(balance(db, N), START - 200, "the new day's money is untouched, less the 200 on the table");
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM transactions')[0].n, nTx, 'and so are its transactions');
  assert.ok(
    rows(db, 'SELECT COUNT(*) AS n FROM games WHERE is_previous_day = 0')[0].n > 0,
    'and so are its hands',
  );
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM staging')[0].n, 0);
  assert.deepEqual(await dayTick(db), [], 'nothing more to do today');
  NOW = ET('2026-10-16T23:55:00');
  assert.deepEqual(
    (await dayTick(db)).map(d => d[0]),
    ['close'],
    'the next night closes the 16th',
  );
});

test('the next day, a browser that kept its id comes back to its regular table: a fresh one, not "closing"', async () => {
  NOW = ET('2026-10-20T22:00:00');
  const db = fakeD1();
  await seedBots(db);
  await dayTick(db);
  const U = 'udayr00000000001';
  const t = await solo(db, U);
  assert.equal((await t.money(400)).done, 400);
  deal(t);
  await finishHand(t, U);
  NOW = ET('2026-10-20T23:55:00');
  await dayTick(db);
  t.r.tick(NOW);
  await settle(t.r);
  assert.ok(t.r.c.S.closed, 'the table closed for the night');
  // the next afternoon: the browser missed 00:00-00:06, so it still has yesterday's id, whose row is gone
  NOW = ET('2026-10-21T13:00:00');
  await dayTick(db);
  assert.equal(
    rows(db, `SELECT COUNT(*) AS n FROM players WHERE id = '${U}'`)[0].n,
    0,
    "yesterday's row is gone",
  );
  assert.ok((await setPlayer(db, U, tokenOf(U), 'back')).player, "a new day's row");
  await t.r.fetch({ url: `https://verve.test/solo?uid=${U}&token=${tokenOf(U)}&create=1&bots=1&sb=1&bb=2` });
  assert.equal(lastSocket().last('error'), null, 'not turned away with "closing"');
  assert.ok(t.r.c.S && !t.r.c.S.closed && !t.r.c.S.closing, 'a fresh table');
  assert.equal(
    t.r.c.S.seats.find(p => p.uid === U).stack,
    0,
    "nothing carried over: buy in from today's balance",
  );
  assert.ok(
    t.r.c.S.seats.filter(p => p.kind === 'bot').every(p => p.stack === 0 && p.total === 0),
    'the bots start over too',
  );
});

// a friends room at 1/2 with everybody in it, bought in for 200; the first one opened it
async function friends(db, r, code, uids, pw = '') {
  const people = [];
  for (const uid of uids) {
    assert.ok((await setPlayer(db, uid, tokenOf(uid), uid.slice(-3))).player);
    people.push(await enter(r, code, uid, (people.length ? '' : '&create=1&sb=1&bb=2') + pw));
    people.at(-1).send({ t: 'seat', op: 'set', data: { name: uid.slice(-3), join: true, act: null } });
    people.at(-1).send({ t: 'money', delta: 200 });
    await settle(r);
  }
  return people;
}
async function enter(r, code, uid, more = '') {
  await r.fetch({ url: `https://verve.test/room/${code}?uid=${uid}&token=${tokenOf(uid)}${more}` });
  const ws = lastSocket();
  return { uid, ws, send: m => r.webSocketMessage(ws, JSON.stringify(m)) };
}
const hangUp = (r, people) => {
  for (const p of people) {
    p.ws.close();
    r.webSocketClose(p.ws);
  }
};

test('a hand that ends between 23:55:00 and the minute job: the day still closes, and the hand is counted', async () => {
  NOW = ET('2026-10-23T23:50:00');
  const db = fakeD1();
  await seedBots(db);
  await dayTick(db);
  const U = 'udaym00000000001';
  const t = await solo(db, U);
  await t.money(400);
  deal(t);
  await finishHand(t, U);
  deal(t);
  NOW = ET('2026-10-23T23:55:00');
  t.r.tick(NOW);
  await finishHand(t, U); // written for the closing day, whose other hands are not marked yet
  assert.deepEqual(
    rows(db, `SELECT is_previous_day AS old, hands FROM stats WHERE player_id = '${U}' ORDER BY old`),
    [
      { old: 0, hands: 1 },
      { old: 1, hands: 1 },
    ],
  );
  NOW = ET('2026-10-23T23:55:30');
  assert.deepEqual(
    (await dayTick(db)).map(d => d[0]),
    ['close'],
  );
  NOW = ET('2026-10-24T00:06:10');
  const [[what, , done]] = await dayTick(db);
  assert.equal(what, 'finish');
  assert.ok(done.books.stats.includes(U), 'counted again from the hands');
  assert.ok(dayOpen(rows(db, 'SELECT * FROM day_state')[0], NOW));
});

test("rows written late under yesterday's id go with it, instead of holding up the clean-up", async () => {
  NOW = ET('2026-10-24T23:50:00');
  const db = fakeD1();
  await seedBots(db);
  await dayTick(db);
  const U = 'udayz00000000001';
  assert.ok((await setPlayer(db, U, tokenOf(U), 'late')).player);
  NOW = ET('2026-10-24T23:55:10');
  await dayTick(db);
  db.sql.prepare("INSERT INTO games (game_id, player_id, mode) VALUES ('glate', ?, 'regular')").run(U);
  db.sql.prepare("INSERT INTO stats (player_id, day, hands) VALUES (?, '2026-10-25', 1)").run(U);
  NOW = ET('2026-10-25T00:06:10');
  assert.deepEqual(
    (await dayTick(db)).map(d => d[0]),
    ['finish'],
  );
  assert.equal(rows(db, `SELECT COUNT(*) AS n FROM players WHERE id = '${U}'`)[0].n, 0);
});

test("after midnight yesterday's player comes back only to finish their hand", async () => {
  NOW = ET('2026-10-25T23:50:00');
  const db = fakeD1();
  await seedBots(db);
  await dayTick(db);
  const A = 'udayo00000000001',
    B = 'udayo00000000002';
  const a = await solo(db, A);
  await a.money(400);
  await setPlayer(db, B, tokenOf(B), 'b');
  deal(a);
  thinking(a, A);
  NOW = ET('2026-10-25T23:55:00');
  await dayTick(db);
  a.r.tick(NOW);
  NOW = ET('2026-10-26T00:01:00');
  const at = (r, uid) =>
    r.fetch({ url: `https://verve.test/solo?uid=${uid}&token=${tokenOf(uid)}&create=1&bots=1&sb=1&bb=2` });
  await at(a.r, A);
  assert.equal(lastSocket().last('error'), null, 'their hand is still on');
  await at(new Room(fakeCtx(), { DB: db }), B);
  assert.equal(lastSocket().last('error').code, 'closing', 'no new table for them');
});

test('a friends room on a new day: empty, with its stakes, games and password, and it belongs to the first one in', async () => {
  NOW = ET('2026-10-26T22:00:00');
  const db = fakeD1(),
    ctx = fakeCtx(),
    r = new Room(ctx, { DB: db }),
    pw = '&pw=' + 'f'.repeat(64);
  await dayTick(db);
  const ids = d => ['a', 'b', 'c'].map(x => `ufriend00000${d}00${x}`),
    here = await friends(db, r, 'NIGHT', ids(1), pw + '&squid=1');
  hangUp(r, here);
  // the last one is gone, and their time away is up: the seats are given up, and the night still comes
  NOW = ET('2026-10-26T22:06:00');
  await r.alarm();
  assert.equal(r.c.S.seats.length, 0);
  assert.equal(ctx.store.alarm, ET('2026-10-26T23:55:00'));
  for (const t of ['2026-10-26T23:55:00', '2026-10-27T00:00:00']) {
    NOW = ET(t);
    await r.alarm();
    await dayTick(db);
  }
  const { S } = r.c;
  assert.equal(S.ownerUid, null);
  assert.deepEqual([S.closing, S.hand, S.ledger, S.book, r.tokens], [undefined, 0, [], {}, {}]);
  assert.deepEqual(S.stakes, { sb: 1, bb: 2 });
  assert.deepEqual(S.rules, { squid: true, straddle: false });
  ctx.store.alarm = null;
  NOW = ET('2026-10-27T00:05:00');
  await r.alarm();
  assert.equal(ctx.store.alarm, null, 'nothing wakes it again until somebody comes');

  NOW = ET('2026-10-27T20:00:00');
  await dayTick(db);
  const [A, B, C] = ids(2);
  for (const uid of [A, B, C]) await setPlayer(db, uid, tokenOf(uid), uid.slice(-1));
  assert.equal((await enter(r, 'NIGHT', A)).ws.last('error').code, 'password');
  await enter(r, 'NIGHT', A, pw);
  assert.equal(r.c.S.ownerUid, A);
  await enter(r, 'NIGHT', B, pw);
  assert.equal(r.c.S.ownerUid, A);
  assert.equal((await enter(r, 'NIGHT', C, '&create=1&sb=1&bb=2')).ws.last('error').code, 'taken');
});

test('a friends room on a new day: opened under its code again, it is a new room', async () => {
  NOW = ET('2026-10-27T22:00:00');
  const db = fakeD1(),
    r = new Room(fakeCtx(), { DB: db });
  await dayTick(db);
  hangUp(r, await friends(db, r, 'AGAIN', ['uagain000000001a', 'uagain000000001b']));
  for (const t of ['2026-10-27T23:55:00', '2026-10-28T00:00:00', '2026-10-28T00:06:10']) {
    NOW = ET(t);
    await r.alarm();
    await settle(r);
    await dayTick(db);
  }
  const A = 'uagain000000002a';
  NOW = ET('2026-10-28T09:00:00');
  await setPlayer(db, A, tokenOf(A), 'a');
  assert.equal(
    (await enter(r, 'AGAIN', A, '&create=1&sb=2&bb=5&pw=' + 'e'.repeat(64))).ws.last('error'),
    null,
  );
  assert.equal(r.c.S.ownerUid, A);
  assert.deepEqual(r.c.S.stakes, { sb: 2, bb: 5 });
});

test('two people at the door of a friends room at once: one after the other', async () => {
  NOW = ET('2026-10-28T20:00:00');
  const db = fakeD1(),
    r = new Room(fakeCtx(), { DB: db }),
    [A, B, C] = [...'abc'].map(x => `udoor0000000000${x}`);
  await dayTick(db);
  await friends(db, r, 'DOORS', [A]);
  for (const uid of [B, C]) await setPlayer(db, uid, tokenOf(uid), uid.slice(-1));
  // the night has been: nobody's room
  r.run(() => Object.assign(r.c.S, { closing: true, closed: true }));
  r.reopen();
  assert.equal(r.c.S.ownerUid, null);
  // the database is slow to say what B has; C opens a room under the same code meanwhile
  const prepare = db.prepare.bind(db);
  let answer, asked;
  const slow = new Promise(resolve => (answer = resolve)),
    waits = new Promise(resolve => (asked = resolve));
  db.prepare = q => {
    const s = prepare(q);
    if (!q.startsWith('SELECT balance')) return s;
    asked();
    return { bind: (...a) => ({ first: () => slow.then(() => s.bind(...a).first()) }) };
  };
  const b = enter(r, 'DOORS', B);
  await waits;
  const c = enter(r, 'DOORS', C, '&create=1&sb=1&bb=2');
  await settle(r);
  answer();
  await Promise.all([b, c]);
  assert.equal(r.c.S.ownerUid, B, 'the first one in has it');
});

test('23:55 with somebody still waiting for a seat: what they paid goes home', async () => {
  NOW = ET('2026-10-28T22:00:00');
  const db = fakeD1(),
    r = new Room(fakeCtx(), { DB: db });
  await dayTick(db);
  const uids = [...'abcdefghijk'].map(x => `ufull0000000000${x}`);
  await friends(db, r, 'FULLY', uids);
  const last = uids.at(-1);
  assert.equal(r.c.S.seats.length, 10);
  assert.equal(r.held[last], 200);
  clearTimeout(r.c.TT);
  r.run(() => cancelHand('')); // between two hands
  NOW = ET('2026-10-28T23:55:00');
  await r.alarm();
  await settle(r);
  assert.equal(r.c.S.seats.length, 0);
  assert.deepEqual(uids.map(uid => balance(db, uid)), uids.map(() => START)); // prettier-ignore
});

test('chips cashed out after 23:55, while the last hand is still going: they count for the best of the day', async () => {
  NOW = ET('2026-10-29T23:50:00');
  const db = fakeD1(),
    r = new Room(fakeCtx(), { DB: db }),
    uids = [...'abc'].map(x => `ucash0000000000${x}`);
  await dayTick(db);
  const people = await friends(db, r, 'CASHY', uids),
    who = seat => people.find(p => p.uid === seat.uid);
  // everybody folds in turn
  const play = until => {
    for (let guard = 0; guard < 500 && !until(r.c.S); guard++) {
      const { S } = r.c,
        seat = BETTING.includes(S.street) && S.seats[S.actor],
        act = { type: 'fold', to: 0, turn: S.turn, hand: S.hand };
      if (seat) who(seat).send({ t: 'seat', op: 'update', data: { act } });
      else runNextTimer();
    }
  };
  play(S => S.seats.some(p => p.folded));
  const first = r.c.S.seats.find(p => p.folded),
    p = who(first);
  assert.equal(first.stack, 200, 'the first to fold had no blind in');
  await settleLeave(db, first.uid, 500, NOW, 'tcash', '1/2'); // won earlier in the day
  NOW = ET('2026-10-29T23:55:00');
  await dayTick(db);
  await r.alarm();
  p.send({ t: 'money', delta: -200 });
  await settle(r);
  p.send({ t: 'leave' });
  play(S => !S.seats.length);
  await settle(r);
  assert.equal(balance(db, first.uid), START + 500);
  NOW = ET('2026-10-30T00:06:00');
  await dayTick(db);
  assert.deepEqual(rows(db, "SELECT player_id, balance FROM leaderboard WHERE period = 'yesterday'"), [
    { player_id: first.uid, balance: START + 500 },
  ]);
});

test('a regular table sends its log, ledger and stats only while 记录 is open', async () => {
  NOW = ET('2026-10-22T15:00:00');
  const db = fakeD1();
  await seedBots(db);
  await dayTick(db);
  const U = 'udayl00000000001';
  const t = await solo(db, U);
  assert.equal((await t.money(400)).done, 400);
  deal(t);
  await finishHand(t, U);
  const last = () => t.ws.last('table').S;
  t.send({ t: 'cmd', name: 'next', args: [] });
  assert.equal(last().log, undefined, 'the table view: no log in the update');
  t.send({ t: 'records', on: true });
  assert.ok(Array.isArray(last().log) && last().log.length > 0, '记录 open: the log comes');
  assert.ok(
    Array.isArray(last().ledger) && last().ledger.length > 0 && last().book && last().stats,
    'and the ledger, book and stats',
  );
  t.send({ t: 'records', on: false });
  assert.equal(last().log, undefined, 'back to the table: lean updates again');
});

test('a close the Worker missed runs before anything of the new day can start', async () => {
  NOW = ET('2026-10-15T20:00:00');
  const db = fakeD1();
  await dayTick(db);
  const U = 'udaym00000000001';
  await setPlayer(db, U, tokenOf(U), 'x');
  NOW = ET('2026-10-16T09:00:00'); // no tick ran overnight
  assert.equal(
    (await setPlayer(db, 'udaym00000000002', tokenOf('udaym00000000002'), 'y')).error,
    'closing',
    'the new day waits for the close',
  );
  const done = (await dayTick(db)).map(d => d[0]);
  assert.deepEqual(done, ['close', 'finish']);
  assert.equal(rows(db, 'SELECT COUNT(*) AS n FROM players WHERE is_bot = 0')[0].n, 0);
  assert.ok(
    (await setPlayer(db, 'udaym00000000002', tokenOf('udaym00000000002'), 'y')).player,
    'then it opens',
  );
  assert.equal(
    rows(db, 'SELECT COUNT(*) AS n FROM leaderboard')[0].n,
    0,
    'nobody played a hand, so nobody is ranked',
  );
});

test('ties at the top: more money, then the bigger biggest win, then the higher share of hands won, then chance', async () => {
  const { pickBest } = await import('../server/day.js');
  const p = (id, o) => ({
    player_id: id,
    score: 1500,
    hands: 10,
    hands_won: 2,
    biggest_win_amount: 100,
    ...o,
  });
  assert.equal(pickBest([p('a', {}), p('b', { score: 1600 })]).player_id, 'b', 'money first');
  assert.equal(
    pickBest([p('a', { biggest_win_amount: 300 }), p('b', { hands_won: 9 })]).player_id,
    'a',
    'then the biggest win',
  );
  assert.equal(
    pickBest([p('a', { hands: 10, hands_won: 3 }), p('b', { hands: 4, hands_won: 2 })]).player_id,
    'b',
    'then hands won / hands (2/4 beats 3/10)',
  );
  assert.equal(
    pickBest([p('idle', { hands: 0, hands_won: 0, biggest_win_amount: 0 }), p('b', {})]).player_id,
    'b',
    'someone who never played loses a tie to anyone who won a pot',
  );
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(pickBest([p('a', {}), p('b', {}), p('c', {})]).player_id);
  assert.deepEqual([...seen].sort(), ['a', 'b', 'c'], 'all equal: any of them, by chance');
  // the leaderboard keeps one row per period; a period holder is only replaced by someone ranking above them
  NOW = ET('2026-10-15T23:50:00');
  const db = fakeD1();
  db.sql
    .prepare("INSERT INTO day_state (id, closed_day, finished_day) VALUES (1, '2026-10-14', '2026-10-14')")
    .run();
  db.sql
    .prepare(
      "INSERT INTO leaderboard (period, player_id, name, balance, day, hands, hands_won, biggest_win_amount) VALUES ('all_time', 'uold', 'old', ?, '2026-10-01', 10, 1, 500)",
    )
    .run(START + 500);
  // real hands (games rows behind the stats, or the books check would remove the stats): one win, one loss each
  const { gameStatements } = await import('../server/games.js');
  const hand = (id, won) => ({
    player_id: id,
    mode: 'regular',
    won: won ? 1 : 0,
    won_chop: 0,
    won_amount: won,
    won_pot: won ? '[0]' : '[]',
    won_hand: won ? 'NA,NA,NA,NA,NA' : '',
    vpip: 1,
    pfr: 0,
    ats: 0,
    ats_opp: 0,
    '3bet': 0,
    saw_flop: 0,
    wtsd: 0,
    wsd: 0,
    wwsf: 0,
  });
  for (const [id, big] of [
    ['utie00000000000a', 100],
    ['utie00000000000b', 300],
  ]) {
    await setPlayer(db, id, tokenOf(id), id.slice(-1));
    await settleLeave(db, id, 500, NOW, 't' + id, '1/2');
    await db.batch([
      ...gameStatements(db, 'g1' + id, [hand(id, big)], '2026-10-15'),
      ...gameStatements(db, 'g2' + id, [hand(id, 0)], '2026-10-15'),
    ]);
  }
  NOW = ET('2026-10-15T23:55:00');
  await dayTick(db);
  NOW = ET('2026-10-16T00:06:00');
  const done = await dayTick(db);
  assert.deepEqual(done[0][2].winner, { id: 'utie00000000000b', score: START + 500 });
  assert.equal(done[0][2].tied, 2);
  const board = Object.fromEntries(
    rows(db, 'SELECT period, player_id FROM leaderboard').map(r => [r.period, r.player_id]),
  );
  assert.deepEqual(
    board,
    { yesterday: 'utie00000000000b', week: 'utie00000000000b', month: 'utie00000000000b', all_time: 'uold' },
    'one row each; all time keeps its holder (same money, bigger biggest win)',
  );
});

test("the live board: 今日最佳 is balance plus table chips among today's people who played; the rest are the saved winners", async () => {
  NOW = ET('2026-10-16T15:00:00');
  const { leaderboard } = await import('../server/day.js');
  const { gameStatements } = await import('../server/games.js');
  const db = fakeD1();
  await seedBots(db);
  const hand = id => ({
    player_id: id,
    mode: 'regular',
    won: 0,
    won_chop: 0,
    won_amount: 0,
    won_pot: '[]',
    won_hand: '',
    vpip: 0,
    pfr: 0,
    ats: 0,
    ats_opp: 0,
    '3bet': 0,
    saw_flop: 0,
    wtsd: 0,
    wsd: 0,
    wwsf: 0,
  });
  const P = {
    seated: 'ulive00000000001',
    cashed: 'ulive00000000002',
    idle: 'ulive00000000003',
    t1: 'ulive00000000004',
    t2: 'ulive00000000005',
  };
  for (const id of Object.values(P)) await setPlayer(db, id, tokenOf(id), id.slice(-1));
  const set = (id, balance, chips) =>
    db.sql.prepare('UPDATE players SET balance = ?, table_chips = ? WHERE id = ?').run(balance, chips, id);
  set(P.seated, 800, 500);
  set(P.cashed, 1200, 0);
  set(P.idle, 5000, 0);
  for (const id of [P.seated, P.cashed])
    await db.batch(gameStatements(db, 'g' + id, [hand(id)], '2026-10-16'));
  await db.batch(gameStatements(db, 'gbot', [hand('ubot000000000joe')], '2026-10-16'));
  db.sql
    .prepare(
      "INSERT INTO leaderboard (period, player_id, name, balance, day) VALUES ('yesterday', 'uy', '#梅', 1800, '2026-10-15'), ('all_time', 'ua', '林', 9000, '2026-09-01')",
    )
    .run();
  let board = await leaderboard(db);
  assert.deepEqual(
    board,
    {
      today: { name: '1', money: 1300 },
      yesterday: { name: '梅', money: 1800 },
      week: null,
      month: null,
      all_time: { name: '林', money: 9000 },
    },
    'the stack at the table counts; someone who never played (even richer) and the bots do not',
  );
  // a full tie on everything: the same one every time today, so the board does not flicker
  set(P.seated, 1000, 0);
  set(P.cashed, 1000, 0);
  for (const id of [P.t1, P.t2]) {
    set(id, 1000, 0);
    await db.batch(gameStatements(db, 'g' + id, [hand(id)], '2026-10-16'));
  }
  const first = (await leaderboard(db)).today;
  for (let i = 0; i < 20; i++) assert.deepEqual((await leaderboard(db)).today, first);
});

test('table_chips follows the stack: after a buy-in, after each hand, and back to 0 on leaving', async () => {
  NOW = ET('2026-10-16T15:00:00');
  const db = fakeD1();
  await seedBots(db);
  const U = 'uchip00000000001';
  const t = await solo(db, U);
  const chips = () => db.sql.prepare('SELECT table_chips FROM players WHERE id = ?').get(U).table_chips;
  await t.money(400);
  assert.equal(chips(), 400, 'after the buy-in');
  deal(t);
  await finishHand(t, U);
  assert.equal(chips(), t.me().stack, 'after the hand');
  t.send({ t: 'leave' });
  await settle(t.r);
  assert.equal(chips(), 0, 'gone home');
});
