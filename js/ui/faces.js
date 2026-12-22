// The players' pictures: poker faces. One cut shape for the head, another for what is on it, a few strokes of ink, flat
// colour and nothing else. During a hand nobody shows a thing; who has folded shuts their eyes, and only who wins smiles.
import { BOT } from '../config.js';

const INK = '#17201b';
// The two colours are the player's (--c the head, --c2 what they wear), so each drawing is in the page once.
const fill = (d, c = INK) => `<path d="${d}" style="fill:${c}"/>`,
  line = (d, w = 4.6, c = INK) =>
    `<path d="${d}" style="fill:none;stroke:${c};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"/>`,
  dot = (x, y, rx, ry = rx, c = INK) =>
    `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" style="fill:${c}"/>`;
const C = 'var(--c)',
  C2 = 'var(--c2)',
  WHITE = '#fbf5e9',
  RED = '#c93a2b';

// ---- the pieces, in a box of 100 × 100 ----
const HEAD = {
  round:
    'M43 14 62 15C76 19 86 31 87 47L85 63C81 79 68 89 52 90L37 88C23 83 13 69 13 53L15 37C19 24 30 15 43 14Z',
  egg: 'M46 11 60 13C73 17 81 30 81 47L79 65C76 81 65 92 50 92L40 90C27 85 20 72 19 56L20 38C23 23 33 13 46 11Z',
  square:
    'M27 17 73 15C80 16 85 21 85 29L84 67C82 81 72 90 58 91L40 91C26 89 17 80 16 66L15 30C16 22 19 18 27 17Z',
  heart:
    'M45 13 56 13C75 14 88 27 87 45L84 58C78 73 66 85 52 93L47 92C33 84 21 71 16 58L13 45C13 27 26 14 45 13Z',
  pear: 'M44 12 58 13C69 17 74 27 77 40L87 61C89 78 74 91 52 91L36 90C20 86 11 75 14 60L24 39C27 24 33 15 44 12Z',
};
const both = f => f(36) + f(64);
const EYES = {
  dots: y => both(x => dot(x, y, 3.9, 5.2)),
  small: y => both(x => dot(x, y, 3.7)),
  lids: y => both(x => line(`M${x - 8} ${y}h16`, 4.4) + fill(`M${x - 4.5} ${y}a4.6 6 0 0 0 9.2 0z`)),
  wide: y => both(x => dot(x, y, 8.4, 8.4, WHITE) + dot(x + 1.5, y, 4.1)),
};
const SHUT = y => both(x => line(`M${x - 6.5} ${y - 1}q6.5 5.5 13 0`, 4.4)),
  GLAD = y => both(x => line(`M${x - 6.5} ${y + 2}q6.5 -8 13 0`, 4.4));
const NOSE = {
  long: line('M52 47C48 54 46 60 45 66L54 67'),
  hook: line('M49 48C54 55 57 61 55 65C53 68 49 68 47 66'),
  small: line('M46 64C48 67 53 67 55 64'),
};
const MOUTH = {
  flat: y => line(`M41 ${y} 59 ${y - 1}`),
  tiny: y => line(`M45 ${y}h9`),
  slant: y => line(`M40 ${y + 1} 59 ${y - 3}`),
  wave: y => line(`M39 ${y}C43 ${y - 3} 47 ${y - 2} 50 ${y}S57 ${y + 2} 61 ${y - 2}`),
  lips: y =>
    fill(
      `M39 ${y - 1}C43 ${y - 5} 47 ${y - 6} 50 ${y - 4}C53 ${y - 6} 57 ${y - 5} 61 ${y - 1}C57 ${y + 5} 43 ${y + 5} 39 ${y - 1}Z`,
      RED,
    ) + line(`M39 ${y - 1}C45 ${y} 55 ${y} 61 ${y - 1}`, 3),
};
const SMILE = (y, c) => line(`M37 ${y - 4}q13 13 26 0`, 4.6, c);

