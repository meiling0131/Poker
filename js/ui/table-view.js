// The felt: the board and the pot in the middle, the other players round it, and the bets in front of them.
import { best5 } from '../cards.js';
import { BOT } from '../config.js';
import { MYHOLE, H, M, S, SUBMITTED } from '../state.js';
import { N, bookKey, heldBack, isAway, mySeat, nameOfUid, names, potTotal } from '../table.js';
import { $, cdSpan, esc, fmt } from '../util.js';
import { tr, tx } from '../i18n.js';
import { GREW, dealCard, finesPaid, flipCard, stackNow, sync } from './anim.js';
import { chipsHTML } from './chips-view.js';
import { handText } from './hand-text.js';
import { draw } from './morph.js';
import { settle } from './notes.js';
import { REACTS, handsHTML, mugHTML } from './faces.js';
import { cardHTML, plain } from './parts.js';
import { catchHTML, fineHTML, givesHTML, squidNote } from './squid-view.js';

export const seatName = p => plain(p.kind === 'bot' ? p.name : nameOfUid(p.uid));
export function myHoleCards() {
  const m = mySeat();
  if (m < 0) return null;
  if (M.host) return H[m] && H[m].length ? H[m] : null;
  return MYHOLE.hand === S.hand ? MYHOLE.c : null;
}

// ---- where everyone sits ----
// In % of the table, going clockwise from the player on your left, for one to nine others: on a phone, in a window, and
// on a phone on its side. All go into the page as variables and the stylesheet picks one (css/table.css).
const PHONE = [
  [],
  [[50, 10]],
  [
    [27, 11],
    [73, 11],
  ],
  [
    [13, 23],
    [50, 9.5],
    [87, 23],
  ],
  [
    [12, 25],
    [34, 9.5],
    [66, 9.5],
    [88, 25],
  ],
  [
    [12, 75],
    [12, 23],
    [50, 9.5],
    [88, 23],
    [88, 75],
  ],
  [
    [12, 75],
    [12, 23],
    [33, 9.5],
    [67, 9.5],
    [88, 23],
    [88, 75],
  ],
  [
    [12, 75],
    [12, 27],
    [29, 7.6],
    [50, 7.6],
    [71, 7.6],
    [88, 27],
    [88, 75],
  ],
  [
    [12, 75],
    [11, 28],
    [18, 7.6],
    [39.5, 7.6],
    [60.5, 7.6],
    [82, 7.6],
    [89, 28],
    [88, 75],
  ],
  [
    [12, 88],
    [10, 69.5],
    [10, 28],
    [26, 7.6],
    [50, 7.6],
    [74, 7.6],
    [90, 28],
    [90, 69.5],
    [88, 88],
  ],
];
const WIDE = [
  [],
  [[50, 11.5]],
  [
    [24, 14],
    [76, 14],
  ],
  [
    [8, 45],
    [50, 11.5],
    [92, 45],
  ],
  [
    [8, 62],
    [27, 12],
    [73, 12],
    [92, 62],
  ],
  [
    [13, 75],
    [8, 34],
    [50, 11.5],
    [92, 34],
    [87, 75],
  ],
  [
    [17.5, 78],
    [7, 41],
    [29, 12],
    [71, 12],
    [93, 41],
    [82.5, 78],
  ],
  [
    [17.5, 79],
    [6.5, 47],
    [22, 14],
    [50, 11.5],
    [78, 14],
    [93.5, 47],
    [82.5, 79],
  ],
  [
    [18, 80],
    [6, 53],
    [14.5, 21],
    [37, 11],
    [63, 11],
    [85.5, 21],
    [94, 53],
    [82, 80],
  ],
  [
    [20, 81],
    [7, 60],
    [9.5, 30],
    [28, 12],
    [50, 11.5],
    [72, 12],
    [90.5, 30],
    [93, 60],
    [80, 81],
  ],
];
// on a phone on its side you sit at the right, so there is a row of them under the board and a row over it: [x, over it]
function lowPlace(k, n) {
  const under = n < 3 ? 0 : Math.floor(n / 2),
    over = n - under;
  return k < under ? [(100 * (under - k - 0.5)) / under, false] : [(100 * (k - under + 0.5)) / over, true];
}
// where a seat's bet lies: towards the middle of the table from it
const inPhone = ([x, y], n) => {
  if (y < 20) return [x + (50 - x) * (n > 7 ? 0.15 : 0.12), y + (n > 7 ? 13.9 : n > 6 ? 14.2 : 15)];
  // the one at the foot of a table you watch: under the line that says who won
  if (x > 21 && x < 79) return [x, y - 11.5];
  // beside them, under the bets of the row at the top and clear of the line in front of you
  return [x < 50 ? x + 19.5 : x - 19.5, y < 40 ? y + (n > 6 ? 1.5 : 6) : y > 80 ? y - 8 : y];
};
const inWide = ([x, y]) => {
  const way = x < 50 ? 1 : -1;
  // the pot stands under the middle seat: its bet lies beside it
  if (Math.abs(x - 50) < 8) return [x + 10, y + 2];
  if (y < 25) return [x + (50 - x) * 0.06, y + 18.8];
  if (y > 70) return [x + 9 * way, y - 10];
  return [x + 12.5 * way, y + (46 - y) * 0.4];
};
// n players; seated: you are one of them, at the bottom, and are not drawn here
export function seatPlaces(n, seated) {
  const count = seated ? n - 1 : n,
    // watching: nobody is at the bottom, so one of them sits there
    round = seated ? count : count - 1,
    pick = (rows, foot) => (seated ? [] : [foot]).concat(rows[round] || []);
  const phone = pick(PHONE, [50, 88]),
    wide = pick(WIDE, [50, 84]);
  return Array.from({ length: count }, (_, k) => {
    const p = phone[k] || [50, 50],
      w = wide[k] || p,
      [lx, over] = lowPlace(k, count),
      r = q => +q.toFixed(2),
      css = (a, b, low) =>
        `--x:${r(a[0])}%;--y:${r(a[1])}%;--wx:${r(b[0])}%;--wy:${r(b[1])}%;--lx:${r(lx)}%;--ly:${low}rem`;
    return {
      side: p[0] > 76 ? 'right' : p[0] < 24 ? 'left' : !seated && !k ? 'top foot' : 'top',
      seat: css(p, w, over ? 0.02 : 2.76),
      spot: css(inPhone(p, round), inWide(w), over ? 0.93 : 2.62),
    };
  });
}

