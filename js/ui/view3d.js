// 设置 → 3D 牌桌: the table drawn by three.js (table3d.js, fetched in the background once the page is up, and
// started the first time a table is on screen with it on). Off, or where the browser has no WebGL (or loses it), the
// HTML table draws itself as before.
import { T3D } from '../settings.js';
import { view } from '../state.js';

let MOD = null,
  LOADING = null,
  FAILED = typeof WebGLRenderingContext === 'undefined'; // (Node, the tests: never)
function load() {
  if (!LOADING)
    LOADING = import('./table3d.js')
      .then(m => {
        MOD = m;
        return m;
      })
      .catch(e => {
        FAILED = true;
        console.warn('3D table off:', e);
        return null;
      });
  return LOADING;
}
// called by render() whenever a table is on screen
export function sync3D() {
  const stage = !FAILED && document.getElementById('stage');
  if (!T3D || FAILED || !stage) {
    if (MOD) MOD.stop();
    return;
  }
  if (MOD) {
    if (!MOD.start(stage)) FAILED = true;
    return;
  }
  load().then(m => {
    if (m && T3D && !FAILED && view.render) view.render();
  });
}
if (!FAILED) {
  window.addEventListener('t3d-lost', () => {
    FAILED = true;
    if (view.render) view.render();
  });
  // fetched while the lobby shows, so the first table needs no wait
  if (T3D) setTimeout(load, 1500);
}
