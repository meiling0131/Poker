// The page's connection to its table (js/net.js) when a phone sleeps, loses signal or comes back.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../tools/headless.js';
import { sockets } from './fake-line.js';
const { serverDb, checkLine, onServerLine } = await import('../js/net.js');

let line = [],
  stop = [],
  db;
function join() {
  db = serverDb('https://example.test', { uid: 'me', token: 'secret' });
  onServerLine(ok => line.push(ok));
  stop = [db.doc('rooms/solo').onSnapshot(() => {}), db.doc('rooms/solo/seats/me').onSnapshot(() => {})];
  return sockets[0];
}
beforeEach(() => {
  stop.forEach(f => f());
  sockets.length = 0;
  line = [];
});

test('back at the front with the line gone: connects at once instead of waiting for the next try', () => {
  const a = join();
  a.up();
  a.close();
  assert.equal(line.at(-1), false, 'the page can say so');
  assert.equal(sockets.length, 1);
  checkLine();
  assert.equal(sockets.length, 2);
  sockets[1].up();
  assert.equal(line.at(-1), true);
});

test('a line that looks open but is dead is found out and replaced', () => {
  const a = join();
  a.up();
  checkLine();
  assert.deepEqual(a.sent, ['ping']);
  a.hear('pong');
  advance(10000);
  assert.equal(sockets.length, 1, 'answered: nothing to do');
  checkLine();
  advance(10000);
  assert.equal(a.readyState, 3, 'no answer: hung up');
  assert.equal(sockets.length, 2, 'and connected again');
  a.hear({ t: 'table', rev: 1, S: null }); // whatever the old one still brings is not listened to
});

test('an action sent into a dead line goes out again on the new one, unless the server has it', async () => {
  const seat = { name: 'me', join: true, act: null };
  const a = join();
  a.up(seat);
  const act = { type: 'call', to: 0, turn: 4, hand: 1, chips: null };
  await db.doc('rooms/solo/seats/me').update({ act });
  a.close();
  checkLine();
  sockets[1].up(seat);
  assert.deepEqual(
    sockets[1].sent.filter(m => m.t === 'seat'),
    [{ t: 'seat', op: 'update', data: { act } }],
  );
  sockets[1].close();
  checkLine();
  sockets[2].up({ ...seat, act });
  assert.deepEqual(
    sockets[2].sent.filter(m => m.t === 'seat'),
    [],
    'the server had it',
  );
});

test('while the server cannot be reached the tries come further apart', () => {
  const a = join();
  a.up();
  a.close();
  advance(60000);
  const early = sockets.length;
  for (let i = 0; i < 40; i++) {
    const s = sockets.at(-1);
    if (s.readyState !== 3) s.close();
    advance(1000);
  }
  const later = sockets.length;
  assert.ok(early >= 2, 'it tries by itself');
  assert.ok(later - early < 16, `${later - early} tries in 40 s`);
  assert.ok(later - early >= 3);
});

test('leaving the table ends it: nothing more is tried', () => {
  const a = join();
  a.up();
  a.close();
  stop.forEach(f => f());
  stop = [];
  advance(60000);
  checkLine();
  assert.equal(sockets.length, 1);
});
