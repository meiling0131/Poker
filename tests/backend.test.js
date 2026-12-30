import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './fake-d1.js';
import { cacheFor } from '../server/cache.js';
import { counters, measured } from '../server/metrics.js';
import { loadBotNames } from '../server/bots.js';
import { openMove, completeBuy, completeCash, settleLeave, setTableChips } from '../server/bank.js';
import { leaderboard } from '../server/day.js';
import worker from '../server/worker.js';

test('cache scopes, expiration, day changes and failed loads', async () => {
  const cache = cacheFor(5000),
    key = {};
  let n = 0;
  const next = async () => ++n;
  assert.equal(await cache(key, 'today', next, 0), 1);
  assert.equal(await cache(key, 'today', next, 4999), 1);
  assert.equal(await cache(key, 'today', next, 5000), 2);
  assert.equal(await cache(key, 'closing', next, 5001), 3);
  assert.equal(await cache({}, 'closing', next, 5002), 4);
  await assert.rejects(
    cache(
      key,
      'tomorrow',
      async () => {
        throw new Error('db');
      },
      5003,
    ),
  );
  assert.equal(await cache(key, 'tomorrow', next, 5004), 5);
});

test('unchanged bots and repeated leaderboard requests reuse values without sharing database results', async () => {
  const source = fakeD1(),
    stats = counters(),
    db = measured(source, stats);
  const names = await loadBotNames(db, source);
  const reads = stats.reads;
  assert.equal(names.length, 6);
  assert.deepEqual(await loadBotNames(db, source), names);
  assert.equal(stats.reads, reads);
  const env = { DB: source },
    req = new Request('https://example.test/leaderboard');
  let calls = 0;
  const batch = source.batch.bind(source);
  source.batch = list => {
    calls++;
    return batch(list);
  };
  for (let i = 0; i < 2; i++) assert.equal((await worker.fetch(req, env)).status, 200);
  assert.equal(calls, 1);
});

const has = (db, ...want) => {
  const p = db.rows("SELECT balance, table_chips, table_at FROM players WHERE id='a'")[0];
  assert.deepEqual([p.balance, p.table_chips, p.table_at], want);
};

test('balance changes and leave rows are applied once even for an identical millisecond', async () => {
  const db = fakeD1(),
    uid = 'a',
    now = Date.now();
  db.sql.prepare("INSERT INTO players(id,name) VALUES('a','local')").run();
  const buy = await openMove(db, uid, 400, now);
  await openMove(db, uid, 400, now, buy);
  for (let i = 0; i < 2; i++) assert.ok(await completeBuy(db, buy, now, '1/2'));
  has(db, 600, 400, '1/2'); // on the table as they leave the balance: at no moment are they in neither
  const cash = await openMove(db, uid, -200, now);
  for (let i = 0; i < 2; i++) assert.ok(await completeCash(db, cash, now, '1/2'));
  has(db, 800, 200, '1/2');
  await settleLeave(db, uid, 200, now, 'tleave', '1/2');
  await setTableChips(db, [[uid, 17]], '1/2');
  await settleLeave(db, uid, 200, now + 10, 'tleave', '1/2');
  has(db, 1000, 17, '1/2');
  assert.equal(db.rows('SELECT * FROM transactions').length, 6);
});

test('chips on a table: every table speaks for its own only', async () => {
  const db = fakeD1(),
    now = Date.now();
  db.sql.prepare("INSERT INTO players(id,name) VALUES('a','local')").run();
  const says = (chips, at) => setTableChips(db, [['a', chips]], at);
  const buys = async (delta, at) => completeBuy(db, await openMove(db, 'a', delta, now), now, at);
  await says(198, '1/2');
  has(db, 1000, 198, '1/2');
  // a friends room where they have lost everything and the seat is still kept
  await says(0, 'ABCDE');
  has(db, 1000, 198, '1/2');
  // chips in both, as the regular table could not be reached: a room sends its own home in time, so the others are shown
  await says(60, 'ABCDE');
  has(db, 1000, 198, '1/2');
  await settleLeave(db, 'a', 198, now, 'thome', '1/2');
  has(db, 1198, 0, '1/2');
  await says(61, 'ABCDE');
  has(db, 1198, 61, 'ABCDE');
  await says(200, '2/5');
  has(db, 1198, 200, '2/5');
  await settleLeave(db, 'a', 61, now, 'troom', 'ABCDE');
  has(db, 1259, 200, '2/5');
  await says(0, '2/5');
  has(db, 1259, 0, '2/5');
  // chips written down before the table was
  db.sql.prepare("UPDATE players SET table_chips = 75, table_at = ''").run();
  await says(0, '1/2');
  has(db, 1259, 0, '1/2');
  // buying in follows the same rule
  await buys(200, 'ABCDE');
  has(db, 1059, 200, 'ABCDE');
  await buys(500, '2/5');
  has(db, 559, 500, '2/5');
  await buys(200, 'ABCDE');
  has(db, 359, 500, '2/5');
  // back at once and bought in again before the first stack was home: only that stack leaves the table
  await buys(200, '2/5');
  await settleLeave(db, 'a', 500, now, 'tback', '2/5', 200);
  has(db, 659, 200, '2/5');
});

test('only contenders for the highest eligible score reach the tie-breaker', async () => {
  const db = fakeD1();
  db.sql
    .exec(`INSERT INTO players(id,name,balance) VALUES ('a','A',200),('b','B',200),('c','C',100),('d','D',900);
    INSERT INTO stats(player_id,day,hands,hands_won) VALUES ('a','today',10,2),('b','today',3,1),('c','today',1,1);`);
  const execute = db.batch.bind(db);
  db.batch = async list => {
    const out = await execute(list);
    assert.equal(out[0].results.length, 2);
    return out;
  };
  assert.equal((await leaderboard(db, Date.parse('2026-12-13T17:00:00Z'))).today.name, 'B');
});
