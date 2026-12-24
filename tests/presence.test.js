// Who is really at the table (server/room.js): a phone that drops its connection keeps its seat, a stranger cannot take
// one over, and a seat doc holds only what a browser may write.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, runNextTimer, virtualNow } from '../tools/headless.js';
import { fakeCtx, lastSocket, settle, tokenOf } from './fake-room.js';

const { Room, AWAY_MS } = await import('../server/room.js');
const { BETTING, START_CASH: START } = await import('../js/config.js');
const { fakeD1 } = await import('./fake-d1.js');
const { setPlayer } = await import('../server/player.js');

const seatOf = (r, uid) => r.c.S.seats.find(p => p.uid === uid);
const balance = (db, uid) => db.sql.prepare('SELECT balance FROM players WHERE id = ?').get(uid).balance;
// a browser's connection. Coming back after a drop (js/net.js) opens a socket and only listens.
async function open(r, path, uid, query = '') {
  const res = await r.fetch({ url: `https://verve.test${path}?uid=${uid}&token=${tokenOf(uid)}${query}` });
  assert.equal(res.status, 101);
  const ws = lastSocket();
  assert.equal(ws.last('error'), null);
  return { uid, ws, send: m => r.webSocketMessage(ws, JSON.stringify(m)) };
}
async function sit(r, code, uid, create) {
  const p = await open(r, `/room/${code}`, uid, create ? '&create=1&sb=1&bb=2' : '');
  p.send({
    t: 'seat',
    op: 'set',
    data: { name: uid, join: true, t: Date.now(), act: null, buyN: 1, cashN: 0 },
  });
  return p;
}
const drop = (r, p) => r.webSocketClose(p.ws);
function act(r, p, type, to = 0) {
  const S = r.c.S;
  p.send({ t: 'seat', op: 'update', data: { act: { type, to, turn: S.turn, hand: S.hand } } });
}
// the players named here check and call on their turns; anyone else is left to their clock
function play(r, players, until) {
  for (let guard = 0; guard < 20000 && !until(r.c.S); guard++) {
    const S = r.c.S,
      me = BETTING.includes(S.street) && S.actor >= 0 ? S.seats[S.actor] : null,
      p = me && players.find(q => q.uid === me.uid);
    if (p) act(r, p, S.currentBet > me.bet ? 'call' : 'check');
    else if (!runNextTimer()) break;
  }
  assert.ok(until(r.c.S), 'got there');
}
const dealt = S => BETTING.includes(S.street);

test('a dropped connection is not leaving: no fold after a few seconds, and back in the next hand', async () => {
  const r = new Room(fakeCtx(), {});
  const all = [
    await sit(r, 'DROP1', 'alice21', true),
    await sit(r, 'DROP1', 'bobby21'),
    await sit(r, 'DROP1', 'carol21'),
  ];
  play(r, all, dealt);
  const S = r.c.S,
    hand = S.hand,
    gone = all.find(p => S.seats[S.actor].uid !== p.uid),
    stack = seatOf(r, gone.uid).stack;
  drop(r, gone);
  advance(15000);
  const seat = seatOf(r, gone.uid);
  assert.ok(seat, 'the seat is still theirs');
  assert.ok(!seat.folded && !seat.leaving, 'and so are the cards');
  assert.equal(seat.stack, stack);
  assert.ok(r.c.S.away[gone.uid], 'the others see they are away');
  const back = await open(r, '/room/DROP1', gone.uid);
  assert.ok(!r.c.S.away[gone.uid], 'back');
  assert.equal(back.ws.last('table').S.mine.h, hand, 'with the cards they had');
  play(r, [...all.filter(p => p !== gone), back], T => T.hand > hand && dealt(T));
  assert.ok(seatOf(r, gone.uid).inHand, 'dealt in as before');
});

