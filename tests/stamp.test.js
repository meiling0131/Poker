import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAGES, stamped } from '../tools/stamp.js';

for (const page of PAGES)
  test(`${page} names the current scripts and styles (run \`node tools/stamp.js\`)`, () => {
    const html = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
    assert.equal(stamped(html), html);
    // the bots' brain is fetched later, never with the page
    assert.ok(!/modulepreload[^>]*strategy-net/.test(html));
  });
