// Opening the page and getting up from a table (js/start.js, js/modes.js): it always opens in the lobby, a table left
// open is offered there, and a server that can't be reached is not taken for a player without a name.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { advance } from '../tools/headless.js';
import { sockets } from './fake-line.js';

const page = { search: '', address: null, asked: 0, reloads: 0 };
globalThis.location = {
  hostname: 'example.test',
  origin: 'https://example.test',
  pathname: '/game',
  get search() {
    return page.search;
  },
  reload() {
    page.reloads++;
  },
};
globalThis.history = {
  replaceState: (_, __, url) => {
    page.address = url;
  },
};
const ME = 'u' + 'a'.repeat(15);
let row, down;
globalThis.fetch = async url => {
  if (down) return { ok: false, status: 503, json: async () => ({ ok: false, error: 'database' }) };
  const body = String(url).endsWith('/player/get')
    ? { ok: true, player: row && { ...row }, closing: false }
    : { ok: true };
  return { ok: true, status: 200, json: async () => body };
};
const { boot } = await import('../js/start.js');
const {
  backToTable,
  enterBots,
  enterOnline,
  exitTable,
  loadBots,
  refreshBalance,
  tableLeft,
  takeBack,
  toMenu,
} = await import('../js/modes.js');
const { joinTable } = await import('../js/online.js');
const { setBrain } = await import('../js/engine.js');
const { M, view } = await import('../js/state.js');
const { adoptStake, applyPreset, switchRule } = await import('../js/settings.js');
const { adjustMoney, runBuyIn, topUp } = await import('../js/actions.js');
const { freshHuman } = await import('../js/table.js');
view.askName = () => {
  page.asked++;
};
const settle = async () => {
  for (let i = 0; i < 200; i++) await null;
};
const keep = o => {
  for (const [k, v] of Object.entries(o)) localStorage.setItem('poker.' + k, v);
};
async function open(search = '') {
  page.search = search;
  page.address = null;
  page.asked = page.reloads = 0;
  boot(); // not awaited: going into a room waits for its server
  await settle();
}

beforeEach(async () => {
  if (M.mode) toMenu();
  await settle();
  sockets.length = 0;
  down = false;
  row = { name: 'Lin', balance: 500, table: 0 };
  M.player = null;
  M.lost = false;
  keep({ uid: ME, token: 'b'.repeat(32), mode: '', room: '', table: '', playMode: 'normal' });
  applyPreset(0);
});

test('a page closed at a regular table opens in the lobby and offers the way back', async () => {
  row.table = 312;
  keep({ mode: 'bots', table: '1' });
  await open();
  assert.equal(M.mode, null, 'the lobby');
  assert.equal(sockets.length, 0, 'nothing was joined');
  assert.deepEqual(tableLeft(), { chips: 312, sb: 2, bb: 5 });
  backToTable();
  await settle();
  assert.equal(M.solo, true);
  assert.match(sockets[0].url, /\/solo\?.*sb=2&bb=5/, 'back at the same blinds');
});

test('a page closed in a friends room does the same; a practice table is simply gone', async () => {
  keep({ mode: 'online', room: 'ABCDE' });
  await open();
  assert.equal(M.mode, null);
  assert.deepEqual(tableLeft(), { chips: 0, room: 'ABCDE' });

  keep({ mode: 'bots', table: '0', playMode: 'practice' });
  await enterBots('practice');
  assert.equal(M.mode, 'bots');
  toMenu();
  await open();
  assert.equal(M.mode, null);
  assert.equal(tableLeft(), null);
});

test('a seat kept at a regular table is still offered after a practice table, or a room that turned us away', async () => {
  row.table = 312;
  keep({ mode: 'bots', table: '1' });
  await open();
  const seat = { chips: 312, sb: 2, bb: 5 };
  await enterBots('practice');
  toMenu();
  await settle();
  assert.deepEqual(tableLeft(), seat, 'after practice');

  await open('?room=nosuch');
  assert.equal(M.mode, 'online');
  sockets.at(-1).hear({ t: 'error', code: 'noroom' });
  await settle();
  assert.equal(M.mode, null, 'turned away');
  assert.deepEqual(tableLeft(), seat);
  assert.equal(sockets.filter(s => /solo/.test(s.url)).length, 0, 'nobody stood up from it');
});