// Who there is. eyes and mouth: which, and how high; on: over the head; behind: under it; face: drawn on it.
const PEOPLE = {
  hat: {
    head: 'egg',
    eyes: ['lids', 52],
    nose: 'long',
    mouth: ['flat', 78],
    on:
      fill(
        'M2 33C10 24 21 22 28 23L34 5C40 -1 46 3 50 4C54 3 60 -1 66 5L72 23C79 22 90 24 98 33C84 40 68 34 50 34S16 40 2 33Z',
      ) + line('M29.5 21.5C42 26 58 26 70.5 21.5', 5, C2),
  },
  shades: {
    head: 'square',
    mouth: ['slant', 78],
    face:
      fill('M21 43 46 44C47 56 42 62 34 62S20 56 21 43ZM54 44 79 43C80 56 75 62 66 62S53 56 54 44Z') +
      line('M44 46C48 43 52 43 56 46', 4),
    on: fill(
      'M14 40C10 22 26 8 48 8C78 4 92 16 87 40C82 34 80 29 74 26C60 30 40 28 28 24C20 28 17 34 14 40Z',
    ),
  },
  phones: {
    head: 'round',
    eyes: ['dots', 51],
    nose: 'small',
    mouth: ['tiny', 78],
    face: line('M28 40C32 37 37 37 41 39M59 39C63 37 68 37 72 40', 4),
    behind: line('M12 54C8 22 28 4 50 4S92 22 88 54', 6.5),
    on: fill(
      'M4 48C4 42 8 40 13 41L16 68C11 70 5 68 4 62ZM96 48C96 42 92 40 87 41L84 68C89 70 95 68 96 62Z',
      C2,
    ),
  },
  hood: {
    head: 'egg',
    small: true,
    eyes: ['lids', 52],
    nose: 'small',
    mouth: ['flat', 78],
    behind: fill('M50 -2C78 -2 98 20 97 54C97 74 92 90 84 97L16 97C8 90 3 74 3 54C2 20 22 -2 50 -2Z', C2),
    on: line('M34 91 33 101M66 91 67 101', 4),
  },
  cap: {
    head: 'round',
    eyes: ['dots', 54],
    nose: 'hook',
    mouth: ['slant', 79],
    on:
      fill('M13 41C10 18 28 5 49 5S87 17 86 40L108 43C106 49 98 50 90 49C66 40 38 40 13 41Z') +
      dot(50, 5, 4.2, 3.4, C2),
  },
  visor: {
    head: 'heart',
    eyes: ['dots', 54],
    nose: 'long',
    mouth: ['tiny', 78],
    on:
      fill('M12 34C30 24 70 24 88 34L98 47C70 38 30 38 2 47Z', C2) +
      line('M30 14C36 6 42 4 46 5M42 13C48 5 56 3 62 6M56 13C62 8 68 8 73 12', 4.4),
  },
  bob: {
    head: 'heart',
    eyes: ['dots', 53],
    nose: 'small',
    mouth: ['lips', 78],
    behind: fill(
      'M50 1C82 1 97 24 95 56L92 79C82 84 74 83 70 80L30 80C26 83 18 84 8 79L5 56C3 24 18 1 50 1Z',
    ),
    on: fill('M15 45C15 22 30 9 50 9S85 22 85 45C70 38 60 37 50 37S30 38 15 45Z'),
  },
  curls: {
    head: 'round',
    eyes: ['wide', 52],
    nose: 'hook',
    mouth: ['flat', 79],
    on: [
      [16, 38, 11],
      [24, 22, 12],
      [40, 12, 12.5],
      [58, 11, 12.5],
      [75, 20, 12],
      [85, 36, 11],
      [48, 22, 13],
      [33, 27, 10],
      [66, 26, 11],
    ]
      .map(([x, y, r]) => dot(x, y, r))
      .join(''),
  },
  bun: {
    head: 'egg',
    eyes: ['small', 52],
    nose: 'long',
    mouth: ['tiny', 78],
    face: dot(17, 66, 4.6, 4.6, C2) + dot(83, 66, 4.6, 4.6, C2),
    behind: dot(50, 1, 16, 15),
    on: fill('M17 50C13 24 28 8 50 8S87 24 83 50C78 36 66 26 50 24C34 26 22 36 17 50Z'),
  },
  specs: {
    head: 'square',
    eyes: ['small', 53],
    nose: 'small',
    mouth: ['flat', 82],
    under:
      both(x => dot(x + (x < 50 ? -3 : 3), 52, 14, 14) + dot(x + (x < 50 ? -3 : 3), 52, 10, 10, WHITE)) +
      line('M45 51C48 48 52 48 55 51', 4.2),
    on: fill('M13 44C8 20 26 5 52 6C76 6 90 20 87 42C81 38 78 32 75 26C62 32 42 31 32 22C28 32 20 38 13 44Z'),
  },
  beard: {
    head: 'square',
    eyes: ['dots', 47],
    nose: 'long',
    mouth: ['', 78, C],
    face: line('M27 36 43 37M57 37 73 36', 5),
    on: fill(
      'M14 52C20 60 28 62 35 66C44 62 56 62 65 66C72 62 80 60 86 52L86 72C82 90 68 99 50 99S18 90 14 72Z',
    ),
  },
  tash: {
    head: 'pear',
    eyes: ['small', 47],
    nose: 'hook',
    on:
      fill('M27 73C32 63 43 64 50 70C57 64 68 63 73 73C66 82 56 80 50 76C44 80 34 82 27 73Z') +
      fill('M25 36C24 20 34 8 50 9S75 19 75 36C70 30 68 25 64 21C52 26 40 25 34 20C31 25 28 30 25 36Z'),
  },
  long: {
    head: 'egg',
    eyes: ['dots', 53],
    nose: 'hook',
    mouth: ['flat', 79],
    behind: fill('M50 0C80 0 92 24 91 56L95 98L5 98L9 56C8 24 20 0 50 0Z'),
    on: fill('M18 56C14 26 30 8 50 8S86 26 82 56C76 42 60 34 52 16C44 34 26 42 18 56Z'),
  },
  beanie: {
    head: 'round',
    eyes: ['lids', 57],
    nose: 'small',
    mouth: ['wave', 80],
    on:
      fill('M16 36C16 14 30 2 50 2S84 14 84 36Z', C2) +
      fill(
        'M10 34C10 30 13 29 17 29L83 27C88 27 90 29 90 33L90 41C90 45 88 46 84 46L16 48C12 48 10 46 10 43Z',
      ),
  },
};
const WHO = Object.keys(PEOPLE);

