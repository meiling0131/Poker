// One serialization per public field per broadcast. The cache contains no hole cards.
// A socket's baseline lives in memory only: on reconnect or wake we send a snapshot.
const historyFields = new Set(['log', 'ledger', 'book', 'stats']);

export function publicFrames(state, seats) {
  const cache = new Map();
  const rows = seats.map(p => JSON.stringify(p));
  const fields = new Map([['seats', '[' + rows.join(',') + ']']]);
  const source = { ...state, seats };
  delete source.mine;
  return lean => {
    if (!cache.has(lean)) {
      const encoded = new Map();
      for (const [key, value] of Object.entries(source)) {
        if (lean && historyFields.has(key) && !(key === 'stats' && state.mode === 'online')) continue;
        if (!fields.has(key)) fields.set(key, JSON.stringify(value));
        if (fields.get(key) !== undefined) encoded.set(key, fields.get(key));
      }
      cache.set(lean, { encoded, rows, patches: new WeakMap() });
    }
    return cache.get(lean);
  };
}

function join(fields) {
  return Array.from(fields, ([key, value]) => JSON.stringify(key) + ':' + value).join(',');
}

function patch(current, previous) {
  let result = current.patches.get(previous);
  if (!result) {
    const removed = [...previous.encoded.keys()].filter(k => !current.encoded.has(k));
    const changes = [...current.encoded].filter(([k, value]) => previous.encoded.get(k) !== value);
    let seats = '';
    if (current.rows.length === previous.rows.length) {
      const edits = [];
      current.rows.forEach((row, i) => {
        if (row !== previous.rows[i]) edits.push([i, row]);
      });
      if (edits.length && edits.length < current.rows.length) {
        changes.splice(
          changes.findIndex(([key]) => key === 'seats'),
          1,
        );
        seats = ',"seats":{' + join(edits.map(([i, row]) => [String(i), row])) + '}';
      }
    }
    result = { seats, removed: JSON.stringify(removed), changes: join(changes) };
    current.patches.set(previous, result);
  }
  return result;
}

export function tableFrame(current, mine, prior, delta) {
  const privateField = '"mine":' + JSON.stringify(mine);
  const next = (prior?.revision || 0) + 1;
  if (delta && prior) {
    const { removed, changes, seats } = patch(current, prior.snapshot);
    const body = changes ? changes + ',' + privateField : privateField;
    return {
      revision: next,
      snapshot: current,
      text: `{"t":"patch","base":${prior.revision},"rev":${next},"remove":${removed}${seats},"set":{${body}}}`,
    };
  }
  current.full ??= join(current.encoded);
  const rev = delta ? `,"rev":${next}` : '';
  return {
    revision: next,
    snapshot: current,
    text: `{"t":"table"${rev},"S":{${current.full},${privateField}}}`,
  };
}
