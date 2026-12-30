// Entry point.
import { LANG_CHOSEN, applyLang } from './i18n.js';
import { enterBots, enterOnline, loadBots, toMenu } from './modes.js';
import { applySkin, loadStake } from './settings.js';
import { boot } from './start.js';
import { H, M, S, setSPEED } from './state.js';
import { SPEEDS } from './ui/settings-view.js';
import './ui/events.js';
import { facesFrom } from './ui/faces.js';
import './ui/keys.js';
import './ui/render.js';
import { installArt } from './ui/parts.js';
import { openSheet } from './ui/sheet.js';
import { store } from './util.js';

installArt();
// your own face is the one you chose, the others' come with their seats (js/online.js)
facesFrom(k => (k === 'local' || k === M.uid ? M.face || M.uid : S?.faces?.[k]) || k);
loadStake();
applySkin();
applyLang();
{
  const speed = Number(store.get('poker.speed'));
  if (SPEEDS.some(([v]) => v === speed)) setSPEED(speed);
}
// for looking at the game from the browser's console
window.__poker = {
  M,
  get S() {
    return S;
  },
  get H() {
    return H;
  },
  enterBots,
  enterOnline,
  toMenu,
};
boot();
// fetched while the lobby is being looked at, so a practice table opens at once
setTimeout(() => loadBots().catch(() => {}), 2500);
// the first time the page opens it asks for a language; the lobby shows behind, in the browser's
if (!LANG_CHOSEN) openSheet('lang');
