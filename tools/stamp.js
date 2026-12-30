// Version every script and stylesheet by its content, so a deploy never mixes old and new files from the browser cache.
// Each page gets an import map with the versioned addresses, and names every module it starts with, so the browser
// fetches them all at once instead of finding them import by import. Sources are never edited.
//   node tools/stamp.js          update the pages
//   node tools/stamp.js --check  exit 1 if one is stale (also run by the tests)
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { posix, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGES = ['index.html', 'landing.html'];
const root = join(fileURLToPath(import.meta.url), '../..');
const read = f => readFileSync(join(root, f), 'utf8');
const versioned = f => `${f}?v=${createHash('sha1').update(read(f)).digest('hex').slice(0, 8)}`;

function modules(dir = 'js') {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? modules(`${dir}/${e.name}`) : e.name.endsWith('.js') ? [`${dir}/${e.name}`] : [],
  );
}
// what a script, or a page's own script, imports, and what that imports in turn; not what import() fetches later
function imported(text, dir, seen) {
  for (const [, a, b] of text.matchAll(
    /^import\s(?:[^;']*?from\s*)?'(\.[^']+)'|^\}\s*from\s*'(\.[^']+)'/gm,
  )) {
    const f = posix.join(dir, a || b);
    if (seen.has(f)) continue;
    seen.add(f);
    imported(read(f), posix.dirname(f), seen);
  }
  return seen;
}

export function stamped(html) {
  // take off what an earlier run put on
  html = html
    .replace(/<script type="importmap">[\s\S]*?<\/script>\n/, '')
    .replace(/<link rel="modulepreload"[^>]*>\n/g, '')
    .replace(/((?:src|href)="(?:js|css)\/[\w./-]+)\?v=\w+"/g, '$1"');
  const [, entry] = html.match(/<script type="module" src="([^"]+)"/) || [],
    first = entry
      ? imported(read(entry), posix.dirname(entry), new Set([entry]))
      : imported(html, '.', new Set()),
    // everything, for a page that fetches more later
    all = entry ? modules().sort() : [...first].sort();
  const imports = Object.fromEntries(all.map(f => ['./' + f, './' + versioned(f)]));
  return html
    .replace(/((?:src|href)=")((?:js|css)\/[\w./-]+)"/g, (_, attr, f) => `${attr}${versioned(f)}"`)
    .replace(
      '<script type="module"',
      `<script type="importmap">\n${JSON.stringify({ imports }, null, 2)}\n</script>\n` +
        [...first].map(f => `<link rel="modulepreload" href="${versioned(f)}">\n`).join('') +
        '<script type="module"',
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stale = PAGES.filter(f => stamped(read(f)) !== read(f));
  if (process.argv.includes('--check')) {
    if (stale.length) console.error(`${stale.join(', ')}: stale, run \`node tools/stamp.js\``);
    else console.log('pages up to date');
    process.exit(stale.length ? 1 : 0);
  }
  for (const f of stale) writeFileSync(join(root, f), stamped(read(f)));
  console.log(stale.length ? `stamped ${stale.join(', ')}` : 'pages up to date');
}
