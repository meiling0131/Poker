// Your side of the table: your cards, your stack and chips, and the row of buttons under them. The row always has the
// same place and height; only what is in it changes.
import {
  PENDING_ACTION,
  PRE,
  RAISE_AT,
  amountAt,
  answered,
  atOf,
  autoTidy,
  hasBank,
  owed,
  pendingIsCurrent,
  preOptions,
  pushedBet,
  raiseStops,
  setRaiseAt,
  sizerIsOpen,
  tableCash,
  topUp,
} from '../actions.js';
import { DV, Z, csum } from '../chips.js';
import { BETTING, BUY, ONLINE_MAX } from '../config.js';
import { BB } from '../settings.js';
import {
  FLASH,
  M,
  MYDOC,
  PUSH,
  PUSH_TURN,
  S,
  SUBMITTED,
  setFLASH,
  setPUSH,
  setPUSH_TURN,
  view,
} from '../state.js';
import { canAct, canRaise, heldBack, isKicked, isOwner, mySeat, myTurn } from '../table.js';
import { EMOJIS, EMO_OPEN } from '../talk.js';
import { tr } from '../i18n.js';
import { $, cdSpan, esc, fmt } from '../util.js';
import { dealCard, stackNow } from './anim.js';
import { pushedHTML, towerHTML } from './chips-view.js';
import { handText, handTexts } from './hand-text.js';
import { REACTS, mugHTML } from './faces.js';
import { draw } from './morph.js';
import { settle } from './notes.js';
import { cardHTML, icon } from './parts.js';
import { catchHTML, fineHTML } from './squid-view.js';
import { betHTML, dealerHTML, faceHTML, heat, myHoleCards, seatName } from './table-view.js';
import { onTrack, trackHTML } from './track.js';

const num = n => `<span class="num">${fmt(n)}</span>`;
const canPlay = () => myTurn() && (M.host || SUBMITTED !== S.turn);

export function renderHero() {
  const m = mySeat(),
    p = m >= 0 ? S.seats[m] : null;
  if (p) {
    if (PUSH_TURN !== S.turn) {
      setPUSH(Z());
      setPUSH_TURN(S.turn);
    }
    for (const d of DV) if (PUSH[d] > p.chips[d]) PUSH[d] = p.chips[d];
  }
  draw($('meSeat'), p ? handHTML(p, m) : '');
  const row = M.leaving ? words(tr('正在离开，筹码结算中')) : p ? rowHTML(p, m) : standingHTML();
  draw(
    $('hero'),
    `<div>${asksHTML()}${flashHTML()}</div><div class="acts ${row.cls}" data-row="${row.key}">${row.html}</div>`,
  );
  settled(row.key);
  settle();
  if (p) setTimeout(autoTidy, 0);
}
view.renderHero = renderHero;

// When the row changes under a finger that is already coming down, the tap was meant for what was there before.
const GUARD = 350;
let ROW = '',
  ROW_AT = 0;
function settled(key) {
  if (key !== ROW) ROW_AT = Date.now();
  ROW = key;
}
export const justChanged = () => Date.now() - ROW_AT < GUARD;

// ---- your cards and chips ----
function handHTML(p, m) {
  const hole = myHoleCards(),
    out = p.folded,
    pushed = sizerIsOpen() ? csum(PUSH) : 0,
    left = stackNow(p) - pushed;
  const cards = [0, 1].map(k =>
    hole
      ? cardHTML(hole[k], p.win || (p.shown && !out) ? heat(hole[k]) : '', dealCard(m, k, true))
      : cardHTML(),
  );
  const said =
    !hole || out ? '' : S.board2 ? handTexts(hole, [S.board, S.board2]) : handText(hole.concat(S.board));
  const b = pushed ? pushedBet(p) : null;
  const what = out ? tr('已弃牌') : b && b.change > 0 && b.type ? tr('找零 {n}', { n: fmt(b.change) }) : said;
  // what lies in front of you: your bet, and the chips you are adding to it
  const front =
    p.bet > 0 || pushed ? `${p.bet > 0 ? betHTML(p, m) : ''}${pushed ? pushedHTML(PUSH) : ''}` : fineHTML(p);
  return `<div class="me${out ? ' out' : ''}${canPlay() ? ' turn' : ''}${p.win ? ' win' : ''}" data-i="${m}">
    <div class="spot own">${front}</div>
    <div class="hc">${cards.join('')}</div>
    <div class="holdings">
      <div class="purse">
        ${hasBank() ? `<button type="button" class="stk" data-bank="1" data-home="${m}" aria-label="${tr('筹码 {n}，买入或取出', { n: fmt(left) })}"><span class="num" data-n="${left}">${fmt(left)}</span>${icon('plus')}</button>` : `<span class="stk" data-home="${m}"><span class="num" data-n="${left}">${fmt(left)}</span></span>`}
        ${p.inHand ? dealerHTML(m) : ''}
        ${catchHTML(p, true)}
        ${faceHTML(p, 'local', ` data-emo-open="1" aria-label="${tr('表情')}" aria-expanded="${EMO_OPEN}"`)}
      </div>
      <div class="what">${what}</div>
      <div class="towers">${DV.map(d => towerHTML(d, p.chips[d] - (pushed ? PUSH[d] : 0), canPlay() && !pendingIsCurrent())).join('')}</div>
      ${EMO_OPEN ? `<div class="emopick" role="group" aria-label="${tr('表情')}">${EMOJIS.map(e => `<button type="button" data-emo="${e}" aria-label="${tr(REACTS[e].name)}" title="${tr(REACTS[e].name)}">${mugHTML('local', { sends: e })}</button>`).join('')}</div>` : ''}
    </div>
  </div>`;
}

