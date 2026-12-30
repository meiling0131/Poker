// What the page asks for a seat (js/ui): three times the usual at the squid game, in the lobby and for a room of your own,
// and between two rounds of it a button that makes your stack up again. There is no screen here: a part of the page is
// the text last drawn there.
import './clock.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sockets } from './fake-line.js';
import '../tools/headless.js';

const parts = {};
const nothing = () => {};
document.createElement = () => ({ content: {} });
document.getElementById = id =>
  (parts[id] ||= {
    classList: { add: nothing, remove: nothing, toggle: nothing },
    replaceChildren: nothing,
    querySelectorAll: () => [],
    querySelector: q => (q === '.sheet-card' ? { querySelector: () => null, focus: nothing } : null),
  });
globalThis.matchMedia = () => ({ matches: false });
const said = id => (parts[id]?._key || '').replace(/\s+/g, ' ');
// the buttons of a part of the page: what they do, and what they say
const buttons = id =>
  [...said(id).matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attrs, text]) => ({
    does: (attrs.match(/data-([a-z-]+="[^"]*")/) || [])[1]?.replaceAll('"', ''),
    text: text.replace(/<kbd.*?<\/kbd>/g, '').replace(/<[^>]*>/g, ''),
    off: / disabled/.test(attrs),
  }));

const live = await import('../js/state.js');
const { M, setFLASH, view } = live;
const { RULES, adoptStake, applyPreset, switchRule } = await import('../js/settings.js');
const { newBotsTable, newOnlineTable } = await import('../js/engine.js');
const { freshHuman, handFields } = await import('../js/table.js');
const { tidyTarget } = await import('../js/chips.js');
const { renderLobby } = await import('../js/ui/lobby-view.js');
const { renderHero } = await import('../js/ui/hero-view.js');
const { createRoom, newRoom } = await import('../js/ui/friends-view.js');
await import('../js/ui/bank-view.js');
const { adjustMoney } = await import('../js/actions.js');
const { closeSheets, openSheet, renderSheet, sheetNow } = await import('../js/ui/sheet.js');
view.render = () => (M.mode ? renderHero() : renderLobby());
const play = o => {
  for (const k in o) if (RULES[k] !== o[k]) switchRule(k);
};
const have = balance => Object.assign(M, { booted: true, server: true, player: { name: 'Lin', balance } });

test('the lobby: what a seat costs follows the squid game', () => {
  have(3000);
  for (const [squid, buys] of [
    [false, ['200', '500', '1,000']],
    [true, ['600', '1,500', '3,000']],
  ]) {
    play({ squid });
    renderLobby();
    const stakes = buttons('menu').filter(b => b.does?.startsWith('stake='));
    assert.deepEqual(
      stakes.map(b => b.text),
      ['1/2', '2/5', '5/10'].map((blinds, i) => `${blinds}带入 ${buys[i]}`),
    );
    assert.match(said('menu'), new RegExp(`盲注 5/10，带入 ${buys[2]}`));
  }
});

test('the lobby: too little for a seat, and what would help', () => {
  for (const [balance, squid, blinds, note] of [
    [3000, true, 2, ''],
    [2999, true, 2, '余额不足 3,000，可以关掉鱿鱼游戏'],
    [500, true, 0, '余额不足 600，可以关掉鱿鱼游戏'],
    [500, true, 2, '余额不足 3,000，请选更低的盲注'],
    [500, false, 2, '余额不足 1,000，请选更低的盲注'],
    [199, false, 0, '余额不足 200'],
  ]) {
    have(balance);
    play({ squid });
    applyPreset(blinds);
    renderLobby();
    // the button itself says it: a line of its own would push the page about whenever the blinds are changed
    const sit = buttons('menu').find(b => b.does === 'sit=1');
    assert.equal(sit.text, note || '入座');
    assert.equal(sit.off, !!note);
    assert.doesNotMatch(said('menu'), /class="hint"/);
  }
});

test('a room of your own: its buy-in follows the squid game too, and one you cannot pay for is not opened', () => {
  const open = () => buttons('sheets').find(b => b.does === 'create-room=1');
  applyPreset(0);
  play({ squid: true });
  have(500);
  newRoom();
  assert.equal(sheetNow(), 'room', 'enough for a room without it');
  assert.match(said('sheets'), /盲注 1\/2，带入 600。/);
  assert.deepEqual([open().text, open().off], ['余额不足 600，可以关掉鱿鱼游戏', true]);
  sockets.length = 0;
  createRoom(); // the Enter key in its form
  assert.equal(sockets.length, 0);
  play({ squid: false });
  renderSheet();
  assert.match(said('sheets'), /盲注 1\/2，带入 200。/);
  assert.deepEqual([open().text, open().off], ['创建', false]);
  closeSheets();
  // not enough for that either: 好友 says so, and the lobby behind it nothing but what its button says already
  have(199);
  openSheet('friends');
  newRoom();
  assert.equal(sheetNow(), 'friends');
  assert.match(said('sheets'), /余额不足 200/);
  for (const shut of [nothing, closeSheets]) {
    shut();
    renderLobby();
    assert.equal(said('menu').match(/余额不足 200/g).length, 1);
  }
});

// ---- at the table ----
// your row when a hand has just ended: at a table of bots, or in a room of three
function row(mode, stack, { over = true, ...more } = {}) {
  Object.assign(M, { mode, ready: true, me: 'local', uid: 'local' });
  if (mode === 'bots') newBotsTable();
  else {
    newOnlineTable();
    for (const uid of ['local', 'b', 'c']) live.S.seats.push(freshHuman(uid));
  }
  Object.assign(live.S, {
    street: 'done',
    rules: { squid: true },
    squid: { round: 1, total: 11, left: 0, more: 0, got: {}, last: null, over, msg: [], due: {} },
    realMoney: mode === 'online',
    nextAt: Date.now() + 8000,
    ...more,
  });
  adoptStake();
  live.S.seats.forEach((p, i) => {
    const n = i ? 600 : stack;
    Object.assign(p, handFields(), { stack: n, chips: tidyTarget(n) });
  });
  renderHero();
  return buttons('hero').map(b => [b.does, b.text]);
}
const FILL = ['buy=240', '补满240'],
  NEXT = ['a=next', '下一手'];

test('between two rounds, with less than a buy-in: 补满, beside the next hand', () => {
  M.host = true;
  assert.deepEqual(row('bots', 360), [FILL, NEXT]);
  assert.deepEqual(row('bots', 600), [NEXT]);
  assert.deepEqual(row('bots', 360, { over: false }), [NEXT], 'not during one');
  assert.deepEqual(row('bots', 360, { rules: {}, squid: null }), [NEXT], 'no squid game, no rounds');
  assert.deepEqual(row('bots', 0)[0], ['buy=600', '买入600']);
});

test('the table says what you did in the words of the button', () => {
  M.host = true;
  for (const [stack, n, line] of [
    [360, 240, '已补满'],
    [0, 600, '已买入 600'],
  ]) {
    row('bots', stack);
    adjustMoney(n);
    assert.equal(live.S.seats[0].stack, 600);
    assert.equal(live.FLASH, line);
  }
  setFLASH('');
});

test('the same beside the question whether you straddle, and in a room, where the next hand comes by itself', () => {
  M.host = true;
  const ask = { key: 'local', turn: 7 };
  assert.deepEqual(row('bots', 360, { ask }), [FILL, ['a=straddle', '抓位4'], ['a=next', '不抓']]);
  M.host = false;
  have(3000);
  assert.deepEqual(row('online', 360), [FILL]);
  assert.match(said('hero'), /秒后发牌/);
  assert.deepEqual(row('online', 600), []);
  assert.deepEqual(
    row('online', 360, { ask }).map(b => b[0]),
    ['buy=240', 'a=straddle', 'a=next'],
  );
  have(239);
  assert.deepEqual(row('online', 360), [], 'what it takes is not there');
  M.mode = null;
});
