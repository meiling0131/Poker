// End-to-end tests for the Cloud Run Node.js server + Firestore persistence adapter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createPokerServer } from '../server/cloudrun.js';

function createMemoryFirestore({ delayGetMs = 0 } = {}) {
  const cols = new Map();
  const colMap = name => {
    if (!cols.has(name)) cols.set(name, new Map());
    return cols.get(name);
  };
  return {
    cols,
    collection(name) {
      const m = colMap(name);
      return {
        async get() {
          if (delayGetMs > 0) await new Promise(r => setTimeout(r, delayGetMs));
          const docs = [];
          for (const [id, data] of m.entries()) {
            docs.push({ id, exists: true, data: () => structuredClone(data) });
          }
          return { forEach: fn => docs.forEach(fn) };
        },
        doc(id) {
          return {
            _col: name,
            _id: id,
            async get() {
              const has = m.has(id);
              return { id, exists: has, data: () => (has ? structuredClone(m.get(id)) : undefined) };
            },
            async set(data) {
              m.set(id, structuredClone(data));
            },
            async delete() {
              m.delete(id);
            },
          };
        },
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, data) {
          ops.push({ type: 'set', ref, data: structuredClone(data) });
        },
        delete(ref) {
          ops.push({ type: 'delete', ref });
        },
        async commit() {
          for (const op of ops) {
            const m = colMap(op.ref._col);
            if (op.type === 'set') m.set(op.ref._id, op.data);
            else m.delete(op.ref._id);
          }
        },
      };
    },
  };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const msgs = [];
    const waiters = [];
    ws.on('message', raw => {
      const str = raw.toString('utf8');
      const parsed = str === 'pong' ? 'pong' : JSON.parse(str);
      msgs.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(parsed)) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(parsed);
        }
      }
    });
    ws.on('open', () =>
      resolve({
        ws,
        msgs,
        waitFor(pred, ms = 3000) {
          const existing = msgs.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('ws wait timeout')), ms);
            waiters.push({
              pred,
              resolve: m => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
        close() {
          return new Promise(res => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', () => res());
            ws.close();
          });
        },
      }),
    );
    ws.on('error', reject);
  });
}

test('Cloud Run server serves static files, HTTP APIs, WebSocket rooms, and persists across restart', async () => {
  const memFs = createMemoryFirestore();
  const app1 = await createPokerServer({ firestore: memFs, enableCron: true });
  let app2 = null;
  await new Promise(res => app1.server.listen(0, '127.0.0.1', res));
  try {
    const port1 = app1.server.address().port;
    const base1 = `http://127.0.0.1:${port1}`;

    // 1. Health + static site routes (/ and /game) with Brotli, ETag 304, and immutable ?v= caching
    const health = await fetch(`${base1}/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');

    const landing = await fetch(`${base1}/`, { headers: { 'accept-encoding': 'br, gzip' } });
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get('content-encoding'), 'br');
    assert.match(landing.headers.get('vary') || '', /Accept-Encoding/i);
    const etag = landing.headers.get('etag');
    assert.ok(etag, 'landing page returns an ETag');
    assert.match(await landing.text(), /Verve|Poker|德州/);

    const notModified = await fetch(`${base1}/`, { headers: { 'if-none-match': etag } });
    assert.equal(notModified.status, 304);

    const stampedJs = await fetch(`${base1}/js/config.js?v=test123`, {
      headers: { 'accept-encoding': 'gzip' },
    });
    assert.equal(stampedJs.status, 200);
    assert.equal(stampedJs.headers.get('content-encoding'), 'gzip');
    assert.equal(stampedJs.headers.get('cache-control'), 'public, max-age=31536000, immutable');

    const game = await fetch(`${base1}/game`);
    assert.equal(game.status, 200);
    assert.match(await game.text(), /<!doctype html>/i);

    // 2. Player registration persists to Firestore players & transactions collections
    const uid = 'u1234567890abcde';
    const token = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
    const regRes = await fetch(`${base1}/player/set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uid, token, name: 'Alice' }),
    });
    const reg = await regRes.json();
    assert.equal(reg.ok, true, `reg failed: ${JSON.stringify(reg)}`);
    assert.equal(reg.player.name, 'Alice');
    assert.equal(reg.player.balance, 3000);
    assert.ok(memFs.cols.get('players').has(uid), 'player written to Firestore');

    // 3. WebSocket room creation, ping/pong, lobby listing, and rejected bad room
    const wsUrl = `ws://127.0.0.1:${port1}/room/TEST1?sync=1&uid=${uid}&token=${token}&create=1&sb=1&bb=2`;
    const client = await connectWs(wsUrl);
    const tableMsg = await client.waitFor(m => typeof m === 'object' && m.t === 'table');
    assert.equal(tableMsg.S.room, 'TEST1');
    client.ws.send('ping');
    assert.equal(await client.waitFor(m => m === 'pong'), 'pong');

    const roomsRes = await fetch(`${base1}/rooms`);
    const rooms = await roomsRes.json();
    assert.ok(rooms.some(r => r.code === 'TEST1'), 'room listed in lobby');

    // Rejected room delivers error frame
    const badClient = await connectWs(
      `ws://127.0.0.1:${port1}/room/NOPE9?sync=1&uid=${uid}&token=${token}`,
    );
    const errMsg = await badClient.waitFor(m => typeof m === 'object' && m.t === 'error');
    assert.equal(errMsg.code, 'noroom');
    await badClient.close();
    await client.close();

    // 4. Restart server from the same Firestore backing store and verify full durability
    await app1.shutdown();
    app2 = await createPokerServer({ firestore: memFs, enableCron: false });
    await new Promise(res => app2.server.listen(0, '127.0.0.1', res));
    const port2 = app2.server.address().port;
    const base2 = `http://127.0.0.1:${port2}`;

    const getRes = await fetch(`${base2}/player/get`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uid, token }),
    });
    const got = await getRes.json();
    assert.equal(got.ok, true, `get failed: ${JSON.stringify(got)}`);
    assert.equal(got.player.name, 'Alice');
    assert.equal(got.player.balance, 3000);

    // Room TEST1 wakes up from Firestore do_storage without needing create=1
    const rejoin = await connectWs(
      `ws://127.0.0.1:${port2}/room/TEST1?sync=1&uid=${uid}&token=${token}`,
    );
    const wokenTable = await rejoin.waitFor(m => typeof m === 'object' && m.t === 'table');
    assert.equal(wokenTable.S.room, 'TEST1');
    await rejoin.close();
  } finally {
    await app1.shutdown().catch(() => {});
    if (app2) await app2.shutdown().catch(() => {});
  }
});

test('Static landing page and /health respond immediately without waiting for slow Firestore hydration', async () => {
  const slowFs = createMemoryFirestore({ delayGetMs: 400 });
  const t0 = performance.now();
  const app = await createPokerServer({ firestore: slowFs, enableCron: false, eagerInit: false });
  await new Promise(res => app.server.listen(0, '127.0.0.1', res));
  try {
    const port = app.server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/`);
    const elapsed = performance.now() - t0;
    assert.equal(res.status, 200);
    assert.ok(elapsed < 250, `expected landing page before 400ms DB hydration, got ${Math.round(elapsed)}ms`);
  } finally {
    await app.shutdown().catch(() => {});
  }
});