// Awake, with shut eyes, and glad. Which one shows is set round it by css (--awake, --shut, --glad): what is drawn by
// <use> can't be reached from outside in any other way.
function drawing(p) {
  const [mouth, my, mc] = p.mouth || [],
    [eyes, ey] = p.eyes || [],
    when = (k, d) =>
      d ? `<g style="display:var(--${k},${k === 'awake' ? 'inline' : 'none'})">${d}</g>` : '',
    flat = mc ? line(`M42 ${my}h16`, 4.6, mc) : mouth ? MOUTH[mouth](my) : '',
    face =
      (p.under || '') +
      when('awake', (eyes ? EYES[eyes](ey) : '') + (mc ? '' : flat)) +
      when('shut', (eyes ? SHUT(ey) : '') + (mc ? '' : flat)) +
      when('glad', (eyes ? GLAD(ey) : '') + (mouth ? SMILE(my) : '')) +
      (p.nose ? NOSE[p.nose] : '') +
      (p.face || '');
  // a mouth in a beard is drawn over it
  const inBeard = mc ? when('awake', flat) + when('shut', flat) + when('glad', SMILE(my, mc)) : '';
  const head = fill(HEAD[p.head], C) + face;
  return `${p.behind || ''}${p.small ? `<g transform="translate(50 54) scale(.8) translate(-50 -52)">${head}</g>` : head}${p.on || ''}${inBeard}`;
}
// for the page's <defs> (parts.js)
export const faceDefs = () => WHO.map(k => `<g id="face-${k}">${drawing(PEOPLE[k])}</g>`).join('');

// ---- who looks like what ----
// head and what is worn: yellow, tomato, sky, pink, lilac, paper, orange, mint
const COLOURS = ['#f0bf4c', '#e2603f', '#8cb6e2', '#f0b6c5', '#b6a7e2', '#f5eedf', '#eb9a48', '#a9d9c3'],
  WITH = [1, 2, 0, 2, 0, 1, 2, 1];
// the bots, each in a colour of its own
const BOTS = {
  [BOT.JOE]: ['shades', 1],
  [BOT.SC]: ['cap', 5],
  [BOT.ST]: ['hood', 3],
  [BOT.TURING]: ['specs', 0],
  [BOT.KMETSCH]: ['beard', 2],
  [BOT.DWAN]: ['curls', 7],
};
// the same player always has the same face
export function lookOf(key) {
  const k = String(key),
    bot = BOTS[k];
  if (bot) return bot;
  let h = 2166136261;
  for (const c of k) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return [WHO[h % WHO.length], (h >>> 8) % COLOURS.length];
}
// a place nobody has taken
export const emptyMug = () =>
  `<span class="mug free"><svg viewBox="0 0 100 100" aria-hidden="true"><path d="${HEAD.round}"/></svg></span>`;
// attrs: what makes it a button; extra: drawn with it
export function mugHTML(key, { attrs = '', extra = '', cls = '' } = {}) {
  const [who, i] = lookOf(key),
    tag = attrs ? 'button' : 'span';
  return `<${tag}${attrs ? ' type="button"' : ''} class="mug ${cls}" style="--c:${COLOURS[i]};--c2:${COLOURS[WITH[i]]}"${attrs}>${extra}<svg viewBox="0 0 100 100" aria-hidden="true"><use href="#face-${who}"/></svg></${tag}>`;
}
