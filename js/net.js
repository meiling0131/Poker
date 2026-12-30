// Online play through the Verve server (Cloudflare, one Durable Object per room, see server/).
// The online code talks to the room as two documents with get / set / update / onSnapshot:
//   rooms/R                 the table, pushed by the server (read-only here)
//   rooms/R/seats/<uid>     my seat doc: my writes go to the server, which runs the game
// Owner commands (approve a buy-in, remove a player, reset) go through serverCmd().
import { SERVER_URL } from './config.js';
import { BB, RULES, SB } from './settings.js';
import { M } from './state.js';
import { store } from './util.js';

// where the server is: ?server=… (remembered); else the page's own origin when the Worker served it
// (so a renamed workers.dev address keeps working); else the configured SERVER_URL; '' = no online play
export function serverUrl() {
  try {
    const q = new URLSearchParams(location.search).get('server');
    if (q !== null) store.set('poker.server', q);
  } catch (e) {}
  let self = '';
  try {
    const h = location.hostname;
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h === '[::1]' ||
      /\.(workers\.dev|run\.app|cloud\.run)$/.test(h)
    )
      self = location.origin;
  } catch (e) {}
  return (store.get('poker.server') || self || SERVER_URL || '').replace(/\/+$/, '');
}
const rand = n =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(n)),
    b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36],
  ).join('');
// this browser's identity on the server: a random id plus a secret only it knows
export function localIdentity() {
  let uid = store.get('poker.uid'),
    token = store.get('poker.token');
  if (!uid || !token) {
    uid = 'u' + rand(15);
    token = rand(32);
    store.set('poker.uid', uid);
    store.set('poker.token', token);
  }
  return { uid, token };
}

// the room password never leaves the browser: the server only sees this hash
export async function hashPw(room, pw) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`verve:${room}:${pw}`));
  return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
}
// rooms people are in right now, for the 好友 sheet: [{code,n,online,pw,sb,bb,squid,straddle,host}]
export async function fetchRooms() {
  const r = await fetch(serverUrl() + '/rooms', { cache: 'no-store' });
  if (!r.ok) throw new Error('rooms ' + r.status);
  return r.json();
}
const clone = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
const snap = v => ({ exists: v != null, data: () => clone(v) });
const sameAct = (a, b) => !!b && a.hand === b.hand && a.turn === b.turn;
// A phone that slept, or moved from Wi-Fi to mobile data, is left with no connection, or with one that looks open and
// carries nothing. So the page asks 'ping' now and then, and whenever it comes back to the front; without an answer it
// hangs up and connects again. The server keeps the seat meanwhile (server/room.js, AWAY_MS).
const PING_EVERY = 20000,
  ANSWER_IN = 5000,
  CONNECT_IN = 10000;
