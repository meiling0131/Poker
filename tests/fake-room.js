// What a Room needs from Cloudflare, in Node: a Durable Object context over a Map, and sockets that keep what they were
// sent. Import tools/headless.js first (it brings the virtual timers), then this, then server/room.js with import().
export class FakeSocket {
  constructor() {
    this.msgs = [];
    this.heard = {};
  }
  addEventListener(type, f) {
    this.heard[type] = f;
  }
  send(m) {
    this.msgs.push(JSON.parse(m));
  }
  accept() {}
  close() {
    this.closed = true;
  }
  last(t) {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === t) return this.msgs[i];
    return null;
  }
}
let pair = null;
// the server's end of the last connection, let in or not
export const lastSocket = () => pair[1];
globalThis.WebSocketPair = class {
  constructor() {
    return (pair = [new FakeSocket(), new FakeSocket()]);
  }
};
globalThis.Response = class {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status || 200;
    this.webSocket = init.webSocket;
  }
  json() {
    return JSON.parse(this.body);
  }
};
export function fakeCtx(store = new Map()) {
  const sockets = [];
  return {
    store,
    storage: {
      get: async keys =>
        Array.isArray(keys)
          ? new Map(keys.filter(k => store.has(k)).map(k => [k, structuredClone(store.get(k))]))
          : structuredClone(store.get(keys)),
      put: async (k, v) => {
        if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b));
        else store.set(k, structuredClone(v));
      },
      deleteAll: async () => store.clear(),
      setAlarm: async t => {
        store.alarm = t;
      },
    },
    blockConcurrencyWhile: fn => fn(),
    acceptWebSocket: (ws, tags) => {
      ws.tags = tags;
      sockets.push(ws);
    },
    getWebSockets: () => sockets,
    getTags: ws => ws.tags,
  };
}
// lets every queued database step finish
export const settle = async r => {
  for (let i = 0; i < 8; i++) {
    await r.money;
    await new Promise(res => setImmediate(res));
  }
};
export const tokenOf = uid => (uid.slice(1) + 'x'.repeat(32)).slice(0, 32);
