// Day and night: the colour of the felt has to lie under the whole page and be there from the first moment, since a phone
// fills the strip behind its status bar with what is under the page.
import '../tools/headless.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { setSkin } = await import('../js/settings.js');
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const css = read('css/tokens.css'),
  DAY = /:root\{[^}]*?--felt:(#\w+)/.exec(css)[1],
  NIGHT = /\[data-skin="f2"\]\{[^}]*?--felt:(#\w+)/.exec(css)[1];
const page = bar => ({
  documentElement: { dataset: {} },
  querySelector: s => (s.includes('theme-color') ? bar : null),
});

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

for (const file of ['landing.html', 'index.html'])
  test(`${file} opens at night in the night's colours, before any of its files are there`, () => {
    const html = read(file),
      head = html.slice(0, html.indexOf('<link rel="stylesheet"')),
      code = [...head.matchAll(/<script>([^]*?)<\/script>/g)].map(m => m[1]).join('\n');
    const opened = getItem => {
      const bar = { content: /name="theme-color" content="(#\w+)"/.exec(head)[1] },
        doc = page(bar);
      new Function('document', 'localStorage', 'location', code)(doc, { getItem }, { search: '', hash: '' });
      return [doc.documentElement.dataset.skin, bar.content];
    };
    assert.deepEqual(
      opened(k => (k === 'poker.skin' ? 'f2' : null)),
      ['f2', NIGHT],
    );
    assert.deepEqual(
      opened(k => (k === 'poker.skin' ? 'f1' : null)),
      [undefined, DAY],
    );
    assert.deepEqual(
      opened(() => null),
      [undefined, DAY],
      'nothing chosen yet',
    );
    assert.deepEqual(
      opened(() => {
        throw new Error('no storage');
      }),
      [undefined, DAY],
      'a browser that keeps nothing',
    );
  });