// The room R ('solo': this player's own table against the bots at these blinds), as this player
function address(base, id, R, { sb, bb, rules, create, pw }) {
  const solo = R === 'solo',
    u = new URL(base.replace(/^http/, 'ws') + (solo ? '/solo' : '/room/' + R)),
    ask = { sync: 1, uid: id.uid, token: id.token };
  if (create) ask.create = 1;
  if (solo || create) {
    Object.assign(ask, { sb, bb });
    for (const k in rules) ask[k] = Number(rules[k]);
  }
  if (solo) ask.bots = 1;
  if (pw) ask.pw = pw;
  for (const k in ask) u.searchParams.set(k, ask[k]);
  return u;
}
// Stand up from a table that this page is not showing ({ room }, or a regular one's { sb, bb }): connect, leave, hang up.
// True once its chips are back in the balance; a table that is gone, or closed to us, has none of them.
export function standUp({ room = 'solo', sb, bb }) {
  return new Promise(resolve => {
    const s = new WebSocket(address(serverUrl(), localIdentity(), room, { sb, bb }));
    const end = ok => {
      clearTimeout(limit);
      s.onclose = s.onmessage = null;
      s.close();
      resolve(ok);
    };
    const limit = setTimeout(() => end(false), 6000);
    s.onopen = () => s.send(JSON.stringify({ t: 'leave' }));
    s.onclose = () => end(false);
    s.onmessage = e => {
      if (e.data === 'pong') return;
      const m = JSON.parse(e.data);
      if (m.t === 'error') end(m.code !== 'identity');
      else if (m.t === 'money' && m.left) end(true);
    };
  });
}
export function serverDb(base, id) {
  let sock = null,
    room = null,
    table = null,
    mySeat = null,
    gotTable = false,
    gotSeat = false,
    outbox = [],
    retry = null,
    tries = 0,
    asked = null, // the timer of a ping still unanswered
    unsure = null, // my last action when the line went: it may not have arrived
    refused = false,
    records = false;
  const tableSubs = new Set(),
    seatSubs = new Set(),
    waiters = [];
  // waiters stay queued until their own condition holds (the seat doc arrives before the table)
  const wake = () => {
    for (const w of waiters.slice())
      if (w.ok()) {
        waiters.splice(waiters.indexOf(w), 1);
        w.r();
      }
  };
  const wait = ok =>
    ok()
      ? Promise.resolve()
      : new Promise(r => {
          const w = { ok, r };
          waiters.push(w);
          setTimeout(() => {
            const i = waiters.indexOf(w);
            if (i >= 0) waiters.splice(i, 1);
            r();
          }, 6000);
        });
  function connect(R) {
    if (room === R && sock) return;
    close();
    room = R;
    table = null;
    mySeat = null;
    gotTable = gotSeat = false;
    refused = false;
    const how = { sb: SB, bb: BB, rules: RULES, create: M.creating, pw: M.roomPw },
      s = (sock = new WebSocket(address(base, id, R, how)));
    let revision = 0,
      syncing = false;
    setTimeout(() => {
      if (sock === s && s.readyState === 0) lost();
    }, CONNECT_IN);
    s.onopen = () => {
      if (sock !== s) return;
      if (records) s.send(JSON.stringify({ t: 'records', on: true }));
      for (const m of outbox.splice(0)) s.send(m);
    };
    s.onmessage = e => {
      if (sock !== s) return;
      clearTimeout(asked); // anything at all is an answer
      asked = null;
      if (e.data === 'pong') return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (m.t === 'table' || m.t === 'patch') {
        if (m.t === 'patch') {
          if (syncing) return;
          if (!table || revision !== m.base || m.rev !== revision + 1) {
            syncing = true;
            send({ t: 'sync' });
            return;
          }
          table = { ...table, ...m.set };
          for (const key of m.remove) delete table[key];
          if (m.seats) {
            table.seats = table.seats.slice();
            for (const [i, seat] of Object.entries(m.seats)) table.seats[Number(i)] = seat;
          }
        } else {
          table = m.S;
          syncing = false;
        }
        revision = m.rev || 0;
        if (!gotTable) SERVER.onLine(true);
        gotTable = true;
        tries = 0;
        for (const f of tableSubs) f(snap(table));
      } else if (m.t === 'seat') {
        mySeat = m.doc;
        gotSeat = true;
        // the server ignores it if that turn is over
        const act = unsure;
        unsure = null;
        if (act && !sameAct(act, mySeat && mySeat.act)) write({ act });
        for (const f of seatSubs) f(snap(mySeat));
      } else if (m.t === 'money') {
        SERVER.onMoney(m);
        return;
      } else if (m.t === 'closed') {
        SERVER.onClosed();
        return;
      } else if (m.t === 'error') {
        // turned away (password, taken code, no such room): stop here, don't retry
        const R2 = room;
        refused = true;
        outbox = [];
        tableSubs.clear();
        seatSubs.clear();
        close();
        for (const w of waiters.splice(0)) w.r();
        SERVER.onError(m.code, R2);
        return;
      }
      wake();
    };
    s.onclose = () => {
      if (sock === s) lost();
    };
  }
  const wanted = () => !!room && !!(tableSubs.size || seatSubs.size);
  // The line is gone. Try again: at once, then further and further apart, never all pages in step.
  function lost() {
    unsure = (mySeat && mySeat.act) || unsure;
    const R = room;
    close();
    room = R;
    SERVER.onLine(false);
    if (!wanted()) return;
    const ms = Math.min(8000, 400 * 2 ** tries++);
    retry = setTimeout(() => connect(R), ms * (0.75 + Math.random() / 2));
  }
  // is the server still there?
  function check() {
    if (!wanted()) return;
    if (!sock) {
      tries = 0;
      connect(room);
      return;
    }
    if (sock.readyState > 1) return lost();
    if (sock.readyState !== 1 || asked) return;
    sock.send('ping');
    asked = setTimeout(lost, ANSWER_IN);
  }
  function close() {
    clearTimeout(retry);
    clearTimeout(asked);
    asked = null;
    if (sock) {
      const s = sock;
      sock = null;
      try {
        s.close();
      } catch (e) {}
    }
    room = null;
  }
  function send(obj) {
    if (refused) return;
    if (obj.t === 'records') {
      records = obj.on;
      if (!sock || sock.readyState !== 1) return;
    }
    const m = JSON.stringify(obj);
    if (sock && sock.readyState === 1) sock.send(m);
    else outbox.push(m);
  }
  function write(v) {
    mySeat = Object.assign(mySeat || {}, clone(v));
    send({ t: 'seat', op: 'update', data: v });
  }
  const done = () => {
    if (!tableSubs.size && !seatSubs.size) {
      records = false;
      outbox = [];
      unsure = null;
      close();
    }
  };
  function doc(path) {
    const p = path.split('/');
    const R = p[1];
    if (p.length === 2)
      return {
        get: async () => {
          connect(R);
          await wait(() => gotTable);
          return snap(table);
        },
        onSnapshot: f => {
          connect(R);
          tableSubs.add(f);
          if (gotTable) f(snap(table));
          return () => {
            tableSubs.delete(f);
            done();
          };
        },
      };
    return {
      get: async () => {
        connect(R);
        await wait(() => gotSeat);
        return snap(mySeat);
      },
      set: async v => {
        mySeat = clone(v);
        send({ t: 'seat', op: 'set', data: v });
        for (const f of seatSubs) f(snap(mySeat));
      },
      update: async v => {
        write(v);
        for (const f of seatSubs) f(snap(mySeat));
      },
      onSnapshot: f => {
        connect(R);
        seatSubs.add(f);
        if (gotSeat) f(snap(mySeat));
        return () => {
          seatSubs.delete(f);
          done();
        };
      },
    };
  }
  SERVER.send = send;
  SERVER.check = check;
  return { doc, collection: () => ({ onSnapshot: () => () => {} }) };
}
const SERVER = {
  send: () => {},
  check: () => {},
  onError: () => {},
  onMoney: () => {},
  onClosed: () => {},
  onLine: () => {},
};
export const checkLine = () => SERVER.check();
if (typeof document !== 'undefined') {
  const front = () => {
    if (document.visibilityState === 'visible') checkLine();
  };
  document.addEventListener('visibilitychange', front);
  window.addEventListener('pageshow', front);
  window.addEventListener('online', front);
  setInterval(front, PING_EVERY);
}
// false when the connection to the table drops, true once the table is here again
export function onServerLine(f) {
  SERVER.onLine = f;
}
export function onServerError(f) {
  SERVER.onError = f;
}
export function onServerMoney(f) {
  SERVER.onMoney = f;
}
// the table closed for the day (23:55 Eastern): everyone goes back to the lobby
export function onServerClosed(f) {
  SERVER.onClosed = f;
}
// a buy-in (positive) or cash-out (negative); the server checks it against the database and answers with the balance
export function serverMoney(delta) {
  SERVER.send({ t: 'money', delta });
}
// stand up for good: fold if still playing, take the whole stack home; the server answers with left:true
export function serverLeave() {
  SERVER.send({ t: 'leave' });
}
// owner commands, run by the server after it checks the sender owns the room
export function serverCmd(name, ...args) {
  SERVER.send({ t: 'cmd', name, args });
}
// 记录 opened or closed at a regular table: the server sends its log, ledger and stats only while it is open
export function serverRecords(on) {
  SERVER.send({ t: 'records', on: !!on });
}
