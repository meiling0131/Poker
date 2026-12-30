// Cloud Run Node.js server hosting Verve Poker (static site + HTTP API + WebSockets + Firestore).
// Bridges Cloudflare Worker/Durable Object interfaces (server/worker.js, server/room.js, server/lobby.js)
// onto a single-instance Cloud Run Node.js process backed by Firestore Enterprise.
//
// Performance design for Cloud Run Starter Tier (min-instances=0, --no-cpu-boost):
// - Non-blocking startup: HTTP server listens immediately and serves static assets (/, /game, /js/*, /css/*)
//   and /health without waiting for @google-cloud/firestore import, Firestore hydration, or dayTick().
// - In-memory static cache with Brotli (br) & Gzip compression, ETag / 304, and immutable caching for ?v= assets.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';
import { createFirestoreD1 } from './firestore-db.js';

// Capture native timers before server/room.js wraps globalThis.setTimeout for room-scoped callbacks.
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const nativeClearTimeout = globalThis.clearTimeout.bind(globalThis);
const nativeSetInterval = globalThis.setInterval.bind(globalThis);
const nativeClearInterval = globalThis.clearInterval.bind(globalThis);

// Allow `new Response(null, { status: 101, webSocket })` used by server/room.js without breaking fetch().
const NativeResponse = globalThis.Response;
if (!NativeResponse.__cloudRun101) {
  class CloudRunResponse extends NativeResponse {
    constructor(body, init) {
      if (init && init.status === 101) {
        super(null, { status: 200 });
        Object.defineProperty(this, 'status', { value: 101 });
        this.webSocket = init.webSocket;
        return;
      }
      super(body, init);
    }
  }
  CloudRunResponse.__cloudRun101 = true;
  globalThis.Response = CloudRunResponse;
}

class BridgeServerSocket {
  constructor() {
    this._ws = null;
    this._pendingSends = [];
    this._pendingClose = null;
    this._listeners = { close: [], error: [] };
    this._attachment = null;
    this._managed = false;
    this._room = null;
    this._onDrop = null;
    this.closed = false;
    this.tags = [];
  }
  get readyState() {
    if (this.closed) return 3;
    return this._ws ? this._ws.readyState : 1;
  }
  accept() {}
  addEventListener(type, fn) {
    if (this._listeners[type]) this._listeners[type].push(fn);
  }
  serializeAttachment(val) {
    this._attachment = val == null ? null : structuredClone(val);
  }
  deserializeAttachment() {
    return this._attachment == null ? null : structuredClone(this._attachment);
  }
  send(data) {
    if (this.closed) return;
    if (this._ws) {
      if (this._ws.readyState === 1) this._ws.send(data);
    } else {
      this._pendingSends.push(data);
    }
  }
  close(code, reason) {
    if (this.closed) return;
    this.closed = true;
    if (this._ws) {
      try {
        if (code != null) this._ws.close(code, reason);
        else this._ws.close();
      } catch (e) {
        /* already closing */
      }
    } else {
      this._pendingClose = [code, reason];
    }
  }
  _attach(realWs) {
    this._ws = realWs;
    for (const msg of this._pendingSends) {
      if (realWs.readyState === 1) realWs.send(msg);
    }
    this._pendingSends.length = 0;

    if (this._pendingClose) {
      const [code, reason] = this._pendingClose;
      this._pendingClose = null;
      nativeSetTimeout(() => {
        try {
          if (code != null) realWs.close(code, reason);
          else realWs.close();
        } catch (e) {
          /* ignore */
        }
      }, 20);
    }

    let ended = false;
    const finish = isError => {
      if (ended) return;
      ended = true;
      this.closed = true;
      const list = isError ? this._listeners.error : this._listeners.close;
      for (const fn of list) {
        try {
          fn();
        } catch (e) {
          /* ignore */
        }
      }
      if (this._managed && this._room) {
        if (isError && this._room.webSocketError) this._room.webSocketError(this);
        else if (this._room.webSocketClose) this._room.webSocketClose(this);
      }
      if (this._onDrop) this._onDrop(this);
    };

    realWs.on('message', raw => {
      const str = typeof raw === 'string' ? raw : raw.toString('utf8');
      if (str === 'ping') {
        try {
          if (realWs.readyState === 1) realWs.send('pong');
        } catch (e) {
          /* ignore */
        }
        return;
      }
      if (this._managed && this._room && this._room.webSocketMessage) {
        this._room.webSocketMessage(this, str);
      }
    });
    realWs.on('close', () => finish(false));
    realWs.on('error', () => finish(true));
  }
}