test('someone away is not dealt in and holds nobody up; the next hand after they return has them again', async () => {
  const r = new Room(fakeCtx(), {});
  const all = [
    await sit(r, 'DROP2', 'alice22', true),
    await sit(r, 'DROP2', 'bobby22'),
    await sit(r, 'DROP2', 'carol22'),
  ];
  play(r, all, dealt);
  const [a, b, c] = all;
  drop(r, c);
  play(r, [a, b], S => S.street === 'done');
  const hand = r.c.S.hand,
    stack = seatOf(r, c.uid).stack;
  play(r, [a, b], S => S.hand === hand + 1 && S.street === 'done');
  assert.ok(!seatOf(r, c.uid).inHand, 'sat out');
  assert.equal(seatOf(r, c.uid).stack, stack, 'no blinds taken');
  const back = await open(r, '/room/DROP2', c.uid);
  play(r, [a, b, back], S => S.hand === hand + 2 && dealt(S));
  assert.ok(seatOf(r, c.uid).inHand);
});

test('two at the table and one drops: the other waits, and play goes on when they return', async () => {
  const r = new Room(fakeCtx(), {});
  const a = await sit(r, 'DROP3', 'alice23', true),
    b = await sit(r, 'DROP3', 'bobby23');
  play(r, [a, b], dealt);
  drop(r, b);
  play(r, [a], S => S.street === 'idle');
  const hand = r.c.S.hand;
  advance(60000);
  assert.equal(r.c.S.hand, hand, 'no hand is dealt to one player');
  const back = await open(r, '/room/DROP3', b.uid);
  play(r, [a, back], S => S.hand === hand + 1 && dealt(S));
});

test('away after using up one clock: the rest of the hand does not wait 45 seconds a street', async () => {
  const r = new Room(fakeCtx(), {});
  const a = await sit(r, 'DROP4', 'alice24', true),
    b = await sit(r, 'DROP4', 'bobby24');
  // both check to the flop, where neither has to call anything
  play(r, [a, b], S => S.street === 'flop' && S.actor >= 0);
  drop(r, b);
  const from = virtualNow();
  play(r, [a], S => S.street === 'done');
  assert.ok(virtualNow() - from < 45000 + 25000, `took ${virtualNow() - from} ms`);
  assert.ok(!seatOf(r, b.uid).folded, 'checking is free: the hand goes to showdown');
});

test('all in and then the line drops: the hand is still theirs to win', async () => {
  const r = new Room(fakeCtx(), {});
  const all = [await sit(r, 'DROP5', 'alice25', true), await sit(r, 'DROP5', 'bobby25')];
  play(r, all, dealt);
  for (let i = 0; i < 2; i++) {
    const me = r.c.S.seats[r.c.S.actor];
    act(
      r,
      all.find(p => p.uid === me.uid),
      i ? 'call' : 'raise',
      1e6,
    );
  }
  assert.ok(r.c.S.seats.every(p => p.allIn));
  drop(r, all[0]);
  play(r, [], S => S.street === 'done');
  const seat = seatOf(r, all[0].uid);
  assert.ok(seat && !seat.folded && seat.sd, 'shown down, not folded');
});

test('away too long in a friends room: the seat is given up and the stack goes back to the balance', async () => {
  const db = fakeD1(),
    a = 'uaway0000000000a',
    b = 'uaway0000000000b';
  for (const u of [a, b]) await setPlayer(db, u, tokenOf(u), u.slice(-2));
  const ctx = fakeCtx(),
    r = new Room(ctx, { DB: db });
  const sitReal = async (uid, create) => {
    const p = await sit(r, 'DROP6', uid, create);
    p.send({ t: 'money', delta: 200 });
    await settle(r);
    return p;
  };
  const pa = await sitReal(a, true),
    pb = await sitReal(b);
  play(r, [pa, pb], dealt);
  drop(r, pb);
  assert.ok(ctx.store.alarm <= Date.now() + AWAY_MS, 'the room wakes up for it by itself');
  // time is up in the middle of a hand: the cards are played out by the clock first
  r.c.S.away[b] = Date.now() - AWAY_MS;
  await r.alarm();
  assert.ok(seatOf(r, b) && !seatOf(r, b).leaving, 'not while still in the hand');
  play(r, [pa], S => !dealt(S));
  await r.alarm();
  await settle(r);
  assert.equal(seatOf(r, b), undefined);
  assert.equal(balance(db, b), START - 200 + r.c.S.book[b].out, 'the stack came home');
  assert.ok(!r.c.S.away[b]);
});