// ---- the cards that win ----
// The five cards of each winner, on each board: lifted off the felt while every other card on it goes dim.
let HOT = null;
function winningCards() {
  if (S.street !== 'done' || S.board.length < 5) return null;
  const boards = S.board2 && S.board2.length === 5 ? [S.board, S.board2] : [S.board],
    hot = boards.map(() => new Set()),
    m = mySeat();
  S.seats.forEach((p, i) => {
    const hole = p.shown || (i === m ? myHoleCards() : null);
    if (!p.win || !hole || hole.length !== 2) return;
    boards.forEach((b, k) => {
      if (boards.length < 2 || (p.wb && p.wb[k] > 0)) for (const c of best5(hole.concat(b))) hot[k].add(c);
    });
  });
  return hot.some(s => s.size) ? hot : null;
}
export const heat = (c, board) => {
  if (!HOT || c == null) return '';
  const on = board == null ? HOT.some(s => s.has(c)) : HOT[board] && HOT[board].has(c);
  return on ? 'hot' : 'cold';
};

// ---- the player to act ----
// They sit in front of a pale disc, which is their clock: it empties over the time they have and turns red for the last
// ten seconds. A bot's stays whole.
function clockStyle() {
  if (!S.deadline || !S.actMs) return null;
  const gone = S.actMs - (S.deadline - Date.now());
  return `--ms:${S.actMs}ms;--d:${-Math.round(Math.min(S.actMs, Math.max(0, gone)))}ms`;
}
function pieHTML() {
  const clock = clockStyle();
  return `<svg class="pie${clock ? ' runs' : ''}" data-turn="${S.turn}" viewBox="0 0 40 40"${clock ? ` style="${clock}"` : ''}><circle cx="20" cy="20" r="10" pathLength="100"/></svg>`;
}
export const dealerHTML = i =>
  i === S.dealer && S.street !== 'idle' ? `<i class="dealer" title="${tr('庄位')}">D</i>` : '';