class BridgeClientHandle {
  constructor(serverEnd) {
    this.serverEnd = serverEnd;
  }
  _attach(realWs) {
    this.serverEnd._attach(realWs);
  }
}

globalThis.WebSocketPair = class CloudRunWebSocketPair {
  constructor() {
    const serverEnd = new BridgeServerSocket();
    const clientEnd = new BridgeClientHandle(serverEnd);
    return [clientEnd, serverEnd];
  }
};

// Lazy worker module import so cold-start HTTP server boot doesn't wait for game engine + worker modules.
let workerModulePromise = null;
function loadWorkerModule() {
  if (!workerModulePromise) workerModulePromise = import('./worker.js');
  return workerModulePromise;
}

const DO_COLLECTION = 'do_storage';
const safeDoId = key => encodeURIComponent(String(key));

function createDONamespace(DOClass, prefix, firestore, getEnv) {
  const instances = new Map();
  const pendingWrites = new Set();

  function getOrCreate(name) {
    let entry = instances.get(name);
    if (entry) return entry;

    const docRef = firestore.collection(DO_COLLECTION).doc(safeDoId(`${prefix}:${name}`));
    const store = new Map();
    let loaded = false;
    let loadPromise = null;
    let writeChain = Promise.resolve();
    let alarmTimer = null;
    const sockets = [];
    let instance = null;

    async function ensureLoaded() {
      if (loaded) return;
      if (!loadPromise) {
        loadPromise = (async () => {
          const snap = await docRef.get();
          if (snap.exists) {
            const entries = snap.data()?.entries || {};
            for (const [k, raw] of Object.entries(entries)) {
              try {
                store.set(k, JSON.parse(raw));
              } catch (e) {
                /* ignore corrupt entry */
              }
            }
          }
          loaded = true;
        })();
      }
      await loadPromise;
    }

    function persistStore() {
      const entries = {};
      for (const [k, v] of store.entries()) {
        if (v !== undefined) entries[k] = JSON.stringify(v);
      }
      const p = writeChain.then(() => docRef.set({ entries, updatedAt: Date.now() }));
      writeChain = p.catch(err => {
        console.error(`do_storage write error (${prefix}:${name}):`, err?.message || err);
      });
      pendingWrites.add(writeChain);
      writeChain.finally(() => pendingWrites.delete(writeChain));
      return p;
    }

    let ready = Promise.resolve();
    const ctx = {
      storage: {
        async get(keyOrKeys) {
          await ensureLoaded();
          if (Array.isArray(keyOrKeys)) {
            const out = new Map();
            for (const k of keyOrKeys) {
              if (store.has(k)) out.set(k, structuredClone(store.get(k)));
            }
            return out;
          }
          return store.has(keyOrKeys) ? structuredClone(store.get(keyOrKeys)) : undefined;
        },
        async put(k, v) {
          await ensureLoaded();
          if (typeof k === 'object' && k !== null) {
            for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b));
          } else {
            store.set(k, structuredClone(v));
          }
          return persistStore();
        },
        async deleteAll() {
          await ensureLoaded();
          store.clear();
          const p = writeChain.then(() => docRef.delete());
          writeChain = p.catch(() => {});
          pendingWrites.add(writeChain);
          writeChain.finally(() => pendingWrites.delete(writeChain));
          return p;
        },
        async setAlarm(at) {
          if (alarmTimer) nativeClearTimeout(alarmTimer);
          const delay = Math.max(0, Number(at) - Date.now());
          alarmTimer = nativeSetTimeout(() => {
            alarmTimer = null;
            if (instance && instance.alarm) {
              Promise.resolve(instance.alarm()).catch(err => {
                console.error(`alarm error (${prefix}:${name}):`, err?.message || err);
              });
            }
          }, delay);
          if (alarmTimer.unref) alarmTimer.unref();
        },
      },
      blockConcurrencyWhile(fn) {
        const p = ready.then(fn);
        ready = p.catch(err => {
          console.error(`DO init error (${prefix}:${name}):`, err?.message || err);
        });
        return p;
      },
      waitUntil(promise) {
        const p = Promise.resolve(promise).catch(() => {});
        pendingWrites.add(p);
        p.finally(() => pendingWrites.delete(p));
      },
      acceptWebSocket(ws, tags = []) {
        ws.tags = tags;
        ws._managed = true;
        ws._room = instance;
        ws._onDrop = sock => {
          const i = sockets.indexOf(sock);
          if (i >= 0) sockets.splice(i, 1);
        };
        sockets.push(ws);
      },
      getWebSockets() {
        return sockets.slice();
      },
      getTags(ws) {
        return ws.tags || [];
      },
    };

    instance = new DOClass(ctx, getEnv());
    entry = {
      instance,
      async fetch(input, init) {
        await ready;
        const req = input instanceof Request ? input : new Request(input, init);
        return instance.fetch(req);
      },
      stop() {
        if (alarmTimer) nativeClearTimeout(alarmTimer);
        for (const ws of sockets.slice()) ws.close(1001, 'shutdown');
      },
    };
    instances.set(name, entry);
    return entry;
  }

  return {
    idFromName: name => String(name),
    get: id => ({
      fetch: (input, init) => getOrCreate(String(id)).fetch(input, init),
    }),
    async flush() {
      await Promise.all([...pendingWrites]);
    },
    stopAll() {
      for (const entry of instances.values()) entry.stop();
    },
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
};

