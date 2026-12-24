// A D1 stand-in over node:sqlite with the real migrations applied. batch() is one transaction, like D1.
// upTo: only as far as this one ('0010'), as the database was before the others; migrate() then applies those.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

const DIR = new URL('../migrations/', import.meta.url);

export function fakeD1(upTo = '9999') {
  const sql = new DatabaseSync(':memory:'),
    files = readdirSync(DIR)
      .filter(n => n.endsWith('.sql'))
      .sort();
  const migrate = (last = '9999') => {
    while (files.length && files[0].slice(0, 4) <= last)
      sql.exec(readFileSync(new URL(files.shift(), DIR), 'utf8'));
  };
  migrate(upTo);
  const exec = (q, args, how) => {
    const st = sql.prepare(q);
    if (how === 'first') return st.get(...args) ?? null;
    if (how === 'all') return { results: st.all(...args) };
    const r = st.run(...args);
    return { meta: { changes: Number(r.changes) } };
  };
  const db = {
    sql,
    migrate,
    prepare(q) {
      const stmt = {
        args: [],
        bind(...args) {
          return Object.assign(Object.create(stmt), { args });
        },
        async first() {
          return exec(q, this.args, 'first');
        },
        async all() {
          return exec(q, this.args, 'all');
        },
        async run() {
          return exec(q, this.args, 'run');
        },
        q,
      };
      return stmt;
    },
    async batch(list) {
      sql.exec('BEGIN');
      try {
        const out = list.map(s => exec(s.q, s.args, /^\s*select/i.test(s.q) ? 'all' : 'run'));
        sql.exec('COMMIT');
        return out;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
    rows: q => sql.prepare(q).all(),
  };
  return db;
}
