// Turing's engine off the page's thread (a Web Worker, started by turing.js): a re-solve takes a second or two, and
// the table goes on drawing meanwhile. The worker fetches the module and the blueprints itself, then answers in the
// order asked:
//   {id, op: 'load', wasm, blueprints, seed}  -> {id, n} (blueprints loaded)
//   {id, op: 'decide', v}                     -> {id, k, amount} (k as the module's decide; amount for a raise)
//   {op: 'observe', v}, {op: 'new_match'}        (no answer)
// and {id, error} when something fails (id as asked, if any; a trap leaves the module unusable: the page turns
// Turing off).
let W = null;

async function gunzip(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return b; // already plain (a server that decompressed it)
  const out = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

function call(name, v) {
  const b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
    p = W.alloc(b.length);
  new Uint8Array(W.memory.buffer, p, b.length).set(b);
  const r = W[name](p, b.length);
  W.dealloc(p, b.length);
  return r;
}

async function load(m) {
  const get = async u => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`${u}: ${r.status}`);
    return r.arrayBuffer();
  };
  const [wasm, bp] = await Promise.all([get(m.wasm), get(m.blueprints)]);
  // the engine's clock for its time budgets
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now_ms: () => performance.now() } });
  const w = instance.exports,
    b = await gunzip(bp),
    p = w.alloc(b.length);
  new Uint8Array(w.memory.buffer, p, b.length).set(b);
  const n = w.load(p, b.length, m.seed >>> 0);
  w.dealloc(p, b.length);
  if (n <= 0) throw new Error('turing: no blueprints');
  W = w;
  return n;
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.op === 'load') self.postMessage({ id: m.id, n: await load(m) });
    else if (m.op === 'decide') {
      const k = W ? call('decide', m.v) : -1;
      self.postMessage({ id: m.id, k, amount: k === 2 ? W.amount() : 0 });
    } else if (m.op === 'observe') {
      if (W) call('observe', m.v);
    } else if (m.op === 'new_match') {
      if (W) W.new_match();
    }
  } catch (err) {
    W = null;
    self.postMessage({ id: m.id, error: String((err && err.message) || err) });
  }
};