// ---- a player ----
const saying = p => (p.say && p.say.until > Date.now() ? p.say.t : '');
// Their face, and on it the mood they are showing, for as long as a bubble would stand (render.js: tick).
export function faceHTML(p, key, attrs, body) {
  const says = saying(p),
    mood = REACTS[says]?.mood;
  if (!mood) return mugHTML(key, { attrs, body });
  return mugHTML(key, {
    attrs: `${attrs} data-bubble-until="${p.say.until}"`,
    cls: `shows ${mood}`,
    sends: says,
    body,
  });
}
function seatHTML(i, at) {
  const p = S.seats[i],
    live = p.inHand && S.street !== 'idle',
    open = live && !!p.shown && !p.folded,
    // at a table of two Turing sits there from the chest up, and holds his cards until he shows them
    whole = S.hu && p.id === BOT.TURING,
    name = seatName(p);
  const cls = ['seat', at.side];
  if (whole) cls.push('whole');
  if (p.folded || p.leaving || isAway(p) || (!p.inHand && S.street !== 'idle')) cls.push('out');
  if (open) cls.push('open');
  if (S.actor === i) cls.push('turn');
  if (p.win) cls.push('win');
  const cards =
    live && !p.folded
      ? [0, 1]
          .map(k => cardHTML(open ? p.shown[k] : null, open ? heat(p.shown[k]) : '', dealCard(i, k)))
          .join('')
      : '';
  return `<div class="${cls.join(' ')}" data-i="${i}" style="${at.seat}">
    <div class="sits" aria-hidden="true">${S.actor === i ? pieHTML() : ''}</div>
    <div class="mc">${cards}</div>
    ${catchHTML(p)}
    ${faceHTML(p, bookKey(p), ` data-seat="${i}" data-home="${i}" aria-label="${tr('{name} 的数据', { name: esc(name) })}"`, whole ? 'turing-body' : '')}${whole ? handsHTML(cards && !open) : ''}${live ? dealerHTML(i) : ''}
    <div class="nm">${esc(name)}</div>
    <div class="stk"><span class="num" data-n="${stackNow(p)}">${fmt(stackNow(p))}</span></div>
  </div>`;
}
// In front of a player: their bet, what a squid round brought or cost them, or in a word where they stand.
export const betHTML = (p, i) =>
  `<div class="bet${GREW.has(i) ? ' pop' : ''}" data-bet-seat="${i}">${chipsHTML(p.betChips)}<span class="num">${fmt(p.bet)}</span></div>`;
function spotHTML(i, at) {
  const p = S.seats[i];
  return `<div class="spot ${at.side}" style="${at.spot}">${p.bet > 0 ? betHTML(p, i) : fineHTML(p) || `<span>${esc(standing(p, i))}</span>`}</div>`;
}
function standing(p, i) {
  const R = S.runout;
  if (R && R.stage === 'vote' && R.voters.includes(i))
    return !R.votes[i] ? tr('正在选择') : R.votes[i] === 2 ? tr('发两次') : tr('发一次');
  if (S.street === 'idle' && S.ask?.key === bookKey(p)) return tr('正在选择');
  if (p.folded) return '';
  // on two boards the lines under them say which hand won, and at a full table there is no room
  if (S.street === 'done') return p.shown && !S.board2 && N() < 9 ? tx(p.handName) : '';
  if (isAway(p)) return tr('离线');
  if (p.inHand && p.allIn) return tr('全下');
  if (heldBack(p)) return tr('买入待生效');
  return tx(p.last);
}

