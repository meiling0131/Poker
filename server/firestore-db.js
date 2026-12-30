// D1-compatible SQLite engine with Firestore Enterprise write-through persistence.
// Runs all migrations/*.sql in an in-memory node:sqlite database (100% SQL fidelity for
// server/bank.js, server/day.js, server/games.js, server/player.js, server/audit.js),
// hydrates all tables from Firestore on startup, and persists changed rows to Firestore
// collections after every mutating run() or batch().
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MAX_BATCH_OPS = 450;

export const TABLES = [
  { name: 'players', key: r => String(r.id) },
  { name: 'transactions', key: r => String(r.id) },
  { name: 'games', key: r => `${r.game_id}__${r.player_id}` },
  { name: 'stats', key: r => `${r.player_id}__${r.is_previous_day}` },
  { name: 'day_state', key: r => String(r.id) },
  { name: 'staging', key: r => String(r.player_id) },
  { name: 'leaderboard', key: r => `${r.period}__${r.player_id}` },
];

const TABLE_BY_NAME = new Map(TABLES.map(t => [t.name, t]));
const TABLE_RE = new RegExp(`\\b(${TABLES.map(t => t.name).join('|')})\\b`, 'gi');

const safeDocId = id => String(id).replace(/\//g, '%2F');

function touchedTables(queries) {
  const found = new Set();
  for (const q of queries) {
    let m;
    TABLE_RE.lastIndex = 0;
    while ((m = TABLE_RE.exec(q)) !== null) found.add(m[1].toLowerCase());
  }
  return found.size ? [...found] : TABLES.map(t => t.name);
}

function cleanRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v === undefined ? null : v;
  }
  return out;
}

export async function createFirestoreD1({
  firestore = null,
  projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT,
  databaseId = process.env.FIRESTORE_DATABASE_ID || 'verve-poker-db',
  migrationsDir = MIGRATIONS_DIR,
} = {}) {
  let fsClient = firestore;
  if (!fsClient) {
    const { Firestore } = await import('@google-cloud/firestore');
    fsClient = new Firestore({
      ...(projectId ? { projectId } : {}),
      databaseId,
    });
  }

  const sql = new DatabaseSync(':memory:');
  const files = readdirSync(migrationsDir)
    .filter(n => n.endsWith('.sql'))
    .sort();
  for (const file of files) {
    sql.exec(readFileSync(new URL(file, migrationsDir), 'utf8'));
  }

  // Record valid column lists per table from the migrated schema.
  const tableCols = new Map();
  for (const t of TABLES) {
    const cols = sql
      .prepare(`PRAGMA table_info("${t.name}")`)
      .all()
      .map(c => c.name);
    tableCols.set(t.name, cols);
  }

  // Hydrate SQLite from Firestore collections (players first for FK clarity).
  const snapshots = new Map();
  const docsByTable = await Promise.all(
    TABLES.map(async t => {
      const snap = await fsClient.collection(t.name).get();
      const rows = [];
      snap.forEach(doc => rows.push(doc.data()));
      return [t.name, rows];
    }),
  );

  sql.exec('PRAGMA foreign_keys = OFF');
  sql.exec('BEGIN');
  try {
    for (const [name, rows] of docsByTable) {
      const validCols = tableCols.get(name);
      if (!rows.length) continue;
      const quoted = validCols.map(c => `"${c}"`).join(', ');
      const marks = validCols.map(() => '?').join(', ');
      const insert = sql.prepare(`INSERT OR REPLACE INTO "${name}" (${quoted}) VALUES (${marks})`);
      for (const data of rows) {
        const vals = validCols.map(c => (c in data && data[c] !== undefined ? data[c] : null));
        insert.run(...vals);
      }
    }
    sql.exec('COMMIT');
  } catch (e) {
    sql.exec('ROLLBACK');
    throw e;
  } finally {
    sql.exec('PRAGMA foreign_keys = ON');
  }

  // Build canonical snapshots from hydrated SQLite state.
  for (const t of TABLES) {
    const map = new Map();
    for (const raw of sql.prepare(`SELECT * FROM "${t.name}"`).all()) {
      const row = cleanRow(raw);
      map.set(safeDocId(t.key(row)), JSON.stringify(row));
    }
    snapshots.set(t.name, map);
  }

  const totalChanges = () => Number(sql.prepare('SELECT total_changes() AS n').get().n);

  let syncChain = Promise.resolve();

  function computeOps(tableNames) {
    const ops = [];
    for (const name of tableNames) {
      const t = TABLE_BY_NAME.get(name);
      if (!t) continue;
      const prev = snapshots.get(name);
      const next = new Map();
      for (const raw of sql.prepare(`SELECT * FROM "${name}"`).all()) {
        const row = cleanRow(raw);
        const docId = safeDocId(t.key(row));
        const encoded = JSON.stringify(row);
        next.set(docId, encoded);
        if (prev.get(docId) !== encoded) {
          ops.push({ type: 'set', table: name, docId, row });
        }
      }
      for (const docId of prev.keys()) {
        if (!next.has(docId)) {
          ops.push({ type: 'delete', table: name, docId });
        }
      }
      snapshots.set(name, next);
    }
    return ops;
  }

  async function commitOps(ops) {
    for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
      const chunk = ops.slice(i, i + MAX_BATCH_OPS);
      const batch = fsClient.batch();
      for (const op of chunk) {
        const ref = fsClient.collection(op.table).doc(op.docId);
        if (op.type === 'set') batch.set(ref, op.row);
        else batch.delete(ref);
      }
      await batch.commit();
    }
  }

  function scheduleSync(tableNames) {
    const ops = computeOps(tableNames);
    if (!ops.length) return syncChain;
    const job = syncChain.then(() => commitOps(ops));
    syncChain = job.catch(err => {
      console.error('firestore-db sync error:', err?.message || err);
    });
    return job;
  }

  const execSync = (q, args, how) => {
    const st = sql.prepare(q);
    if (how === 'first') return st.get(...args) ?? null;
    if (how === 'all') return { results: st.all(...args) };
    const r = st.run(...args);
    return { meta: { changes: Number(r.changes) } };
  };

  const db = {
    sql,
    firestore: fsClient,
    prepare(q) {
      const stmt = {
        args: [],
        q,
        bind(...args) {
          return Object.assign(Object.create(stmt), { args });
        },
        async first() {
          return execSync(q, this.args, 'first');
        },
        async all() {
          return execSync(q, this.args, 'all');
        },
        async run() {
          const before = totalChanges();
          const res = execSync(q, this.args, 'run');
          if (totalChanges() !== before) {
            await scheduleSync(touchedTables([q]));
          }
          return res;
        },
      };
      return stmt;
    },
    async batch(list) {
      const before = totalChanges();
      let out;
      sql.exec('BEGIN');
      try {
        out = list.map(s => execSync(s.q, s.args, /^\s*select/i.test(s.q) ? 'all' : 'run'));
        sql.exec('COMMIT');
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
      if (totalChanges() !== before) {
        await scheduleSync(touchedTables(list.map(s => s.q)));
      }
      return out;
    },
    async flush() {
      await syncChain;
    },
    close() {
      sql.close();
    },
  };

  return db;
}