test('where the chips are is for the server to say, whatever this browser remembers', async () => {
  Object.assign(row, { table: 198, at: '2/5' });
  keep({ mode: 'online', room: 'ABCDE', table: '0' }); // lost everything in the room, where the seat is still ours
  await open();
  assert.deepEqual(tableLeft(), { chips: 198, sb: 2, bb: 5 });
  backToTable();
  await settle();
  assert.match(sockets.at(-1).url, /\/solo\?.*sb=2&bb=5/);
  toMenu(false);

  Object.assign(row, { table: 640, at: 'FGHIJ' });
  keep({ mode: 'bots', room: '', table: '1' });
  await open();
  assert.deepEqual(tableLeft(), { chips: 640, room: 'FGHIJ' });
  sockets.length = 0;
  backToTable();
  await settle();
  sockets[0].up({ join: true });
  await settle();
  assert.equal(sockets.length, 1, 'back in it, and nobody stands up from it');
});

test('a seat in a room is still ours after trying to open another under the same code', async () => {
  row.table = 312;
  keep({ mode: 'online', room: 'ABCDE' });
  await open();
  enterOnline('ABCDE', true);
  await settle();
  sockets.at(-1).hear({ t: 'error', code: 'taken' });
  await settle();
  assert.equal(M.mode, null);
  assert.deepEqual(tableLeft(), { chips: 312, room: 'ABCDE' });
});

test('one table at a time: a room that lets us in brings the chips home from the regular table', async () => {
  row.table = 312;
  keep({ mode: 'bots', table: '1' });
  await open('?room=abcde');
  assert.equal(sockets.length, 1, 'not before we are in');
  sockets[0].up();
  await settle();
  assert.match(sockets[1].url, /\/solo\?.*sb=2&bb=5/);
  assert.doesNotMatch(sockets[1].url, /create|pw=/, 'only to leave: no table is opened for it');
  sockets[1].up();
  assert.deepEqual(sockets[1].sent, [{ t: 'leave' }]);
  // a page closed before the answer still knows where they are
  toMenu(false);
  await settle();
  assert.deepEqual(tableLeft(), { chips: 312, sb: 2, bb: 5 });
  sockets.length = 0;
  await open('?room=abcde');
  sockets[0].up();
  await settle();
  sockets[1].up();
  const bought = () => sockets[0].sent.filter(m => m.t === 'money');
  joinTable();
  await settle();
  assert.deepEqual(bought(), [], 'the first buy-in here waits: the chips count for it');
  row = { ...row, balance: 812, table: 0 };
  sockets[1].hear({ t: 'money', ok: true, left: true, balance: 812 });
  await settle();
  assert.deepEqual(bought(), [{ t: 'money', delta: 200 }]);
  assert.equal(M.player.balance, 812);
  assert.equal(M.mode, 'online', 'still in the room');
  // the page is closed in the room: now that is the table to come back to
  row.table = 200;
  toMenu(false);
  await settle();
  assert.deepEqual(tableLeft(), { chips: 200, room: 'ABCDE' });
  sockets.length = 0;
  backToTable();
  await settle();
  sockets[0].up({ join: true });
  await settle();
  assert.equal(sockets.length, 1, 'back in it: nothing to bring home');
});

test('chips left in a room come home before sitting down at a regular table, even if the room is gone', async () => {
  for (const answer of [
    { t: 'money', ok: true, left: true, balance: 700 },
    { t: 'error', code: 'noroom' },
  ]) {
    row = { ...row, balance: 500, table: 200 };
    keep({ mode: 'online', room: 'ABCDE' });
    await open();
    sockets.length = 0;
    applyPreset(0);
    enterBots('normal');
    assert.match(sockets[0].url, /\/room\/ABCDE\?/);
    sockets[0].up();
    row = { ...row, balance: 700, table: 0 };
    sockets[0].hear(answer);
    await settle();
    await settle();
    assert.match(sockets[1].url, /\/solo\?.*sb=1&bb=2/, 'then the table');
    toMenu();
    await settle();
  }
  // no answer: stay in the lobby, and nothing is forgotten
  row = { ...row, table: 200 };
  keep({ mode: 'online', room: 'ABCDE' });
  await open();
  sockets.length = 0;
  enterBots('normal');
  advance(6100);
  await settle();
  assert.equal(M.mode, null);
  assert.deepEqual(tableLeft(), { chips: 200, room: 'ABCDE' });
});

