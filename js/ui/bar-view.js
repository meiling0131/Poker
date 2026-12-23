// The line over the table: the way back to the lobby, where you are and at what blinds, the records and the menu.
import { tr } from '../i18n.js';
import { BB, PLAY_MODE, SB } from '../settings.js';
import { M, S } from '../state.js';
import { $, dayPhase, esc } from '../util.js';
import { squids } from './faces.js';
import { closingLabel } from './lobby-view.js';
import { draw } from './morph.js';
import { icon } from './parts.js';

export function renderBar() {
  const bar = $('bar');
  bar.hidden = !M.mode;
  if (!M.mode) return;
  draw(
    bar,
    `<button type="button" class="bar-btn" data-exit-open="1"${M.leaving ? ' disabled' : ''}>${icon('back')}<span>${tr('大厅')}</span></button>
    <div class="info" role="status">${infoHTML()}</div>
    <div class="bar-end"><button type="button" class="bar-btn wide-only" data-records="1">${icon('list')}<span>${tr('记录')}</span></button><button type="button" class="bar-btn" data-settings="1" aria-label="${tr('更多')}">${icon('more')}</button></div>`,
  );
}
function infoHTML() {
  if (M.offline) return `<span class="lost">${tr('连接中断，正在重连')}</span>`;
  const room =
      M.mode === 'online' ? tr('房间 {code}', { code: `<span class="num">${esc(M.room)}</span>` }) : '',
    kind = S && S.hu ? tr('单挑') : PLAY_MODE === 'practice' ? tr('练习') : '',
    close =
      dayPhase() === 'closing'
        ? `<span class="soon">${tr('{t} 后结束', { t: `<span class="num" id="dayCountdown">${closingLabel()}</span>` })}</span>`
        : '';
  // what else is played here: whether one may straddle, and the squid, which opens its rules
  const { squid, straddle } = (S && S.rules) || {};
  return `${room || kind ? `<span>${room || kind}</span>` : ''}<span class="num">${SB}/${BB}</span>${straddle ? `<span>${tr('抓位')}</span>` : ''}${squid ? `<button type="button" data-squid="1" aria-label="${tr('鱿鱼游戏')}">${squids()}</button>` : ''}${close}`;
}
