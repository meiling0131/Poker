// What the views are built from: the artwork drawn by code (suits, icons, and from faces.js the players' faces and what
// they send) and the cards.
import { cardTxt, rankOf, rankStr, suitOf } from '../cards.js';
import { faceDefs, squidDef, thingDefs, turingDefs } from './faces.js';

// ---- artwork ----
const PIP = {
  s: 'M12 1.4c2.3 3.5 8.8 7.6 8.8 12.4 0 2.9-2.1 4.8-4.6 4.8-1.3 0-2.4-.5-3.3-1.3.3 2.2 1.1 3.9 2.6 5.3h-7c1.5-1.4 2.3-3.1 2.6-5.3-.9.8-2 1.3-3.3 1.3-2.5 0-4.6-1.9-4.6-4.8C3.2 9 9.7 4.9 12 1.4z',
  h: 'M12 22C9.7 18.1 2.4 14 2.4 8.4 2.4 5.2 4.7 2.8 7.6 2.8c1.9 0 3.5 1 4.4 2.8.9-1.8 2.5-2.8 4.4-2.8 2.9 0 5.2 2.4 5.2 5.6C21.6 14 14.3 18.1 12 22z',
  d: 'M12 1.2c2 4.1 4.8 7.7 8.2 10.8-3.4 3.1-6.2 6.7-8.2 10.8-2-4.1-4.8-7.7-8.2-10.8C7.2 8.9 10 5.3 12 1.2z',
  c: 'M12 1.8a4.7 4.7 0 0 1 4.1 7 4.7 4.7 0 1 1-3 8.3c.2 2.2 1 4 2.5 5.5H8.4c1.5-1.5 2.3-3.3 2.5-5.5a4.7 4.7 0 1 1-3-8.3A4.7 4.7 0 0 1 12 1.8z',
};
const SUIT = 'shdc'; // the order of js/cards.js
// drawn once into the page and used from there (<use href="#…">)
export function installArt() {
  if (document.getElementById('art')) return;
  const pips = Object.entries(PIP).map(
    ([k, d]) => `<symbol id="pip-${k}" viewBox="0 0 24 24"><path d="${d}"/></symbol>`,
  );
  document.body.insertAdjacentHTML(
    'afterbegin',
    `<svg id="art" width="0" height="0" aria-hidden="true"><defs>${pips.join('')}${faceDefs()}${turingDefs()}${thingDefs()}${squidDef()}</defs></svg>`,
  );
}
const ICON = {
  back: 'M14.5 5.5 8 12l6.5 6.5',
  next: 'M9.5 5.5 16 12l-6.5 6.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  list: 'M5 6.5h14M5 12h14M5 17.5h9',
  sliders: 'M4 7h9m4 0h3M4 17h3m4 0h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  plus: 'M12 6.5v11M6.5 12h11',
  lock: 'M7.5 11V8.2a4.5 4.5 0 0 1 9 0V11M6 11h12v8.5H6z',
};
export const icon = (k, cls = '') =>
  `<svg class="ic ${k} ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

// ---- a switch in a list of rows ----
export const onOff = (attrs, on, name, about = '') =>
  `<button type="button" class="row" role="switch" aria-checked="${on}" ${attrs}><b>${name}</b><span>${about}</span><i class="switch"></i></button>`;

// ---- cards ----
// c: a card number, null for its back, undefined for an empty place
export function cardHTML(c, cls = '', attrs = '') {
  if (c === undefined) return `<div class="card empty ${cls}"></div>`;
  if (c === null) return `<div class="card back ${cls}"${attrs}></div>`;
  const s = suitOf(c),
    pip = k => `<svg class="${k}" aria-hidden="true"><use href="#pip-${SUIT[s]}"/></svg>`,
    r = rankStr(rankOf(c));
  return `<div class="card face${s === 1 || s === 2 ? ' red' : ''} ${cls}" role="img" aria-label="${cardTxt(c)}"${attrs}><b class="r${r.length > 1 ? ' two' : ''}" aria-hidden="true">${r}</b>${pip('s')}${pip('p')}</div>`;
}

// ---- players ----
// a bot's name without the robot in front of it
export const plain = name =>
  String(name || '')
    .replace(/^(?:\u{1F916}\uFE0F?\s*)+/u, '')
    .trim();
