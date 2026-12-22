// Player settings: the blinds and what else is played, regular or practice, day or night.
import { setBUY } from './config.js';
import { S } from './state.js';
import { store } from './util.js';
import { N_ } from './i18n.js';

export const PRESETS = [
  { sb: 1, bb: 2, buy: 200 },
  { sb: 2, bb: 5, buy: 500 },
  { sb: 5, bb: 10, buy: 1000 },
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
  store.set('poker.stake', JSON.stringify(p));
}
export function useStake(p) {
  SB = p.sb;
  BB = p.bb;
  setBUY(p.buy);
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
// the minimum buy-in of a table's stakes: the preset's, else 100 big blinds (every preset is 100 BB too)
export function buyOf(t) {
  return t && validStake(t.sb, t.bb) ? (stakeOf(t.sb, t.bb) || { buy: t.bb * 100 }).buy : PRESETS[0].buy;
}
export function adoptStake() {
  if (S && S.stakes && validStake(S.stakes.sb, S.stakes.bb)) {
    SB = S.stakes.sb;
    BB = S.stakes.bb;
    setBUY(buyOf(S.stakes));
  } else if (S && S.mode === 'online') {
    SB = 1;
    BB = 2;
    setBUY(PRESETS[0].buy);
  }
}
export function setPLAY_MODE(v) {
  PLAY_MODE = v;
}
// What is played at a table besides the blinds: the squid game (squid.js), a straddle in every hand (engine.js). A table
// keeps its own in S.rules; these are what the lobby has chosen for the next one.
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

// 设置 → 外观: by day and at night, and the colour of the felt then (css/tokens.css), which the phone's status bar
// takes too
export const SKINS = [
  ['f1', N_('日间'), '#20694b'],
  ['f2', N_('夜间'), '#575d62'],
];
const validSkin = v => SKINS.some(([k]) => k === v);
export let SKIN = validSkin(store.get('poker.skin')) ? store.get('poker.skin') : 'f1';
export function applySkin() {
  document.body.dataset.skin = SKIN;
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.content = SKINS.find(([k]) => k === SKIN)[2];
}
export function setSkin(v) {
  SKIN = validSkin(v) ? v : 'f1';
  store.set('poker.skin', SKIN);
  applySkin();
}
