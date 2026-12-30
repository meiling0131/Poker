// How the bots do in the squid game (js/squid.js), over whole rounds:
//   node tools/bench/squid.js <folder> [tables] [--straddle] [--no-squid]
// Seven bots at a table (in your seat a second Turing) play two rounds, each from the buy-in of the squid game, 300 big
// blinds. Three or four of them are today's, the others the older ones of the folder (freeze.js); then the same table is
// played once more the other way round. Without squids it is ten hands, always from 100. Every number is given with its
// 95% range.
import { availableParallelism } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2),
  flag = k => args.includes(k) && !!args.splice(args.indexOf(k), 1),
  part = args.includes('--part') && args.splice(args.indexOf('--part'), 2)[1],
  rules = { straddle: flag('--straddle'), squid: !flag('--no-squid') },
  [folder, tables = '2000'] = args;
if (!folder) throw new Error('node tools/bench/squid.js <folder> [tables] [--straddle] [--no-squid]');

// what is added up over the tables: how much better today's do; and by bot, for today's and the older ones
const none = () => ({ n: 0, sum: 0, sq: 0 }),
  add = (a, b) => {
    for (const k in b) typeof b[k] === 'object' ? add((a[k] ||= {}), b[k]) : (a[k] = (a[k] || 0) + b[k]);
    return a;
  };

if (part) {
  const { BB, CARDS, DECIDE, brain, state, table } = await import('./world.js'),
    { runNextTimer } = await import('../headless.js'),
    { castStraddle, castVote, doAction, proceed, setBrain, startHand } = await import('../../js/engine.js'),
    { enterBots } = await import('../../js/modes.js'),
    { adoptStake } = await import('../../js/settings.js'),
    { tidyTarget } = await import('../../js/chips.js'),
    config = await import('../../js/config.js'),
    fresh = await brain('now'),
    older = await brain(folder),
    { bookKey } = table,
    out = { more: none(), hands: 0, rounds: 0, pots: 0, allIn: 0, bots: {} };
  // one table; mine: the keys of today's bots → what everyone made, by key
  async function play(session, mine) {
    globalThis.localStorage.removeItem('poker.stats.bots');
    state.setSPEED(0);
    DECIDE.seed(session, 1);
    CARDS.seed(session, 2);
    enterBots('practice');
    const S = state.S,
      made = {},
      turn = {};
    let hand = 0;
    S.rules = rules;
    adoptStake();
    const decide = (p, i) => {
      const k = bookKey(p);
      DECIDE.seed(session, hand, Object.keys(S.book).indexOf(k), (turn[k] = (turn[k] || 0) + 1));
      return (mine.has(k) ? fresh : older)(p, i);
    };
    setBrain(decide);
    const has = p => p.stack - (S.book[bookKey(p)]?.in || 0);
    for (let rounds = 0; rounds < 2 && hand < (rules.squid ? 200 : 10);) {
      hand++;
      if (!S.squid || S.squid.over)
        for (const p of S.seats)
          Object.assign(p, { stack: config.BUY, chips: tidyTarget(config.BUY), qBuy: 0, qCash: 0 });
      const you = S.seats.find(p => p.kind === 'human');
      if (!you.stack) you.qBuy = 1;
      const before = new Map(S.seats.map(p => [p, has(p)]));
      CARDS.seed(session, hand, 4);
      DECIDE.seed(session, hand, 5);
      const last = S.hand;
      await startHand();
      while (S.hand === last) {
        // new seats were drawn, and the hand follows; it waits for you to say whether you straddle
        if (S.ask) castStraddle(S.seats.indexOf(you), false);
        else runNextTimer();
        await null;
      }
      while (S.street !== 'done') {
        const i = S.seats.indexOf(you);
        if (S.runout?.stage === 'vote' && S.runout.voters.includes(i) && !S.runout.votes[i]) castVote(i, 1);
        else if (table.myTurn()) {
          const d = decide(you, i);
          doAction(you, d.type, d.to);
          proceed();
        } else if (!runNextTimer()) throw new Error('nobody to act');
      }
      out.hands++;
      out.pots += S.seats.reduce((sum, p) => sum + p.total, 0) / BB;
      if (S.seats.some(p => p.allIn)) out.allIn++;
      for (const p of S.seats) {
        const k = bookKey(p);
        made[k] = (made[k] || 0) + (has(p) - before.get(p)) / BB;
        add((out.bots[k] ||= {}), { [mine.has(k) ? 'now' : 'was']: { hands: 1, plays: +!!p.vp, raises: +!!p.pr } }); // prettier-ignore
      }
      if (S.squid?.over) {
        rounds++;
        out.rounds++;
      }
    }
    return made;
  }
  const [from, to] = part.split('-').map(Number);
  for (let s = from; s < to; s++) {
    DECIDE.seed(s, 99);
    enterBots('practice');
    const keys = state.S.seats.map(bookKey).map(k => [Math.random(), k]).sort((a, b) => a[0] - b[0]).map(x => x[1]), // prettier-ignore
      half = keys.splice(0, s % 2 ? 3 : 4),
      [a, b] = [await play(s, new Set(half)), await play(s, new Set(keys))];
    let all = 0;
    for (const k in a) {
      const x = half.includes(k) ? a[k] - b[k] : b[k] - a[k];
      add((out.bots[k].more ||= none()), { n: 1, sum: x, sq: x * x });
      all += x / 7;
    }
    add(out.more, { n: 1, sum: all, sq: all * all });
  }
  console.log(JSON.stringify(out));
} else {
  const cores = availableParallelism(),
    each = Math.ceil(Number(tables) / cores),
    t0 = Date.now();
  const parts = await Promise.all(
    Array.from({ length: cores }, (_, k) => {
      const a = [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--part', `${1 + k * each}-${1 + (k + 1) * each}`]; // prettier-ignore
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
  const { more, hands, rounds, pots, allIn, bots } = parts.reduce(add, {}),
    { BOT_NAMES } = await import('../../js/config.js');
  const mean = ({ n, sum, sq }) => {
    const m = sum / n;
    return `${(m >= 0 ? '+' : '') + m.toFixed(1)}`.padStart(7) + ` ±${((1.96 * Math.sqrt(Math.max(0, sq / n - m * m))) / Math.sqrt(n)).toFixed(1)}`.padEnd(7); // prettier-ignore
  };
  const share = (a, b) => (Math.round((100 * a) / b) + '%').padStart(6),
    style = c => share(c.plays, c.hands) + share(c.raises, c.hands);
  console.log(`${hands} hands${rounds ? `, ${(hands / rounds).toFixed(1)} a round` : ''} (${((Date.now() - t0) / 1000).toFixed(0)} s). A pot is ${(pots / hands).toFixed(0)} big blinds, someone is all in in ${Math.round((100 * allIn) / hands)}%.`); // prettier-ignore
  console.log(`Big blinds more than the older bot at the same table, ${rounds ? 'over two rounds' : 'in ten hands'}; and the hands played and raised, then and now`); // prettier-ignore
  for (const [k, b] of Object.entries(bots))
    console.log(
      (BOT_NAMES[k] || 'your seat').padEnd(12) + mean(b.more) + style(b.was) + '  →' + style(b.now),
    );
  console.log('all'.padEnd(12) + mean(more));
}
