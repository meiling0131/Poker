// Your face at the table: one of the heads in one of the colours. It shows at once and everywhere, stays with this
// browser from day to day, and the others see it beside your name (js/online.js).
import { N_, tr } from '../i18n.js';
import { M, myRef, view } from '../state.js';
import { esc, store } from '../util.js';
import { COLOURS, WHO, lookOf, mugHTML } from './faces.js';
import { myName } from './lobby-view.js';
import { defineSheets, renderSheet } from './sheet.js';

const HEADS = {
  hat: N_('礼帽'),
  shades: N_('墨镜'),
  phones: N_('耳机'),
  hood: N_('兜帽'),
  cap: N_('棒球帽'),
  visor: N_('遮阳帽'),
  bob: N_('短发'),
  curls: N_('卷发'),
  bun: N_('丸子头'),
  specs: N_('眼镜'),
  beard: N_('络腮胡'),
  tash: N_('八字胡'),
  long: N_('长发'),
  beanie: N_('毛线帽'),
};
// in the order of COLOURS
const NAMES = [N_('黄'), N_('红'), N_('蓝'), N_('粉'), N_('紫'), N_('白'), N_('橙'), N_('绿')];

export function setFace(look) {
  M.face = look;
  store.set('poker.face', look);
  // at a table the others see it change
  if (myRef && (M.solo || M.mode === 'online')) myRef.update({ face: look }).catch(() => {});
  renderSheet();
  view.render();
}
const one = (look, on, name) =>
  ` data-face="${look}" role="radio" aria-checked="${on}" aria-label="${name}" title="${name}"`;
defineSheets({
  face() {
    const me = M.uid || 'local',
      [who, i] = lookOf(me);
    return {
      title: tr('头像'),
      body: `<div class="me-now">${mugHTML(me)}<b>${esc(myName())}</b></div>
        <div class="colours" role="radiogroup" aria-label="${tr('颜色')}">${COLOURS.map((c, k) => `<button type="button" style="--c:${c}"${one(who + k, k === i, tr(NAMES[k]))}></button>`).join('')}</div>
        <div class="heads" role="radiogroup" aria-label="${tr('样子')}">${WHO.map(w => mugHTML(w + i, { attrs: one(w + i, w === who, tr(HEADS[w])) })).join('')}</div>`,
    };
  },
});