test('a regular table waits for its player: the clock plays the hand out, nothing new is dealt, the seat stays', async () => {
  const db = fakeD1(),
    uid = 'uaway0000000000c';
  await setPlayer(db, uid, tokenOf(uid), 'c');
  const r = new Room(fakeCtx(), { DB: db }),
    q = '&create=1&bots=1&sb=1&bb=2';
  let me = await open(r, '/solo', uid, q);
  me.send({ t: 'seat', op: 'set', data: { name: 'c', join: true } });
  me.send({ t: 'money', delta: 400 });
  await settle(r);
  for (let i = 0; i < 200 && !dealt(r.c.S); i++) runNextTimer();
  const hand = r.c.S.hand;
  drop(r, me);
  advance(10000);
  assert.ok(!seatOf(r, uid).leaving && r.c.SEATDOCS[uid].join, 'still at the table');
  for (let i = 0; i < 5000 && r.c.S.street !== 'done'; i++) runNextTimer();
  assert.equal(r.c.S.street, 'done');
  advance(120000);
  r.c.S.away[uid] = Date.now() - 10 * AWAY_MS;
  await r.alarm();
  await settle(r);
  assert.equal(r.c.S.hand, hand, 'the bots do not play on alone');
  assert.ok(seatOf(r, uid).stack > 0, 'the stack is where it was');
  me = await open(r, '/solo', uid, q); // just listening: nothing sent
  me.send({ t: 'cmd', name: 'next', args: [] });
  for (let i = 0; i < 50 && !dealt(r.c.S); i++) runNextTimer();
  assert.equal(r.c.S.hand, hand + 1);
  assert.ok(seatOf(r, uid).inHand, 'dealt in');
});

test('a room restarted while someone was gone knows who is missing', async () => {
  const ctx = fakeCtx(),
    r = new Room(ctx, {});
  const a = await sit(r, 'DROP7', 'alice27', true),
    b = await sit(r, 'DROP7', 'bobby27');
  play(r, [a, b], dealt);
  const again = new Room(fakeCtx(ctx.store), {}); // a deploy hangs up on everybody, and sends no close event
  await null;
  await null;
  assert.deepEqual(Object.keys(again.c.S.away).sort(), ['alice27', 'bobby27']);
  const a2 = await open(again, '/room/DROP7', 'alice27');
  assert.deepEqual(Object.keys(again.c.S.away), ['bobby27']);
  play(again, [a2], S => S.street === 'idle' || S.street === 'done');
});

// ---- identity ----
const wrong = 'z'.repeat(32);
async function refused(r, url) {
  await r.fetch({ url });
  return lastSocket().last('error')?.code;
}

test('a made-up token cannot open or reserve somebody else’s table', async () => {
  const db = fakeD1(),
    uid = 'uowner0000000001';
  await setPlayer(db, uid, tokenOf(uid), '林');
  const r = new Room(fakeCtx(), { DB: db }),
    q = '&create=1&bots=1&sb=1&bb=2';
  assert.equal(await refused(r, `https://verve.test/solo?uid=${uid}&token=${wrong}${q}`), 'identity');
  assert.equal(
    typeof lastSocket().heard.error,
    'function',
    'a refused visitor who is gone already is no error',
  );
  assert.ok(!r.c.S, 'no table was opened in their name');
  const me = await open(r, '/solo', uid, q);
  assert.equal(me.ws.last('money').balance, START, 'the owner is let in');
});

