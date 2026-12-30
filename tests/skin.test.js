// Day and night, which are not only a matter of the page: a phone fills the strips behind its status bar and behind
// Safari's lower bar itself, with colours it takes from the page.
import '../tools/headless.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const { setSkin } = await import('../js/settings.js');
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const css = read('css/tokens.css'),
  DAY = /:root\{[^}]*?--felt:(#\w+)/.exec(css)[1],
  NIGHT = /\[data-skin="f2"\]\{[^}]*?--felt:(#\w+)/.exec(css)[1];
const page = bar => ({
  documentElement: { dataset: {} },
  querySelector: s => (s.includes('theme-color') ? bar : null),
});

// what lies on the page now, and the frames still to come
const there = [],
  frames = [];
document.createElement = () => {
  const el = { remove: () => there.splice(there.indexOf(el), 1) };
  return el;
};
document.body.append = (...els) => there.push(...els);
globalThis.requestAnimationFrame = fn => frames.push(fn);
const nextFrame = () => frames.splice(0).forEach(fn => fn());

test('the night lies under the whole page, not only on what is drawn over it', () => {
  const bar = {};
  document.querySelector = page(bar).querySelector;
  setSkin('f2');
  assert.equal(document.documentElement.dataset.skin, 'f2');
  assert.equal(bar.content, NIGHT);
  setSkin('f1');
  assert.equal(document.documentElement.dataset.skin, 'f1');
  assert.equal(bar.content, DAY);
});

test('a phone hears of the change, by something that lies along both edges for a moment', () => {
  nextFrame();
  nextFrame();
  for (const skin of ['f2', 'f1']) {
    setSkin(skin);
    nextFrame(); // what a page asks for in a frame is done before it is drawn
    assert.deepEqual(
      there.map(el => el.className),
      ['edge top', 'edge low'],
      'one frame is drawn with them',
    );
    nextFrame();
    assert.equal(there.length, 0, 'and the next without');
  }
});

test('what lies along the edges is what WebKit looks at (LocalFrameView::fixedContainerEdges)', () => {
  const styles = readdirSync(new URL('../css/', import.meta.url))
      .map(f => read('css/' + f))
      .join('\n'),
    rule = s => styles.split(`\n${s}{`)[1]?.split('}')[0].split(';') ?? [],
    edge = rule('.edge'),
    value = name => parseFloat(edge.find(d => d.startsWith(name + ':'))?.split(':')[1]);
  for (const d of ['position:fixed', 'left:0', 'right:0']) assert.ok(edge.includes(d), d);
  assert.ok(value('height') > 10 && value('height') < 40, 'neither a line nor as large as the screen');
  const others = styles.replace(/\.edge\{[^}]*\}/, '');
  for (const [, z] of others.matchAll(/z-index:(\d+)/g)) assert.ok(value('z-index') > z, `above ${z}`);
  assert.deepEqual(rule('.edge.top'), ['top:0', 'background:var(--felt)']);
  assert.deepEqual(rule('.edge.low'), ['bottom:0', 'background:var(--page)']);
});

test('the cover changes too when one comes back to it from the game', () => {
  const head = read('landing.html').split('<link rel="stylesheet"')[0],
    bar = {},
    doc = page(bar);
  let skin = null,
    shown;
  new Function(
    'document',
    'localStorage',
    'location',
    'addEventListener',
    /<script>([^]*?)<\/script>/.exec(head)[1],
  )(
    doc,
    { getItem: k => (k === 'poker.skin' ? skin : null) },
    { search: '', hash: '' },
    (what, fn) => what === 'pageshow' && (shown = fn),
  );
  for (const [now, felt] of [
    ['f2', NIGHT],
    ['f1', DAY],
    ['f2', NIGHT],
  ]) {
    skin = now;
    shown();
    assert.deepEqual([doc.documentElement.dataset.skin, bar.content], [now, felt]);
  }
});

for (const file of ['landing.html', 'index.html'])
  test(`${file} opens at night in the night's colours, before any of its files are there`, () => {
    const html = read(file),
      head = html.slice(0, html.indexOf('<link rel="stylesheet"')),
      code = [...head.matchAll(/<script>([^]*?)<\/script>/g)].map(m => m[1]).join('\n');
    const opened = getItem => {
      const bar = { content: /name="theme-color" content="(#\w+)"/.exec(head)[1] },
        doc = page(bar);
      new Function('document', 'localStorage', 'location', code)(doc, { getItem }, { search: '', hash: '' });
      return [doc.documentElement.dataset.skin ?? 'f1', bar.content];
    };
    assert.deepEqual(
      opened(k => (k === 'poker.skin' ? 'f2' : null)),
      ['f2', NIGHT],
    );
    assert.deepEqual(
      opened(k => (k === 'poker.skin' ? 'f1' : null)),
      ['f1', DAY],
    );
    assert.deepEqual(
      opened(() => null),
      ['f1', DAY],
      'nothing chosen yet',
    );
    assert.deepEqual(
      opened(() => {
        throw new Error('no storage');
      }),
      ['f1', DAY],
      'a browser that keeps nothing',
    );
  });