// ---- the row ----
const words = (text, more = '') => ({
  key: 'words',
  cls: more ? 'say more' : 'say',
  html: `<p>${text}</p>${more}`,
});
const button = (cls, attrs, label) => `<button type="button" class="act ${cls}" ${attrs}>${label}</button>`;

function rowHTML(p, m) {
  if (canPlay()) {
    if (pendingIsCurrent()) return sureRow(p);
    if (sizerIsOpen()) return sizeRow(p);
    return turnRow(p);
  }
  return waitRow(p, m);
}
const kbd = k => `<kbd aria-hidden="true">${k}</kbd>`;
function turnRow(p) {
  const n = owed(p),
    can = canRaise(p),
    call = !n ? tr('过牌') : `${n >= p.stack ? tr('全下') : tr('跟注')}${num(n)}`;
  return {
    key: 'turn' + S.turn,
    cls: '',
    html:
      button('', 'data-a="fold"', tr('弃牌') + kbd('F')) +
      button('main', 'data-a="call"', call + kbd('C')) +
      button(
        '',
        `data-a="raise"${can ? '' : ' disabled'}`,
        (S.currentBet > 0 ? tr('加注') : tr('下注')) + kbd('R'),
      ),
  };
}
// The question comes where the button was, so the same spot twice says yes; anywhere else in the row says no.
function sureRow(p) {
  const { type, to } = PENDING_ACTION,
    no = button('', 'data-a="cancel"', tr('取消') + kbd('Esc'));
  if (type === 'fold')
    return {
      key: 'sure',
      cls: 'sure-fold',
      html: button('main red', 'data-a="confirm"', tr('确认弃牌')) + no,
    };
  const n = type === 'call' ? owed(p) : to,
    yes = button('main stacked', 'data-a="confirm"', `${tr('确认全下')}${num(n)}`);
  return { key: 'sure', cls: type === 'call' ? 'sure-call' : 'sure-raise', html: no + yes };
}
const STOP = {
  min: () => tr('最小'),
  pot: () => tr('底池'),
  max: () => tr('全下'),
  '1/2': () => '½',
  '2/3': () => '⅔',
};
function sizeRow(p) {
  const b = pushedBet(p),
    can = canRaise(p),
    stops = can ? raiseStops(p) : [],
    last = stops.length - 1;
  const word = !b.type
    ? tr('最低')
    : b.allIn
      ? tr('全下')
      : b.type === 'call'
        ? tr('跟注')
        : S.currentBet > 0
          ? tr('加注到')
          : tr('下注');
  const n = !b.type ? b.least : b.type === 'call' ? b.amount : b.to;
  const track =
    last > 0
      ? trackHTML({
          id: 'raise',
          at: atOf(stops, RAISE_AT),
          stops: stops.map((s, i) => ({ at: i / last, label: STOP[s.k]() })),
          label: tr('加注金额'),
          text: `${word} ${fmt(n)}`,
          chip: DV[RAISE_AT >= 250 * BB ? 0 : RAISE_AT >= 50 * BB ? 1 : 2],
        })
      : `<p class="track-none">${can ? tr('只能全下') : tr('推出筹码跟注')}</p>`;
  return {
    key: 'size',
    cls: 'sizing',
    html: `<button type="button" class="act x" data-a="cancel" aria-label="${tr('取消')}">${icon('close')}</button>${track}${button('main stacked', `data-a="go"${b.type ? '' : ' disabled'}`, word + num(n))}`,
  };
}
onTrack('raise', at => {
  const m = mySeat();
  if (m >= 0 && sizerIsOpen()) setRaiseAt(amountAt(raiseStops(S.seats[m]), at));
});