test('a seat already bound to the wrong token goes back to its owner, and the stranger is hung up on', async () => {
  const db = fakeD1(),
    uid = 'uowner0000000002';
  await setPlayer(db, uid, tokenOf(uid), '林');
  const down = {
    ...db,
    prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error('down')) }) }),
  };
  const r = new Room(fakeCtx(), { DB: db });
  // the database did not answer when the stranger came, so the token could not be checked
  r.env.DB = down;
  const q = '&create=1&bots=1&sb=1&bb=2';
  await r.fetch({ url: `https://verve.test/solo?uid=${uid}&token=${wrong}${q}` }).catch(() => null);
  r.tokens[uid] = wrong;
  const stranger = lastSocket();
  if (!r.ctx.getWebSockets().includes(stranger)) r.ctx.acceptWebSocket(stranger, [uid]);
  r.env.DB = db;
  await open(r, '/solo', uid, q);
  assert.equal(r.tokens[uid], tokenOf(uid));
  assert.ok(stranger.closed);
});

// ---- what a browser may write ----
test('a seat doc keeps only the fields it is made of, cut to size', async () => {
  const r = new Room(fakeCtx(), {});
  const a = await sit(r, 'JUNK1', 'alice28', true);
  a.send({
    t: 'seat',
    op: 'update',
    data: {
      name: ['x'],
      join: 'yes',
      t: 1,
      evil: 'x'.repeat(500),
      emo: { e: 'x'.repeat(500), n: 'many', more: 1 },
      act: {
        type: 'raise',
        to: '40',
        chips: { 1: -4, 2: 3, 5: 2, 25: 'x', 99: 1, 100: 1 },
        turn: 3,
        hand: 1,
        more: {},
      },
      tidyN: 1e99,
    },
  });
  const d = r.c.SEATDOCS.alice28;
  assert.deepEqual(Object.keys(d).sort(), ['act', 'buyN', 'cashN', 'emo', 'join', 'name', 't', 'tidyN']);
  assert.equal(d.name, 'alice28', 'a name that is not text is ignored');
  assert.equal(d.join, true);
  assert.ok(d.t > 1, 'when they sat down is the server’s to say');
  assert.deepEqual(d.act, { type: 'raise', to: 40, chips: { 2: 3, 5: 2, 100: 1 }, turn: 3, hand: 1 });
  assert.deepEqual(d.emo, { e: '', n: 0 });
  assert.ok(Number.isSafeInteger(d.tidyN));
  assert.ok(JSON.stringify(d).length < 400);
  const before = structuredClone(d);
  a.send({ t: 'seat', op: 'set', data: ['nope'] });
  a.send({ t: 'seat', op: 'set', data: { name: 'x'.repeat(1e5) } });
  assert.deepEqual(r.c.SEATDOCS.alice28, before, 'not a seat doc, or far too long: ignored');
  a.send({ t: 'seat', op: 'update', data: { act: 'fold', emo: 7 } });
  assert.equal(r.c.SEATDOCS.alice28.act, null);
});
test('a chosen face is seen by the others at the table, and what is not a face is dropped', async () => {
  const ctx = fakeCtx(),
    r = new Room(ctx, {});
  const a = await sit(r, 'FACE1', 'alice29', true),
    b = await sit(r, 'FACE1', 'bobby29'),
    choose = (r, p, face) => p.send({ t: 'seat', op: 'update', data: { face } }),
    seen = p => p.ws.last('table').S.faces;
  choose(r, a, 'hat3');
  assert.equal(seen(b).alice29, 'hat3');
  assert.ok(!seen(b).bobby29, 'who has chosen none has none');
  for (const junk of ['hat9', 'HAT3', 'x'.repeat(200), '<b>1', 7, null]) {
    choose(r, a, 'curls1');
    assert.equal(seen(b).alice29, 'curls1');
    choose(r, a, junk);
    assert.ok(['', 'curls1'].includes(seen(b).alice29), `${junk} → ${seen(b).alice29}`);
  }
  // a table kept from before there were any
  for (const v of ctx.store.values()) if (v && v.seats) delete v.faces;
  const again = new Room(fakeCtx(ctx.store), {});
  await null;
  await null;
  assert.ok(!again.c.S.faces);
  const b2 = await open(again, '/room/FACE1', 'bobby29');
  choose(again, b2, 'bun5');
  assert.equal(seen(b2).bobby29, 'bun5');
});