const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.wasm']);
const CACHEABLE_PREFIX = /^\/(js|css|fonts|icons|sounds)\//;
const MAX_MEM_CACHE_BYTES = 2 * 1024 * 1024;
const BROTLI_OPTS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };

function resolveStaticFile(distDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (e) {
    return null;
  }
  const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const clean = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidates = [join(distDir, clean)];
  if (!extname(clean)) candidates.push(join(distDir, `${clean}.html`));
  if (clean.endsWith('/')) candidates.push(join(distDir, clean, 'index.html'));

  const root = resolve(distDir);
  for (const cand of candidates) {
    const abs = resolve(cand);
    if (!abs.startsWith(root + '/') && abs !== root) continue;
    try {
      const st = statSync(abs);
      if (st.isFile()) return { path: abs, size: st.size, mtimeMs: st.mtimeMs };
    } catch (e) {
      /* try next */
    }
  }
  return null;
}

function chooseEncoding(acceptHeader) {
  const acc = String(acceptHeader || '');
  if (/\bbr\b/i.test(acc)) return 'br';
  if (/\bgzip\b/i.test(acc)) return 'gzip';
  return 'identity';
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch) return false;
  const clean = s => s.trim().replace(/^W\//, '');
  const target = clean(etag);
  return String(ifNoneMatch)
    .split(',')
    .some(part => part.trim() === '*' || clean(part) === target);
}

const API_EXACT = new Set([
  '/rooms',
  '/bots',
  '/player/get',
  '/player/set',
  '/player/stats',
  '/stats',
  '/leaderboard',
  '/d1',
  '/audit',
]);

function isApiPath(pathname) {
  return API_EXACT.has(pathname) || pathname === '/solo' || /^\/room\/[A-Z0-9]{3,8}$/.test(pathname);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function buildUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers.host || 'localhost';
  return `${proto}://${host}${req.url || '/'}`;
}