// ---- the middle ----
export function renderTable() {
  sync();
  const m = mySeat(),
    seated = m >= 0,
    n = N(),
    places = seatPlaces(n, seated),
    tb = $('table');
  HOT = winningCards();
  tb.classList.toggle('many', n > 7);
  tb.classList.toggle('duel', !!S.hu);
  // each seat keeps its place in the page whether it has something in front of it or not, so nothing moves up
  let seats = '';
  places.forEach((at, k) => {
    const i = seated ? (m + k + 1) % n : k;
    seats += seatHTML(i, at) + spotHTML(i, at);
  });
  draw(
    tb,
    `<div>${frontHTML(m)}</div>${centerHTML(m)}${seats}<div class="talk">${S.seats.map((p, i) => bubbleHTML(p, i, i === m)).join('')}</div>`,
  );
  settle();
}
// Your clock: a line along the edge of your side of the table, which is a round of paper (--round in css/tokens.css).
function frontHTML(m) {
  if (m < 0 || S.actor !== m) return '';
  const clock = clockStyle(),
    line = (cls, box, d) =>
      `<svg class="front ${cls}${clock ? ' runs' : ''}" data-turn="${S.turn}" viewBox="${box}" aria-hidden="true"${clock ? ` style="${clock}"` : ''}><path pathLength="100" d="${d}"/></svg>`;
  return (
    line('phone', '-400 0 800 80', 'M-240 39.5A750 750 0 0 1 240 39.5') +
    line('wide', '-500 0 1000 60', 'M-400 36.7A2200 2200 0 0 1 400 36.7') +
    line('low', '0 -200 60 400', 'M26.7 177A600 600 0 0 1 26.7 -177')
  );
}
function centerHTML(m) {
  const R = S.runout,
    twice = !!R && R.times === 2 && R.stage !== 'vote',
    // once it is over: what was won, without the bet nobody called
    pot = S.street === 'done' ? S.seats.reduce((a, p) => a + (p.gw || 0), 0) : potTotal();
  const row = (cards, key, k) =>
    `<div class="board${twice ? (k ? ' two' : ' one') : ''}">${Array.from({ length: 5 }, (_, j) =>
      cardHTML(cards[j], heat(cards[j], k), cards[j] != null ? flipCard(key, j) : ''),
    ).join('')}</div>`;
  return `<div class="center${twice ? ' twice' : ''}">
    <div class="pot">${pot ? `<span>${tr('底池')}</span><span class="num" data-n="${pot}">${fmt(pot)}</span>` : ''}${givesHTML()}</div>
    ${row(S.board, 'a', 0)}${twice ? row(S.board2 || R.base, 'b', 1) : ''}
    <div class="note" role="status">${noteHTML(m)}</div>
  </div>`;
}
// Under the board: what the table is waiting for, how the hand ended, how the squid game stands, or just the name
// printed on the felt.
function noteHTML(m) {
  const R = S.runout;
  if (!M.ready) return tr('正在连接');
  if (finesPaid()) return linesHTML('won paid', ...spoken(S.squid.msg));
  if (S.street === 'done' && S.msg.length) return resultHTML();
  if (R && R.stage === 'vote')
    return m >= 0 && R.voters.includes(m) && !R.votes[m]
      ? tr('剩下的牌发几次？{s} 秒', { s: cdSpan(R.deadline) })
      : tr('等待其他玩家选择');
  if (S.ask && S.street === 'idle' && !S.closing)
    return S.ask.key === M.me
      ? tr('你在大盲下家，抓不抓？')
      : tr('等 {name} 决定抓不抓', { name: esc(plain(nameOfUid(S.ask.key))) });
  if (S.drawn && !S.closing) return tr('重新抽座位');
  if (S.street === 'idle' && S.mode === 'online') return tr('满两人后开始');
  if (S.street === 'idle' && S.closing) return tr('今日已结束');
  // your own action shows before the server has answered; when that takes long, say so
  if (!M.host && SUBMITTED === S.turn && M.offline) return tr('恢复连接后会提交你的选择');
  return squidNote() || '<span class="mark" aria-hidden="true">Surpr!se</span>';
}
// The dealer's lines are Chinese and name you by your id.
const spoken = lines =>
  lines.slice(0, 6).map(t =>
    names(tx(t.replaceAll(`@@${M.me}@@`, tr('你'))))
      .replace(/\u{1F916}\uFE0F?\s*/gu, '')
      .replace(/(^| · )You (win|take|pay)s /, '$1You $2 ')
      .replace(/(^| · |、)你 /, m => m.slice(0, -1)),
  );
const linesHTML = (cls, head, ...more) =>
  `<div class="${cls}"><b>${head}</b>${more
    .filter(Boolean)
    .map(t => `<small>${t}</small>`)
    .join('')}</div>`;
// How the hand ended: who won what, and with which cards.
function resultHTML() {
  const lines = spoken(S.msg),
    q = S.squid,
    // a pot nobody won alone says what becomes of its squid
    stays = q && !q.over && !q.last?.k && tr('鱿鱼留给下一个底池');
  if (S.board2)
    return `<div class="won two">${[...lines, stays]
      .filter(Boolean)
      .map(t => `<small>${t}</small>`)
      .join('')}</div>`;
  const [head, ...how] = lines[0].split(/ · |，|; /),
    w = S.seats.find(p => p.shown && p.pots.includes(0));
  // the winner's hand with its cards, where they were shown
  const hand = w && S.board.length === 5 ? handText(w.shown.concat(S.board)) : how.join(' · ');
  // the amount at the end of it in the figures of the table
  const said = head.replace(/[\d,]+$/, n => `<span class="num">${n}</span>`);
  // what they have lies in front of them
  return linesHTML('won', said, stays || hand, ...lines.slice(1));
}

// What a player says, or a thing they send, by their seat. It pops in when first drawn and stays until it runs out
// (notes.js places it).
function bubbleHTML(p, i, me) {
  const says = saying(p),
    { mood, thing, name } = REACTS[says] || {};
  if (!says || mood) return '';
  const cls = `bubble${thing ? ` thing ${thing}` : ''}${me ? ' mine' : ''}`,
    label = thing ? ` role="img" aria-label="${tr(name)}"` : '';
  return `<div class="${cls}"${label} data-seat-of="${i}" data-bubble-until="${p.say.until}">${thing ? mugHTML(bookKey(p), { sends: says }) : esc(tx(says))}</div>`;
}
