// Game constants and where the Verve server is.
import { N_ } from './i18n.js';

// The Verve server (https URL of the Cloudflare Worker): regular tables, friends rooms and the database.
// Pages served by the Worker itself connect to their own address instead (see net.js); this one is for
// copies served elsewhere, like GitHub Pages. Empty: such a copy offers practice only.
export const SERVER_URL = 'https://verve.vpoker.workers.dev';
export const STREET_CN = { flop: N_('翻牌'), turn: N_('转牌'), river: N_('河牌') };
export const BETTING = ['preflop', 'flop', 'turn', 'river'];
// what everyone begins the day with; at a practice table, pretend money
export const START_CASH = 3000;
export let BUY = 200;
export function setBUY(n) {
  BUY = n;
}
export const ACT_MS = 45000,
  NEXT_MS = 8000,
  ONLINE_MIN = 2,
  ONLINE_MAX = 10;
// how long the table animates after dealing hole cards / a flop / a turn or river; bots wait it out
export const FLOP_MS = 1000,
  CARD_MS = 700;
// Dealing: one card every DEAL_STEP ms, round the table twice; each takes DEAL_FLY ms to land. The bots wait
// for the last card (dealTime) before they act, on every table, so the deal is never cut short.
export const DEAL_STEP = 200,
  DEAL_FLY = 400;
export const dealTime = players => Math.max(0, 2 * players - 1) * DEAL_STEP + DEAL_FLY;
// The bots (BOT_PLAYERS below), each after a well-known player. What every one of them knows of the game it learned by
// playing against the others (strategy.js); `n` is its number in that training, `open` and `big` its usual and its large
// first raise in big blinds (big: 0 for one that has a single size), `limps` whether it ever just calls the blind.
// `temper` is how it learned to play after the flop: 1 bets a lot and big, 2 seldom bets, without one it does whatever
// pays. `once`: it never agrees to run an all-in twice. `straddle`: how often it straddles where it may (engine.js); it
// only costs money, so those who count, and the tight ones, never do. Two are tight, one aggressive and one timid; the
// other four are loose, because that is more fun to sit with.
//   Joe, after Tan Xuan: loose and aggressive. Opens four times as big as the others, bets a lot, keeps firing.
//   sc, after Phil Hellmuth: tight and timid. Limps and calls small raises to see the flop, bets just a little with a
//     big hand, raises only the very best and lets go of a big bet.
//   ST, after the high-stakes regular Zuo "ST" Wang: hard to read. Limps some hands and opens others big, traps a
//     strong hand to check-raise it, bets odd sizes and calls big bets light.
//   Turing: nothing on top of what it learned, at the 7-handed tables; heads up at the 单挑 practice table it plays a
//     strategy trained on GPUs for that game alone (turing.js, tools/turing).
//   Kmetsch, after 王烨 Wang Ye: tight and aggressive, few mistakes. Calls a big hand down and check-raises the river;
//     after a few real hands the same line is a bluff, once or twice.
//   dwan, after Tom "durrrr" Dwan: very loose, very aggressive. Floats, barrels, bets more than the pot.
// A bot is known by its fixed player id everywhere: 16 characters, ubot, zeros, then the pinyin of its old table name.
// `name` is what players.name is seeded with; the copy in the database is what gets shown (BOT_NAMES).
// `table` is the old seat name, only used to read tables saved before bots had ids.
// blurb is shown on a bot's profile card (tap the seat): a few words only, so a player learns a bot's game by playing it.
export const BOT_PLAYERS = [
  {
    id: 'ubot000000000joe',
    name: '🤖 Joe',
    table: 'Joe',
    style: { type: 'xuan', n: 1, open: 12.5, big: 25, temper: 1, once: true, straddle: 0.7 },
    blurb: N_('松凶，下注偏大'),
  },
  {
    id: 'ubot0000000000sc',
    name: '🤖 sc',
    table: 'sc',
    style: { type: 'hellmuth', n: 2, open: 2.5, big: 0, limps: true, temper: 2 },
    blurb: N_('偏紧，求稳'),
  },
  {
    id: 'ubot00000laozhou',
    name: '🤖 ST',
    table: '老周',
    style: { type: 'st', n: 3, open: 3.5, big: 6, limps: true, once: true, straddle: 0.5 },
    blurb: N_('激进，难以捉摸'),
  },
  {
    id: 'ubot00000nailong',
    name: '🤖 Turing',
    table: '奶龙',
    style: { type: 'turing', n: 4, open: 2.5, big: 5 },
    blurb: N_('专为单挑训练'),
  },
  {
    id: 'ubot00000kmetsch',
    name: '🤖 Kmetsch',
    table: 'Kmetsch',
    style: { type: 'wangye', n: 5, open: 3, big: 0 },
    blurb: N_('稳健，很少犯错'),
  },
  {
    id: 'ubot0000000afang',
    name: '🤖 dwan',
    table: '阿芳',
    style: { type: 'dwan', n: 6, open: 3, big: 6, temper: 1, once: true, straddle: 0.9 },
    blurb: N_('非常松，非常凶'),
  },
];
// ST, dwan and Turing were 老周, 阿芳 and 奶龙: a bot keeps its id (and so its history) when it is renamed
export const BOT = {
  JOE: 'ubot000000000joe',
  SC: 'ubot0000000000sc',
  ST: 'ubot00000laozhou',
  TURING: 'ubot00000nailong',
  KMETSCH: 'ubot00000kmetsch',
  DWAN: 'ubot0000000afang',
};
export const BOT_STYLE = Object.fromEntries(BOT_PLAYERS.map(b => [b.id, b.style]));
export const BOT_BLURB = Object.fromEntries(BOT_PLAYERS.map(b => [b.id, b.blurb]));
export const BOT_NAMES = Object.fromEntries(BOT_PLAYERS.map(b => [b.id, b.name]));
export const isBotId = k => typeof k === 'string' && Object.prototype.hasOwnProperty.call(BOT_NAMES, k);
export function setBotNames(rows) {
  for (const r of rows || [])
    if (r && isBotId(r.id) && typeof r.name === 'string' && r.name.trim()) BOT_NAMES[r.id] = r.name.trim();
}
export const botIdOfTable = name => (BOT_PLAYERS.find(b => b.table === name) || {}).id || null;