// Not your turn: what you can choose ahead of it, the vote on running it twice, the straddle, making your stack up before
// a round of the squid game, the next hand, or why you wait.
function waitRow(p, m) {
  const R = S.runout,
    over = S.street === 'done' || S.street === 'idle',
    broke = p.stack === 0 && !heldBack(p) && !p.moneyReq,
    lacks = topUp(),
    fill = lacks ? button('', `data-buy="${lacks}"`, tr('补满') + num(lacks)) : '';
  if (over && S.closing) return words(tr('今日已结束，美东时间零点重新开放'));
  if (broke && (over || !p.inHand) && hasBank()) return buyRow();
  if (over && S.ask?.key === M.me) return straddleRow(fill);
  if (S.street === 'done') {
    if (S.mode === 'bots')
      return {
        key: fill ? 'fill' : 'next',
        cls: fill ? '' : 'one',
        html: fill + button('main', 'data-a="next"', tr('下一手') + kbd('N')),
      };
    return words(S.nextAt ? tr('{s} 秒后发牌', { s: cdSpan(S.nextAt) }) : '', fill);
  }
  if (S.street === 'idle') return S.mode === 'online' && !S.drawn && !S.ask ? inviteRow() : words('');
  if (!p.inHand) return words(tr('下一手加入'));
  if (p.folded) return words('');
  if (R && R.stage === 'vote' && R.voters.includes(m)) {
    const mine = R.votes[m] || answered(R.turn);
    if (mine) return words(mine === 2 ? tr('已选：发两次') : tr('已选：发一次'));
    return {
      key: 'vote',
      cls: 'two',
      html: button('main', 'data-vote="1"', tr('发一次')) + button('main', 'data-vote="2"', tr('发两次')),
    };
  }
  if (p.allIn || !canAct(p) || !BETTING.includes(S.street) || (R && R.stage)) return words('');
  return {
    key: 'pre',
    cls: 'pre',
    html: preOptions(p)
      .map(o => {
        const on = !!PRE && PRE.hand === S.hand && PRE.kind === o.k;
        return `<button type="button" class="act" data-pre="${o.k}" role="checkbox" aria-checked="${on}"><i></i>${o.label}</button>`;
      })
      .join(''),
  };
}
// 抓位, before the next hand: the big button goes on without it. Bots wait for the answer. Friends don't for good, so there
// it also says how long it will be until that happens by itself. fill: the button that makes your stack up, if it is due.
function straddleRow(fill) {
  const { yes = answered(S.ask.turn), turn } = S.ask,
    waits = S.mode === 'bots';
  if (yes != null) {
    if (S.street !== 'done' || waits) return words('');
    const s = cdSpan(S.nextAt);
    return words(yes ? tr('已选抓位，{s} 秒后发牌', { s }) : tr('{s} 秒后发牌', { s }), fill);
  }
  const no = tr('不抓') + (waits ? '' : `<small>${tr('{s} 秒', { s: cdSpan(S.nextAt) })}</small>`);
  return {
    key: `straddle${turn}${fill && ' fill'}`,
    cls: fill && 'three',
    html:
      fill +
      button('', 'data-a="straddle"', tr('抓位') + num(2 * BB) + kbd('S')) +
      button('main', 'data-a="next"', no + kbd('N')),
  };
}
function buyRow() {
  if (tableCash() < BUY)
    return words(tr('余额不足，不能再买入'), button('main', 'data-lobby="1"', tr('返回大厅')));
  return {
    key: 'buy',
    cls: 'buy',
    html:
      button('main', `data-buy="${BUY}"`, tr('买入') + num(BUY)) +
      button('', 'data-bank="1"', tr('其他金额')),
  };
}
const inviteRow = () => ({ key: 'invite', cls: 'one', html: button('main', 'data-invite="1"', tr('邀请')) });
// Not seated, in a friends room.
function standingHTML() {
  if (isKicked(M.me)) return words(tr('你已被房主移出房间'));
  if (!M.ready) return words('');
  if (M.solo) return words(tr('正在入座'));
  if (MYDOC && MYDOC.join) {
    const queue = S.pending || [],
      ahead = queue.includes(M.me) ? queue.indexOf(M.me) : queue.length,
      free = ONLINE_MAX - S.seats.filter(p => !p.leaving).length;
    return words(
      ahead < free ? tr('下一手入座') : tr('已满员，有空位时入座'),
      button('', 'data-a="leave"', tr('取消')),
    );
  }
  if (tableCash() < BUY && S.realMoney) return words(tr('余额不足 {n}，可以旁观', { n: fmt(BUY) }));
  const full = S.seats.length >= ONLINE_MAX;
  return {
    key: 'join',
    cls: 'one',
    html: button('main', 'data-a="join"', (full ? tr('排队，带入') : tr('入座，带入')) + num(BUY)),
  };
}

// ---- over the row ----
// a line said once; it goes by itself, or with a tap
let SAID = '',
  SAID_T = null;
function flashHTML() {
  if (FLASH !== SAID) {
    SAID = FLASH;
    clearTimeout(SAID_T);
    if (FLASH)
      SAID_T = setTimeout(() => {
        if (FLASH !== SAID || !M.mode) return;
        setFLASH('');
        renderHero();
      }, 5000);
  }
  return FLASH
    ? `<button type="button" class="toast" data-flash="1" role="status">${esc(FLASH)}</button>`
    : '';
}
// a friends room without a database: the owner lets people buy in again
function asksHTML() {
  if (!isOwner() || S.mode !== 'online') return '';
  return S.seats
    .filter(p => p.askB > 0)
    .map(
      p => `<div class="toast ask"><span>${tr('{who} 申请买入 {n}', { who: `<b>${esc(seatName(p))}</b>`, n: fmt(BUY) })}</span>
    <button type="button" data-deny="${esc(p.uid)}">${tr('拒绝')}</button><button type="button" data-approve="${esc(p.uid)}">${tr('同意')}</button></div>`,
    )
    .join('');
}