test('a browser that last played an older version finds its regular table at the blinds it had chosen', async () => {
  row.table = 640;
  localStorage.removeItem('poker.table');
  keep({ mode: 'bots' });
  applyPreset(1);
  await open();
  applyPreset(0); // looking at other blinds does not move the table
  assert.deepEqual(tableLeft(), { chips: 640, sb: 2, bb: 5 });
});

test('the last thing chosen counts, not one whose files are still coming', async () => {
  await open();
  await loadBots();
  const brain = (await import('../js/bots.js')).botDecide;
  setBrain(null); // as if it had not come yet
  let going = enterBots('practice');
  assert.equal(M.loading, 'practice', 'the lobby can say so');
  toMenu();
  await going;
  assert.equal(M.mode, null, 'still in the lobby');
  assert.equal(M.loading, '');

  going = enterBots('practice');
  enterBots('normal');
  await going;
  assert.equal(M.solo, true, 'the regular table, chosen last');
  setBrain(brain);
});

test('an invite link goes into its room once: the address no longer names it', async () => {
  await open('?room=abcde');
  assert.equal(M.mode, 'online');
  assert.equal(M.room, 'ABCDE');
  assert.equal(page.address, '/game', 'opening the page again finds the lobby');
});

test('an invite opened before leaving a name asks for the name, and remembers the room', async () => {
  row = null;
  await open('?room=abcde');
  assert.equal(M.mode, null);
  assert.equal(page.asked, 1);
  assert.equal(M.prefill, 'ABCDE');
});

test('a server that is down is not a player without a name', async () => {
  down = true;
  await open('?room=abcde');
  assert.equal(M.lost, true);
  assert.equal(page.asked, 0, 'the lobby does not ask for a name');
  down = false;
  await refreshBalance();
  assert.equal(M.lost, false);
  assert.equal(M.player.name, 'Lin');
  down = true;
  await refreshBalance();
  assert.equal(M.lost, false, 'a later failure keeps what is known');
  assert.equal(M.player.name, 'Lin');
});

test('the day changes while you play: the hand goes on, and the page starts afresh once you are back in the lobby', async () => {
  await open();
  await enterBots('practice');
  row.old = true; // midnight: the row is yesterday's
  await refreshBalance();
  assert.equal(M.mode, 'bots', 'still at the table');
  assert.equal(page.reloads, 0);
  assert.equal(localStorage.getItem('poker.uid'), ME);
  toMenu();
  await settle();
  assert.equal(page.reloads, 1);
  assert.equal(localStorage.getItem('poker.uid'), null, "yesterday's id is forgotten");
});

test('back in a friends room over a slow line: the page does not take itself for a newcomer', async () => {
  await open('?room=abcde');
  advance(6500); // longer than the page waits to hear about its seat
  await settle();
  sockets.at(-1).up({ name: 'Lin', join: true, buyN: 1 });
  await settle();
  const sent = sockets.at(-1).sent.filter(m => m.t === 'seat');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].op, 'update');
  assert.ok(!('join' in sent[0].data), 'the seat stays theirs');
});

test("a page that slept through the night: yesterday's player is gone, so it starts afresh", async () => {
  await open();
  assert.equal(M.player.name, 'Lin');
  row = null;
  await refreshBalance();
  assert.equal(page.reloads, 1);
  assert.equal(localStorage.getItem('poker.uid'), null);
});

