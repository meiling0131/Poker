// A hand in words, with the cards that make it: 葫芦 8 带 A.
import { best7, handName, rankOf, rankStr } from '../cards.js';
import { tr, tx } from '../i18n.js';

const WORDS = [
  o => tr('高牌 {a}', o),
  o => tr('一对 {a}', o),
  o => tr('两对 {a}、{b}', o),
  o => tr('三条 {a}', o),
  o => tr('{a} 高顺子', o),
  o => tr('{a} 高同花', o),
  o => tr('葫芦 {a} 带 {b}', o),
  o => tr('四条 {a}', o),
  o => (o.a === 'A' ? tr('皇家同花顺') : tr('{a} 高同花顺', o)),
];
// your two cards, or five to seven cards; '' when there is nothing to say yet
export function handText(cards) {
  if (cards.length < 5) {
    const [a, b] = cards.map(rankOf);
    return a && a === b ? WORDS[1]({ a: rankStr(a) }) : '';
  }
  // the category, then the ranks that decide it, as base-16 digits (js/cards.js)
  const v = best7(cards),
    digit = k => Math.floor(v / 16 ** k) % 16;
  return WORDS[digit(5)]({ a: rankStr(digit(4)), b: rankStr(digit(3)) });
}
// on two boards, just what each hand is called: 葫芦 / 两对
export const handTexts = (hole, boards) =>
  [...new Set(boards.map(b => tx(handName(best7(hole.concat(b))))))].join(' / ');
