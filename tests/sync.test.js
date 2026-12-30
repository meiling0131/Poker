import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNextTimer } from '../tools/headless.js';
const { serverDb, serverRecords } = await import('../js/net.js');
const { publicFrames, tableFrame } = await import('../server/frames.js');

test('client applies seat patches, resyncs on gaps, and restores records on reconnect', () => {
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) {
      assert.equal(url.searchParams.get('sync'), '1');
      this.sent = [];
      this.readyState = 1;
      sockets.push(this);
    }
    close() {
      this.onclose();
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    receive(msg) {
      this.onmessage({ data: JSON.stringify(msg) });
    }
  };
  const db = serverDb('https://example.test', { uid: 'local', token: 'local' });
  const updates = [];
  const stop = db.doc('rooms/solo').onSnapshot(s => updates.push(s.data()));
  const s = sockets[0];
  s.onopen();
  const S = { mode: 'bots', seats: [{ stack: 200 }, { stack: 150 }], hand: 1, log: [], obsolete: true };
  const first = tableFrame(publicFrames(S, S.seats)(true), { h: 1, c: [1, 2] }, null, true);
  s.receive(JSON.parse(first.text));
  S.seats[0].stack--;
  delete S.obsolete;
  const next = tableFrame(publicFrames(S, S.seats)(true), null, first, true);
  s.receive(JSON.parse(next.text));
  assert.equal(updates[0].seats[0].stack, 200);
  assert.deepEqual(updates[1], { mode: 'bots', hand: 1, seats: S.seats, mine: null });
  for (let i = 0; i < 2; i++) s.receive({ t: 'patch', base: 7, rev: 8 });
  assert.deepEqual(s.sent, [{ t: 'sync' }]);
  assert.equal(updates.length, 2);
  s.receive({ t: 'table', rev: 1, S });
  assert.equal(updates.length, 3);
  serverRecords(true);
  s.close();
  runNextTimer();
  const second = sockets[1];
  second.onopen();
  assert.deepEqual(second.sent, [{ t: 'records', on: true }]);
  s.receive({ t: 'table', S: null });
  assert.equal(updates.length, 3);
  second.receive({ t: 'table', rev: 1, S });
  assert.deepEqual(updates.at(-1).log, []);
  stop();
});