test('the squid game: a seat costs three times as much, and between two rounds 补满 asks for what the stack lacks', async () => {
  row.balance = 3000;
  switchRule('squid');
  await open();
  enterBots('normal');
  await settle();
  const bought = () => sockets[0].sent.filter(m => m.t === 'money').map(m => m.delta),
    me = freshHuman(ME),
    table = {
      v: 6,
      mode: 'bots',
      realMoney: true,
      rules: { squid: true },
      stakes: { sb: 1, bb: 2 },
      kicked: {},
    };
  assert.match(sockets[0].url, /squid=1/);
  // every drawing of the table does this (js/ui/render.js)
  const hear = async (rev, S) => {
    sockets[0].hear({ t: 'table', rev, S });
    await settle();
    adoptStake();
    runBuyIn();
    advance(0);
  };
  sockets[0].up({ join: true });
  await settle();
  await hear(2, { ...table, street: 'idle', seats: [me] });
  assert.deepEqual(bought(), [600]);
  const round = { round: 1, total: 11, left: 0, more: 0, got: {}, last: null, over: true, msg: [], due: {} },
    after = { ...table, hand: 9, street: 'done', squid: round, seats: [{ ...me, stack: 360 }] };
  await hear(3, after);
  for (const n of [239, 241, topUp()]) adjustMoney(n);
  assert.deepEqual(bought(), [600, 240], 'that much and nothing else');
  await hear(4, { ...after, squid: { ...round, over: false } });
  adjustMoney(240);
  assert.deepEqual(bought(), [600, 240], 'not during a round');
  switchRule('squid');
});
test('getting up waits for the chips, and its time limit never closes the next table', async () => {
  await open();
  enterBots('normal');
  await settle();
  sockets[0].up({ join: true });
  await settle();
  exitTable();
  assert.equal(M.leaving, true, 'the page can say so');
  assert.equal(M.mode, 'bots', 'still at the table');
  assert.equal(sockets[0].sent.filter(m => m.t === 'leave').length, 1);
  exitTable();
  assert.equal(sockets[0].sent.filter(m => m.t === 'leave').length, 1, 'a second tap sends nothing');
  sockets[0].hear({ t: 'money', ok: true, left: true, balance: 700 });
  assert.equal(M.mode, null);
  await settle();
  assert.equal(tableLeft(), null, 'nothing left behind');
  enterBots('normal');
  await settle();
  sockets.at(-1).up({ join: true });
  advance(6000);
  assert.equal(M.mode, 'bots', 'the new table stays');
});

test('getting up without an answer still leaves, and the lobby offers the way back', async () => {
  await open();
  row.table = 200;
  enterBots('normal');
  await settle();
  sockets[0].up({ join: true });
  await settle();
  exitTable();
  advance(4100);
  await settle();
  assert.equal(M.mode, null);
  assert.deepEqual(tableLeft(), { chips: 200, sb: 1, bb: 2 });
});

test('getting up with no network: the lobby knows the stack from the table', async () => {
  row.at = '5/10'; // the table before this one
  await open();
  enterBots('normal');
  await settle();
  sockets[0].up({ join: true }, { v: 6, mode: 'bots', seats: [{ uid: ME, kind: 'human', stack: 187 }] });
  await settle();
  down = true;
  M.offline = true;
  exitTable();
  await settle();
  assert.equal(M.mode, null);
  assert.deepEqual(tableLeft(), { chips: 187, sb: 1, bb: 2 });
});

test('chips on a table left open come home from the lobby, and before sitting down at other blinds', async () => {
  row.table = 312;
  keep({ mode: 'bots', table: '1' });
  await open();
  const back = takeBack();
  assert.match(sockets[0].url, /sb=2&bb=5/);
  sockets[0].up();
  assert.deepEqual(sockets[0].sent, [{ t: 'leave' }]);
  row = { ...row, balance: 812, table: 0 };
  sockets[0].hear({ t: 'money', ok: true, left: true, balance: 812 });
  assert.equal(await back, true);
  assert.equal(M.player.balance, 812);
  assert.equal(tableLeft(), null);

  row = { ...row, balance: 500, table: 312 };
  keep({ mode: 'bots', table: '1' });
  await open();
  sockets.length = 0;
  applyPreset(0);
  enterBots('normal');
  assert.match(sockets[0].url, /sb=2&bb=5/, 'the old table first');
  sockets[0].up();
  row = { ...row, balance: 812, table: 0 };
  sockets[0].hear({ t: 'money', ok: true, left: true, balance: 812 });
  await settle();
  await settle();
  assert.match(sockets[1].url, /sb=1&bb=2/, 'then the new one');
});
