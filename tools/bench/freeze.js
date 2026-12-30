// The bots of an earlier commit in a folder of their own, to measure today's against them (bench.js --against):
//   node tools/bench/freeze.js <commit> <folder>
// Their own modules come from that commit; the table, the cards, the dealer and what is remembered of a player stay
// those of this checkout.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [rev, folder] = process.argv.slice(2);
if (!folder) throw new Error('node tools/bench/freeze.js <commit> <folder>');
const root = new URL('../../', import.meta.url),
  shared = [
    'cards',
    'chips',
    'engine',
    'i18n',
    'online',
    'settings',
    'squid',
    'state',
    'stats',
    'table',
    'talk',
    'util',
  ];
mkdirSync(folder, { recursive: true });
const todo = ['bots.js'];
for (let k = 0; k < todo.length; k++) {
  const text = execFileSync('git', ['show', `${rev}:js/${todo[k]}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  const own = text.replace(/from '\.\/([\w-]+)\.js'/g, (all, name) => {
    if (shared.includes(name)) return `from '${new URL(`js/${name}.js`, root).href}'`;
    if (!todo.includes(name + '.js')) todo.push(name + '.js');
    return all;
  });
  writeFileSync(join(folder, todo[k]), own);
}
console.log(`${resolve(folder)}: ${todo.join(', ')} of ${rev}`);
