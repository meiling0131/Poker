// Chips: discs of cut paper (css/pieces.css), one lying over the other. The money they stand for is in chips.js.
import { DV, greedyC } from '../chips.js';
import { tr } from '../i18n.js';

const disc = (d, k) => `<i class="disc d${d}" style="--k:${k}"></i>`;

// A bet on the felt: three of its chips at most, the big ones at the bottom.
export function chipsHTML(c) {
  const list = [];
  for (const d of DV) for (let k = 0; k < Math.min((c && c[d]) || 0, 2) && list.length < 3; k++) list.push(d);
  if (list.length === 2 && list[0] === list[1] && c[list[0]] > 2) list.push(list[0]);
  return list.length
    ? `<span class="chips" style="--k:${list.length - 1}">${list.map(disc).join('')}</span>`
    : '';
}
export const amountChips = n => chipsHTML(greedyC(n));

// How high a stack of n is drawn: it grows ever slower, so a big one still fits and a small one still shows.
const height = (n, most) => Math.min(most, Math.max(1, Math.round(Math.sqrt(n) * 1.35)));
// Your chips of one kind: tap to put one on the table.
export function towerHTML(d, n, live) {
  const m = n > 0 ? height(n, 5) : 0;
  return `<button type="button" class="tower${m ? '' : ' none'}" data-push="${d}" style="--k:${Math.max(0, m - 1)}"${live && m ? '' : ' disabled'} aria-label="${tr('面值 {d}，{n} 枚', { d, n })}">${Array.from({ length: m }, (_, k) => disc(d, k)).join('')}<b>${d}</b><small>${m ? `×${n}` : ''}</small></button>`;
}
// The chips you are putting in: tap one to take it back.
export const pushedHTML = c =>
  DV.filter(d => c[d] > 0)
    .map(
      d =>
        `<button type="button" class="pushed" data-pull="${d}" style="--k:${height(c[d], 5) - 1}" aria-label="${tr('拿回一枚 {d}', { d })}">${Array.from({ length: height(c[d], 5) }, (_, k) => disc(d, k)).join('')}<b>${d}</b><small>${c[d] > 1 ? `×${c[d]}` : ''}</small></button>`,
    )
    .join('');
