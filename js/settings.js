// Player settings: the blinds and what else is played, regular or practice, day or night.
import { useChips } from './chips.js';
import { setBUY } from './config.js';
import { S } from './state.js';
import { store } from './util.js';
import { N_ } from './i18n.js';

// chips: what a buy-in is made of, and so which four kinds of chips the table has (chips.js)
export const PRESETS = [
  { sb: 1, bb: 2, buy: 200, chips: { 1: 10, 5: 6, 10: 6, 25: 4 } },
  { sb: 2, bb: 5, buy: 500, chips: { 2: 10, 5: 11, 25: 5, 50: 6 } },
  { sb: 5, bb: 10, buy: 1000, chips: { 5: 10, 10: 10, 50: 5, 100: 6 } },
];
export let PRESET = 0;
export let SB = 1,
  BB = 2;
export let PLAY_MODE = store.get('poker.playMode') === 'practice' ? 'practice' : 'normal';
export function applyPreset(i) {
  const p = PRESETS[i];
  if (!p) return;
  PRESET = i;
  useStake(p);
  store.set('poker.stake', JSON.stringify({ sb: p.sb, bb: p.bb, buy: p.buy }));
}
export function useStake(p) {
  SB = p.sb;
  BB = p.bb;
  setBUY(p.buy);
  useChips(p.chips || PRESETS[0].chips);
}
export function loadStake() {
  let i = 0;
  try {
    const v = JSON.parse(store.get('poker.stake') || 'null');
    const f =
      v && PRESETS.findIndex(p => p.sb === v.sb && p.bb === v.bb && (v.buy == null || p.buy === v.buy));
    if (f >= 0) i = f;
  } catch (e) {}
  applyPreset(i);
}
export function validStake(sb, bb) {
  return Number.isSafeInteger(sb) && Number.isSafeInteger(bb) && sb >= 1 && bb > sb && bb <= 100;
}
export const stakeOf = (sb, bb) => PRESETS.find(p => p.sb === sb && p.bb === bb) || null;
// The minimum buy-in at these stakes: the preset's, else 100 big blinds (every preset is 100 BB too). In the squid game a
// pot is worth a lot more than the chips in it. With 100 big blinds everyone goes all in for it, one hand in five; so it
// is played this many times as deep, where that is as rare as at any other table (tools/bench/squid.js).
const DEEP = 3;
export function buyOf(t, rules) {
  const p = t && validStake(t.sb, t.bb) ? stakeOf(t.sb, t.bb) || { buy: t.bb * 100 } : PRESETS[0];
  return p.buy * (rules?.squid ? DEEP : 1);
}
// this table's blinds, buy-in and chips
export function adoptStake() {
  const t = S && S.stakes;
  if (t && validStake(t.sb, t.bb)) useStake({ ...t, ...stakeOf(t.sb, t.bb), buy: buyOf(t, S.rules) });
  else if (S && S.mode === 'online') useStake(PRESETS[0]);
}
export function setPLAY_MODE(v) {
  PLAY_MODE = v;
}
// What is played at a table besides the blinds: the squid game (squid.js), and whether one may straddle (engine.js).
// A table keeps its own in S.rules; these are what the lobby has chosen for the next one.
export const RULES = { squid: false, straddle: false };
try {
  const v = JSON.parse(store.get('poker.rules')) || {};
  for (const k in RULES) RULES[k] = v[k] === true;
} catch (e) {}
export function switchRule(k) {
  if (!(k in RULES)) return;
  RULES[k] = !RULES[k];
  store.set('poker.rules', JSON.stringify(RULES));
}

// 设置 → 外观: by day and at night, and the colour of the felt then (css/tokens.css). Both pages also look for the night on
// their own, before any file is there (index.html, landing.html).
// The strips behind an iPhone's status bar and behind Safari's lower bar are filled by the phone, with the colour of what is
// fixed along that edge of the page. It looks when something fixed comes or goes, but where that is as large as the screen,
// as our page is, it keeps the colour it found first. So whenever the colours are set, something small lies along both edges
// for one frame (.edge in css/base.css): the phone takes its colour, and keeps it once it has gone.
export const SKINS = [
  ['f1', N_('日间'), '#20694b'],
  ['f2', N_('夜间'), '#575d62'],
];
const validSkin = v => SKINS.some(([k]) => k === v);
export let SKIN = validSkin(store.get('poker.skin')) ? store.get('poker.skin') : 'f1';
export function applySkin() {
  document.documentElement.dataset.skin = SKIN;
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.content = SKINS.find(([k]) => k === SKIN)[2];
  const edges = ['top', 'low'].map(at =>
    Object.assign(document.createElement('div'), { className: 'edge ' + at }),
  );
  document.body.append(...edges);
  requestAnimationFrame(() => requestAnimationFrame(() => edges.forEach(el => el.remove())));
}
export function setSkin(v) {
  SKIN = validSkin(v) ? v : 'f1';
  store.set('poker.skin', SKIN);
  applySkin();
}