export async function createPokerServer({
  firestore = null,
  projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT,
  databaseId = process.env.FIRESTORE_DATABASE_ID || 'verve-poker-db',
  distDir = fileURLToPath(new URL('../dist', import.meta.url)),
  localDev = process.env.LOCAL_DEV === '1',
  enableCron = true,
  eagerInit = false,
} = {}) {
  let cronTimer = null;
  let closed = false;
  let backendState = null;

  const backendReady = (async () => {
    const [{ default: worker, Room, Lobby }, db] = await Promise.all([
      loadWorkerModule(),
      createFirestoreD1({ firestore, projectId, databaseId }),
    ]);
    const env = { DB: db, LOCAL_DEV: localDev ? '1' : '0' };
    const roomNS = createDONamespace(Room, 'room', db.firestore, () => env);
    const lobbyNS = createDONamespace(Lobby, 'lobby', db.firestore, () => env);
    env.ROOM = roomNS;
    env.LOBBY = lobbyNS;

    const runDayTick = () => {
      let task = Promise.resolve();
      const ctx = {
        waitUntil(p) {
          task = Promise.resolve(p).catch(err => {
            console.error('dayTick error:', err?.message || err);
          });
        },
      };
      return Promise.resolve(worker.scheduled({ scheduledTime: Date.now() }, env, ctx)).then(() => task);
    };

    backendState = { worker, db, env, roomNS, lobbyNS, runDayTick };

    if (enableCron && !closed) {
      // Run initial dayTick in background so first API/WS requests aren't stalled behind it.
      runDayTick();
      cronTimer = nativeSetInterval(() => {
        runDayTick();
      }, 60_000);
      if (cronTimer.unref) cronTimer.unref();
    }
    return backendState;
  })();

  // Prevent unhandled rejection if backend init fails before an API route awaits it.
  backendReady.catch(err => {
    console.error('backend init error:', err?.message || err);
  });

  if (eagerInit) await backendReady;

  const staticCache = new Map();
  function getStaticEntry(filePath, size, mtimeMs) {
    const cached = staticCache.get(filePath);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached;
    const ext = extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const compressible = COMPRESSIBLE_EXT.has(ext) && size >= 512;
    if (size > MAX_MEM_CACHE_BYTES) {
      const entry = {
        streamed: true,
        path: filePath,
        size,
        mtimeMs,
        contentType,
        compressible: false,
        etag: `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`,
      };
      staticCache.set(filePath, entry);
      return entry;
    }
    const raw = readFileSync(filePath);
    const hash = createHash('sha1').update(raw).digest('base64url').slice(0, 16);
    const entry = {
      streamed: false,
      path: filePath,
      size,
      mtimeMs,
      contentType,
      compressible,
      etag: `"${hash}"`,
      raw,
      br: null,
      gz: null,
    };
    staticCache.set(filePath, entry);
    return entry;
  }

  function encodedPayload(entry, encoding) {
    if (!entry.compressible || encoding === 'identity') return { body: entry.raw, encoding: null };
    if (encoding === 'br') {
      if (entry.br === null) {
        const comp = brotliCompressSync(entry.raw, BROTLI_OPTS);
        entry.br = comp.length < entry.raw.length ? comp : false;
      }
      return entry.br ? { body: entry.br, encoding: 'br' } : { body: entry.raw, encoding: null };
    }
    if (encoding === 'gzip') {
      if (entry.gz === null) {
        const comp = gzipSync(entry.raw, { level: 6 });
        entry.gz = comp.length < entry.raw.length ? comp : false;
      }
      return entry.gz ? { body: entry.gz, encoding: 'gzip' } : { body: entry.raw, encoding: null };
    }
    return { body: entry.raw, encoding: null };
  }

  const wss = new WebSocketServer({ noServer: true });

  const server = http.createServer(async (nodeReq, nodeRes) => {
    const urlStr = buildUrl(nodeReq);
    let url;
    try {
      url = new URL(urlStr);
    } catch (e) {
      nodeRes.writeHead(400);
      nodeRes.end('bad request');
      return;
    }

    // Fast-path /health immediately without waiting for Firestore initialization.
    if (url.pathname === '/health') {
      nodeRes.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      nodeRes.end(nodeReq.method === 'HEAD' ? undefined : 'ok');
      return;
    }

    if (isApiPath(url.pathname)) {
      try {
        const { worker, env } = await backendReady;
        const headers = new Headers();
        for (const [k, v] of Object.entries(nodeReq.headers)) {
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        }
        const hasBody = nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD';
        const body = hasBody ? await readBody(nodeReq) : undefined;
        const webReq = new Request(urlStr, { method: nodeReq.method, headers, body });
        const webRes = await worker.fetch(webReq, env);
        const resHeaders = {};
        webRes.headers.forEach((v, k) => {
          resHeaders[k] = v;
        });
        if (nodeReq.method === 'HEAD' || webRes.body == null) {
          nodeRes.writeHead(webRes.status, resHeaders);
          nodeRes.end();
        } else {
          let buf = Buffer.from(await webRes.arrayBuffer());
          const enc = chooseEncoding(nodeReq.headers['accept-encoding']);
          if (buf.length >= 1024 && enc !== 'identity' && !resHeaders['content-encoding']) {
            const comp = enc === 'br' ? brotliCompressSync(buf, BROTLI_OPTS) : gzipSync(buf, { level: 6 });
            if (comp.length < buf.length) {
              buf = comp;
              resHeaders['content-encoding'] = enc;
              resHeaders.vary = resHeaders.vary ? `${resHeaders.vary}, Accept-Encoding` : 'Accept-Encoding';
            }
          }
          resHeaders['content-length'] = buf.length;
          nodeRes.writeHead(webRes.status, resHeaders);
          nodeRes.end(buf);
        }
      } catch (err) {
        console.error('request error:', err?.message || err);
        if (!nodeRes.headersSent) {
          nodeRes.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        }
        nodeRes.end('internal error');
      }
      return;
    }

    if (nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD') {
      nodeRes.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      nodeRes.end('method not allowed');
      return;
    }

    const file = resolveStaticFile(distDir, url.pathname);
    if (!file) {
      nodeRes.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      nodeRes.end('not found');
      return;
    }

    const entry = getStaticEntry(file.path, file.size, file.mtimeMs);
    const isStamped = url.searchParams.has('v') && CACHEABLE_PREFIX.test(url.pathname);
    const cacheControl = isStamped
      ? 'public, max-age=31536000, immutable'
      : CACHEABLE_PREFIX.test(url.pathname)
        ? 'public, max-age=600, stale-while-revalidate=2592000'
        : 'no-cache';

    const headers = {
      'content-type': entry.contentType,
      'cache-control': cacheControl,
      etag: entry.etag,
    };
    if (entry.compressible) headers.vary = 'Accept-Encoding';

    if (etagMatches(nodeReq.headers['if-none-match'], entry.etag)) {
      nodeRes.writeHead(304, headers);
      nodeRes.end();
      return;
    }

    if (entry.streamed) {
      headers['content-length'] = entry.size;
      nodeRes.writeHead(200, headers);
      if (nodeReq.method === 'HEAD') {
        nodeRes.end();
        return;
      }
      createReadStream(entry.path).pipe(nodeRes);
      return;
    }

    const { body, encoding } = encodedPayload(entry, chooseEncoding(nodeReq.headers['accept-encoding']));
    if (encoding) headers['content-encoding'] = encoding;
    headers['content-length'] = body.length;
    nodeRes.writeHead(200, headers);
    if (nodeReq.method === 'HEAD') {
      nodeRes.end();
      return;
    }
    nodeRes.end(body);
  });

  server.on('upgrade', async (nodeReq, socket, head) => {
    const urlStr = buildUrl(nodeReq);
    try {
      const { worker, env } = await backendReady;
      const headers = new Headers();
      for (const [k, v] of Object.entries(nodeReq.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      const webReq = new Request(urlStr, { method: 'GET', headers });
      const webRes = await worker.fetch(webReq, env);
      if (webRes.status === 101 && webRes.webSocket) {
        wss.handleUpgrade(nodeReq, socket, head, realWs => {
          webRes.webSocket._attach(realWs);
        });
      } else {
        const text = await webRes.text().catch(() => 'upgrade rejected');
        socket.write(
          `HTTP/1.1 ${webRes.status} Error\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`,
        );
        socket.destroy();
      }
    } catch (err) {
      console.error('upgrade error:', err?.message || err);
      socket.destroy();
    }
  });

  return {
    server,
    ready: backendReady,
    get db() {
      return backendState?.db || null;
    },
    get env() {
      return backendState?.env || null;
    },
    async runDayTick() {
      const b = await backendReady;
      return b.runDayTick();
    },
    async shutdown() {
      closed = true;
      if (cronTimer) nativeClearInterval(cronTimer);
      await new Promise(res => server.close(() => res()));
      const b = await backendReady.catch(() => null);
      if (b) {
        b.roomNS.stopAll();
        b.lobbyNS.stopAll();
        await Promise.all([b.db.flush(), b.roomNS.flush(), b.lobbyNS.flush()]);
        b.db.close();
      }
    },
  };
}

// Direct CLI entrypoint for Cloud Run (`npm start` / `node server/cloudrun.js`)
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const app = await createPokerServer({ eagerInit: false });
  app.server.listen(port, '0.0.0.0', () => {
    console.log(`Verve Poker server listening on http://0.0.0.0:${port}`);
  });
  const onSignal = async () => {
    await app.shutdown();
    process.exit(0);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
}
