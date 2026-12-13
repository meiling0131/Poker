// Counters are local to one request or hand. Never log SQL, player identities, cards or tokens.
export function counters() {
  return {
    reads: 0,
    writes: 0,
    batches: 0,
    failures: 0,
    dbMs: 0,
    frames: 0,
    bytes: 0,
    saves: 0,
    keys: 0,
    retries: 0,
  };
}
export function report(event, fields) {
  console.log(JSON.stringify({ service: 'poker', event, ...fields }));
}

export function measured(db, metrics) {
  if (!db) return db;
  const raw = new WeakMap();
  async function track(fn) {
    const start = Date.now();
    try {
      return await fn();
    } catch (e) {
      metrics.failures++;
      throw e;
    } finally {
      metrics.dbMs += Date.now() - start;
    }
  }
  function wrap(stmt, kind) {
    const out = {
      bind: (...args) => wrap(stmt.bind(...args), kind),
    };
    for (const method of ['run', 'first', 'all', 'raw']) {
      out[method] = (...args) => {
        metrics[kind]++;
        return track(() => stmt[method](...args));
      };
    }
    raw.set(out, { stmt, kind });
    return out;
  }
  return {
    prepare: sql => wrap(db.prepare(sql), /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql) ? 'reads' : 'writes'),
    batch(list) {
      metrics.batches++;
      const statements = list.map(s => {
        const { stmt, kind } = raw.get(s);
        metrics[kind]++;
        return stmt;
      });
      return track(() => db.batch(statements));
    },
  };
}
