// How good the bots are and how they play, over tens of thousands of hands in a minute or two:
//   node tools/bench/bench.js [people] [hands]          the bots of this checkout, big blinds per 100 hands
//   node tools/bench/bench.js [people] [hands] --against <folder>
//                                                       each bot next to its older self, on the same deals
// people: who sits in seat 0, one of people.js, several with commas, or `evening` (the usual mix; the default).
// The folder with the older bots comes from freeze.js. Every number is given with its 95% range.
import { availableParallelism } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HANDS = 200; // in one session
const args = process.argv.slice(2),
  against = args.includes('--against') ? args.splice(args.indexOf('--against'), 2)[1] : null,
  [who = 'evening', hands = '24000', part = ''] = args;

const { people, EVENING } = await import('./people.js'),
  list = who === 'evening' ? EVENING : who.split(',');
if (!list.every(k => people[k])) {
  console.error(`seat 0 can be: evening, ${Object.keys(people).join(', ')}`);
  process.exit(1);
}
if (part) {
  // one of the processes: sessions `from` … `to`
  const { duel, brain, noCounts, addCounts } = await import('./world.js');
  const now = await brain('now'),
    base = against ? await brain(against) : now,
    seats = [1, 2, 3, 4, 5, 6],
    out = Array.from({ length: 7 }, () => ({ n: 0, sum: 0, sq: 0, more: 0, moreSq: 0, counts: noCounts(), was: noCounts() })); // prettier-ignore
  const [from, to] = part.split('-').map(Number);
  for (let s = from; s < to; s++) {
    const r = await duel({ base, fresh: against ? now : null, groups: against ? seats.map(k => [k]) : [], you: people[list[s % list.length]], hands: HANDS, session: s }); // prettier-ignore
    for (let k = 0; k < 7; k++) {
      const o = out[k];
      for (const x of r.made[k].net) {
        o.n++;
        o.sum += x;
        o.sq += x * x;
      }
      addCounts(o.was, r.made[k].counts);
      if (!against || !k) continue;
      for (const x of r.changed[k - 1].more) {
        o.more += x;
        o.moreSq += x * x;
      }
      addCounts(o.counts, r.changed[k - 1].counts);
    }
  }
  console.log(JSON.stringify(out));
} else {
  const cores = availableParallelism(),
    sessions = Math.ceil(Number(hands) / HANDS / cores),
    t0 = Date.now();
  const parts = await Promise.all(
    Array.from({ length: cores }, (_, k) => {
      const a = [fileURLToPath(import.meta.url), who, hands, `${1 + k * sessions}-${1 + (k + 1) * sessions}`];
      if (against) a.push('--against', against);
      return new Promise((done, fail) => {
        const child = spawn(process.execPath, a, { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        child.stdout.on('data', x => (text += x));
        child.on('close', code =>
          code ? fail(new Error('a process stopped with ' + code)) : done(JSON.parse(text)),
        );
      });
    }),
  );
  const add = (a, b) => {
    for (const k in b) typeof b[k] === 'object' ? add((a[k] ||= {}), b[k]) : (a[k] = (a[k] || 0) + b[k]);
    return a;
  };
  const all = Array.from({ length: 7 }, (_, k) => parts.reduce((a, p) => add(a, p[k]), {})),
    names = ['you', 'Joe', 'sc', 'ST', 'Turing', 'Kmetsch', 'dwan'],
    n = all[0].n;
  const per100 = (sum, sq) => {
    const m = sum / n;
    return `${(m >= 0 ? '+' : '') + (100 * m).toFixed(1)}`.padStart(7) + ` ±${(196 * Math.sqrt((sq / n - m * m) / n)).toFixed(1)}`.padEnd(7); // prettier-ignore
  };
  const share = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '–').padStart(6);
  const style = c =>
    [share(c.plays, c.hands), share(c.raises, c.hands), share(c.limps, c.canLimp), (c.opens ? (c.openBB / c.opens).toFixed(1) : '–').padStart(6), share(c.threeBets, c.canThreeBet), share(c.cbets, c.canCbet), share(c.bets, c.acts), (c.bets ? (c.betSize / c.bets).toFixed(2) : '–').padStart(6), share(c.folds, c.faced), share(c.riverCalls, c.riverFaced)].join(''); // prettier-ignore
  console.log(
    `${n} hands, seat 0: ${who} (${((Date.now() - t0) / 1000).toFixed(0)} s). Big blinds per 100 hands.`,
  );
  console.log(
    `${'seat'.padEnd(9)}${against ? ' older bot      change          ' : '    won        '} plays raises limps  open 3-bets c-bets  bets  size folds river calls`,
  );
  all.forEach((o, k) => {
    const c = against && k ? o.counts : o.was;
    console.log(names[k].padEnd(9) + per100(o.sum, o.sq) + (against ? (k ? ' ' + per100(o.more, o.moreSq) : ' '.repeat(15)) : '') + style(c)); // prettier-ignore
  });
  if (against) {
    const more = all.slice(1).reduce((a, o) => a + o.more, 0) / 6 / n;
    console.log(`The six together: ${(100 * more).toFixed(1)} more per 100 hands each`);
  }
}
