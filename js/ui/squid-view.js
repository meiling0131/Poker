// The squid game (js/squid.js) on the table: how many squids everyone has, how many the pot gives, what a round cost
// when it is over, and the rules for whoever taps on it. What moves is in anim.js.
import { PLAYERS, fineNow, leaveFine, nextPot, squidsOf, worth } from '../squid.js';
import { N_, tr } from '../i18n.js';
import { M, S } from '../state.js';
import { eligibleCount, mySeat } from '../table.js';
import { fmt, sgn } from '../util.js';
import { fineOf, landed, squidsNow } from './anim.js';
import { squids } from './faces.js';
import { defineSheets } from './sheet.js';

// By a player's face, once they have one; on your side (mine) also that you have none yet.
export function catchHTML(p, mine) {
  const n = squidsNow(p),
    none = mine && squidsOf(p) != null && !S.squid.over;
  return `<div class="catch">${n || none ? `<span class="${n ? '' : 'none'}${landed(p) ? ' pop' : ''}" role="img" aria-label="${tr('{n} 条鱿鱼', { n })}">${squids()}<b class="num">${n}</b></span>` : ''}</div>`;
}
// Beside the pot: those its winner gets. One nobody won stays where it is.
export function givesHTML() {
  const q = S.squid;
  if (!q || q.over || S.street === 'idle' || (S.street === 'done' && q.last?.k)) return '';
  const n = nextPot(q);
  return `<span class="gives" role="img" aria-label="${tr('{n} 条鱿鱼', { n })}">${n > 3 ? `${squids()}<b class="num">×${n}</b>` : squids(n)}</span>`;
}
// what the round brought them, or cost
export const fineHTML = p => (fineOf(p) ? `<b class="num fine">${sgn(p.fine)}</b>` : '');
// under the board: where the round stands
export function squidNote() {
  const q = S.squid;
  if (!S.rules?.squid && !q) return '';
  const said = q
    ? tr('鱿鱼第 {r} 轮，还剩 {n} 条', { r: q.round, n: `<span class="num">${q.left}</span>` })
    : eligibleCount() < PLAYERS
      ? tr('满三人后开始抢鱿鱼')
      : '';
  return said && `<button type="button" class="round" data-squid="1">${said}</button>`;
}
// what it costs you to get up now; practice chips are not worth a question
export const exitFine = () => {
  const p = S && S.seats[mySeat()];
  return p && !M.host ? leaveFine(p) : 0;
};

// ---- the rules ----
export const SQUID_RULES = [
  N_('每轮的鱿鱼比人数多 4 条。赢下底池的人拿 1 条，每轮的第一个和最后一个底池给 2 条。'),
  N_('有边池时只看主池，发两次时只看第一次。平分就留到下一手，下一手多给 1 条。'),
  N_('鱿鱼发完，或者只剩一个人没有，这轮就结束。没抢到的人要付钱给每个有鱿鱼的人。'),
  N_('1 条值 1 个大盲。拿到 3 条，每条值 2 个；5 条时 4 个，7 条时 8 个，9 条时 16 个。'),
  N_('没抢到就离开，也要先付钱。满三人才开始，两轮后重新抽座位。'),
  N_('带入是平时的 3 倍。每轮开始前，机器人会补满到这个数，你也可以。'),
];
function nowHTML() {
  const q = S && S.squid,
    p = S && S.seats[mySeat()],
    n = p && squidsOf(p);
  if (!q || q.over) return '';
  const you =
    !p || n == null
      ? ''
      : n
        ? tr('你有 {n} 条，没抢到的每人付你 {m}', { n, m: fmt(S.stakes.bb * worth(n)) })
        : tr('你还没抢到，现在结束要付 {n}', { n: fmt(fineNow()) });
  return `<div class="squid-now">${squids()}<div><b>${tr('第 {r} 轮，还剩 {n} 条', { r: q.round, n: q.left })}</b><span>${you}</span></div></div>`;
}
defineSheets({
  squid: () => ({
    title: tr('鱿鱼游戏'),
    body: `${nowHTML()}<ul class="how">${SQUID_RULES.map(t => `<li>${tr(t)}</li>`).join('')}</ul>`,
  }),
});
