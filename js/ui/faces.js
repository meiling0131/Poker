// The players' pictures: poker faces. One cut shape for the head, another for what is on it, a few strokes of ink, flat
// colour and nothing else. During a hand nobody shows a thing; who has folded shuts their eyes, and only who wins smiles.
// What a player feels like showing they send: their own face in a mood, or one of a few things.
import { BOT } from '../config.js';
import { N_ } from '../i18n.js';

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
  RED = '#c93a2b',
  THROAT = '#6b1f19',
  TEAR = '#4f94d4';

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
  long: 'M30 13 70 12C79 14 84 23 84 35L82 62C79 79 68 92 51 93C34 92 22 79 19 62L16 35C16 23 21 14 30 13Z',
};
const both = f => f(36) + f(64);
const EYES = {
  dots: y => both(x => dot(x, y, 3.9, 5.2)),
  small: y => both(x => dot(x, y, 3.7)),
  lids: y => both(x => line(`M${x - 8} ${y}h16`, 4.4) + fill(`M${x - 4.5} ${y}a4.6 6 0 0 0 9.2 0z`)),
  wide: y => both(x => dot(x, y, 8.4, 8.4, WHITE) + dot(x + 1.5, y, 4.1)),
};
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
// What a face can do. eyes: at what height; brows: it has some, so the face's own stay away; mouth: at what height and
// in which ink; tears: from the eyes down, under anything worn; over: on top of everything. What is left out stays as it
// is when the face shows nothing.
const drop = (x, y) =>
    fill(
      `M${x} ${y}C${x - 3} ${y + 6} ${x - 6} ${y + 9} ${x - 6} ${y + 13}a6 6 0 0 0 12 0C${x + 6} ${y + 9} ${x + 3} ${y + 6} ${x} ${y}Z`,
      TEAR,
    ),
  shape = (d, c, w = 4) =>
    `<path d="${d}" style="fill:${c};stroke:${INK};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"/>`;
const MOODS = {
  awake: {},
  shut: { eyes: y => both(x => line(`M${x - 6.5} ${y - 1}q6.5 5.5 13 0`, 4.4)) },
  glad: {
    eyes: y => both(x => line(`M${x - 6.5} ${y + 2}q6.5 -8 13 0`, 4.4)),
    mouth: (y, ink) => line(`M37 ${y - 4}q13 13 26 0`, 4.6, ink),
  },
  laugh: {
    eyes: y => line(`M28 ${y - 6} 42 ${y} 28 ${y + 6}M72 ${y - 6} 58 ${y} 72 ${y + 6}`),
    mouth: y =>
      fill(`M32 ${y - 11}H68C69 ${y + 3} 61 ${y + 11} 50 ${y + 11}S31 ${y + 3} 32 ${y - 11}Z`, THROAT) +
      fill(`M34 ${y - 11}H66L64.6 ${y - 5.5}H35.4Z`, WHITE) +
      fill(`M39 ${y + 6}C42 ${y - 1} 58 ${y - 1} 61 ${y + 6}C56 ${y + 12} 44 ${y + 12} 39 ${y + 6}Z`, RED),
    over: y => drop(17, y + 1) + drop(83, y + 1),
  },
  cry: {
    eyes: y => both(x => line(`M${x - 8} ${y - 1}h16`)),
    tears: y => both(x => line(`M${x} ${y + 4}V${y + 34}`, 8.6, TEAR)),
    mouth: y =>
      fill(
        `M39 ${y + 8}C38 ${y - 4} 42 ${y - 9} 50 ${y - 9}S62 ${y - 4} 61 ${y + 8}C56 ${y + 5} 44 ${y + 5} 39 ${y + 8}Z`,
        THROAT,
      ),
  },
  angry: {
    brows: true,
    eyes: y =>
      line(`M27 ${y - 14} 44 ${y - 7}M73 ${y - 14} 56 ${y - 7}`, 5.4) + both(x => dot(x, y + 1.5, 4.2)),
    mouth: y =>
      shape(
        `M36 ${y - 7}H64C68 ${y - 7} 68 ${y + 7} 64 ${y + 7}H36C32 ${y + 7} 32 ${y - 7} 36 ${y - 7}ZM42 ${y - 6}V${y + 6}M50 ${y - 6}V${y + 6}M58 ${y - 6}V${y + 6}`,
        WHITE,
        3.2,
      ),
  },
  think: {
    brows: true,
    eyes: y => both(x => dot(x + 3, y - 3, 4.2, 5)) + line(`M26 ${y - 13}q8 -5 17 -1M58 ${y - 10}h15`, 4.8),
    mouth: (y, ink) => line(`M47 ${y - 2}q8 -4 14 1`, 4.6, ink),
    // a hand at the chin
    over: () =>
      shape(
        'M22 103C15 92 17 80 27 78C31 77 33 80 32 85L31 88 52 81C58 79 61 87 55 90L45 94C52 95 52 103 45 105Z',
        C,
      ),
  },
  smirk: {
    brows: true,
    eyes: y =>
      both(x => line(`M${x - 8} ${y - 1}h16`, 4.4) + fill(`M${x - 1} ${y - 1}a4.6 6 0 0 0 9.2 0z`)) +
      line(`M56 ${y - 12}q9 -6 18 0`, 5),
    mouth: (y, ink) => line(`M38 ${y + 1}q15 5 25 -8`, 4.6, ink),
  },
  roll: {
    eyes: y =>
      both(
        x =>
          shape(`M${x - 8.5} ${y}a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0 -17 0Z`, WHITE, 3) +
          dot(x + 1, y - 4, 3.8),
      ),
    mouth: (y, ink) => line(`M41 ${y + 2}q9 -5 18 0`, 4.6, ink),
  },
  clown: {
    eyes: y => both(x => line(`M${x} ${y - 12}v24`, 4, TEAR) + dot(x, y, 4.4, 5.4)),
    mouth: y =>
      fill(
        `M27 ${y - 10}C34 ${y - 5} 66 ${y - 5} 73 ${y - 10}C73 ${y + 4} 63 ${y + 12} 50 ${y + 12}S27 ${y + 4} 27 ${y - 10}Z`,
        WHITE,
      ) + line(`M34 ${y - 2}C40 ${y + 7} 60 ${y + 7} 66 ${y - 2}`, 4.6, RED),
    over: y => dot(50, y + 11, 9.5, 9, '#b4281b'),
  },
};

// Who there is. eyes and mouth: which, and how high; brows; on: over the head; behind: under it; face: drawn on it.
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
    brows: line('M28 40C32 37 37 37 41 39M59 39C63 37 68 37 72 40', 4),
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
    brows: line('M27 36 43 37M57 37 73 36', 5),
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
// what a player can choose from
export const WHO = Object.keys(PEOPLE);

// ---- Turing ----
// Half a man and half a machine, and nobody else looks like that. Where the halves meet is a face seen from the side.
// The machine's eye is a cog. Its teeth are drawn with the page and not from its <defs>, because they turn while he is
// thinking (css/pieces.css); its middle goes dark when he has folded.
const EYE = [66.5, 53],
  tooth = a =>
    [-2.6, -11, -1.7, -16.2, 1.7, -16.2, 2.6, -11]
      .map((v, k, at) => {
        const [x, y] = k % 2 ? [at[k - 1], v] : [v, at[k + 1]];
        return k % 2
          ? EYE[1] + x * Math.sin(a) + y * Math.cos(a)
          : EYE[0] + x * Math.cos(a) - y * Math.sin(a);
      })
      .map(v => v.toFixed(1))
      .join(' '),
  TEETH = `<g class="cog">${shape(
    Array.from({ length: 8 }, (_, i) => `M${tooth((i * Math.PI) / 4)}Z`).join(''),
    INK,
    1.6,
  )}</g>`;
PEOPLE.turing = {
  head: 'long',
  under: fill(
    'M55 11.4 70 11.4C79.5 13.4 84.6 22.8 84.6 35L82.6 62.1C79.5 79.5 68.3 92.6 51 93.6C49 91 48 88 49 85C47 84 45 82 47 79C45 78 44 75 46 72.5C47 71 47 70 46 68.5L39.5 67C38 66 38.5 64.5 39.5 63C44 56 49 50 50.5 43C52 33 52 22 55 11.4Z',
    C2,
  ),
  eyes: ['dots', 54],
  brows: line('M25 43.5C30 38.5 38 38.5 44 42.5', 6),
  mouth: ['flat', 80],
  face: `${dot(...EYE, 12)}${dot(...EYE, 7.8, 7.8, WHITE)}${dot(...EYE, 3.9)}<g style="display:var(--shut,none)">${dot(...EYE, 7.8)}</g>`,
  // hair with a parting in it
  on:
    fill(
      'M13.5 48C5 27 12 8 31 5.5C45 -3 65 -3.5 78 5C91 13 93 30 87 48C85 39 81 32 75 27.5C60 30 46 28 35 21.5C25 25 17.5 34 13.5 48Z',
    ) + fill('M39 1.5 43.5 -.5 36.5 22.4 33.5 20.8Z', C),
};
// Where there are only the two of you he sits across the table from the chest up: a jacket, a tie of punched tape, and
// both hands on his cards. Drawn round the same box as his head, which goes on top.
const COAT = 'var(--coat)',
  mirror = d => `<g transform="translate(100 0) scale(-1 1)">${d}</g>`,
  HAND = c =>
    fill('M-24 172C-23 163 -20 156 -14 152L1 164 -3 172Z', COAT) +
    fill('M-13 151 -5 145 6 163 -1 169Z', WHITE) +
    fill(
      'M-1 158C0 147 8 141 17 141C22 141 23 146 19 148L14 149.5 22 149C27 149 27 155 23 156L22 156C27 157 26 163 22 163L20 163.5C23 165 21 170 17 170L9 171C2 169 -2 165 -1 158Z',
      c,
    ) +
    line('M14 149.5 9 151M22 156H12M20 163.5H12', 2.4),
  BODY =
    fill('M-24 172C-25 141 -16 123 5 115L37 104H63L95 115C116 123 125 141 124 172Z', COAT) +
    fill('M33 105H67L71 118 61 172H39L29 118Z', '#e9dfc9') +
    fill('M37 76H63L66 106 50 121 34 106Z', C) +
    fill('M50 76H63L66 106 50 121Z', C2) +
    fill('M45 119H55L58.5 129 57.5 172H42.5L41.5 129Z') +
    line(
      'M46.4 134v.01M53.6 134v.01M53.6 142v.01M46.4 150v.01M46.4 158v.01M53.6 158v.01M53.6 166v.01',
      4,
      WHITE,
    ) +
    fill('M34 98 50 120 40 132 24 108ZM66 98 50 120 60 132 76 108Z', WHITE) +
    line('M26 110 20 130 30 135 40 171M74 110 80 130 70 135 60 171', 2.8, 'var(--lapel)');
export const turingDefs = () =>
  `<g id="turing-body">${BODY}</g><g id="turing-hands">${HAND(C)}${mirror(HAND(C2))}</g>`;

// All of its moods in one drawing. Which one shows is set round it by css (--awake, --shut, --glad …): what is drawn by
// <use> can't be reached from outside in any other way.
function drawing(p) {
  const [eyes, e = 53] = p.eyes || [],
    [mouth, m = 85, ink] = p.mouth || [],
    each = f =>
      Object.entries(MOODS)
        .map(([k, mood]) => [k, f(mood)])
        .map(([k, d]) =>
          d ? `<g style="display:var(--${k},${k === 'awake' ? 'inline' : 'none'})">${d}</g>` : '',
        )
        .join(''),
    // a mouth in a beard is drawn over it
    says = mood =>
      mood.mouth ? mood.mouth(m, ink) : ink ? line(`M42 ${m}h16`, 4.6, ink) : mouth ? MOUTH[mouth](m) : '',
    near = d => (p.small && d ? `<g transform="translate(50 54) scale(.8) translate(-50 -52)">${d}</g>` : d);
  const head =
    fill(HEAD[p.head], C) +
    (p.under || '') +
    each(
      mood =>
        (mood.tears ? mood.tears(e) : '') +
        (eyes ? (mood.eyes || EYES[eyes])(e) : '') +
        (mood.brows ? '' : p.brows || '') +
        (ink ? '' : says(mood)),
    ) +
    (p.nose ? NOSE[p.nose] : '') +
    (p.face || '');
  return `${p.behind || ''}${near(head)}${p.on || ''}${near(each(mood => (ink ? says(mood) : '') + (mood.over ? mood.over(e) : '')))}`;
}
// ---- things to send ----
// hands in the sender's own colours
const THINGS = {
  thumb:
    fill('M6 52 27 49 31 91 10 94Z', C2) +
    fill(
      'M31 50C42 44 47 33 48 17C49 5 66 5 67 19C68 30 66 37 64 44H83C94 44 95 57 86 58.5C95 60 94 71 85 71.5C92 73.5 90 84 82 84C86 87 83 95 75 95H49C42 95 37 93 33 89Z',
      C,
    ) +
    line('M68 58.5H86M68 71.5H85M67 84H82M33 60C43 58 50 53 54 45', 4),
  pray:
    fill('M17 76 40 66 47 100H17Z', C2) +
    fill('M83 76 60 66 53 100H83Z', C2) +
    fill(
      'M50 9C43 2 36 8 36 17L33 43C25 52 19 60 17 73L37 91C43 86 47 82 50 77C53 82 57 86 63 91L83 73C81 60 75 52 67 43L64 17C64 8 57 2 50 9Z',
      C,
    ) +
    line('M50 14V72M37 50C39 58 41 62 44 65M63 50C61 58 59 62 56 65', 4),
  fire:
    fill(
      'M52 3C55 20 77 31 82 55C86 80 69 96 50 96S13 81 18 56C20 45 27 40 31 30C36 36 38 41 41 45C40 30 43 15 52 3Z',
      '#e2603f',
    ) +
    fill(
      'M52 45C55 55 67 61 66 76C65 88 58 93 50 93S34 88 35 75C36 67 41 64 43 58C46 61 47 63 48 65C48 58 49 51 52 45Z',
      '#f0bf4c',
    ),
  gone:
    fill(
      'M31 55C22 33 9 25 1 30C2 34 4 36 7 38C3 39 3 43 5 46C8 47 10 47 13 47C10 50 11 54 14 57C19 61 26 62 33 61Z',
      WHITE,
    ) +
    fill(
      'M69 55C78 33 91 25 99 30C98 34 96 36 93 38C97 39 97 43 95 46C92 47 90 47 87 47C90 50 89 54 86 57C81 61 74 62 67 61Z',
      WHITE,
    ) +
    dot(50, 58, 26, 26, '#e2603f') +
    `<circle cx="50" cy="58" r="21.5" style="fill:none;stroke:${WHITE};stroke-width:9;stroke-dasharray:9 13.5"/>` +
    dot(50, 58, 13.5, 13.5, WHITE) +
    line('M45 56.5v.01M55 56.5v.01', 5) +
    line('M45 64q5 -5 10 0', 3.4),
  fish:
    fill('M65 52 96 28C90 42 90 62 96 76Z', '#4f7fb8') +
    fill('M38 33C46 18 60 18 66 24L62 40Z', '#4f7fb8') +
    fill('M4 53C16 30 48 22 74 52C48 82 16 76 4 53Z', '#8cb6e2') +
    dot(25, 47, 8.4, 8.4, WHITE) +
    dot(26.5, 47, 4.1) +
    line('M10 60q7 1 11 6M45 38q9 14 0 29M57 43q6 10 0 19', 4),
};
// the squid of the squid game: nobody can read its face either
const PINK = '#ec8f78';
export const squidDef = () =>
  `<g id="squid">${
    line(
      'M36 64C35 76 28 78 24 92M45 68C45 80 40 84 38 97M55 68C55 80 60 84 62 97M64 64C65 76 72 78 76 92',
      8.5,
      PINK,
    ) +
    fill(
      'M49 3C60 8 78 22 84 38C78 43 72 43 67 41L69 60C69 69 61 73 50 73S31 69 31 60L33 41C28 43 22 43 16 38C22 21 38 8 49 3Z',
      PINK,
    ) +
    both(x => dot(50 + (x - 50) * 0.57, 56, 4.4, 5.6)) +
    line('M46 65h8', 3.6)
  }</g>`;
// n of them side by side
export const squids = (n = 1) =>
  '<svg class="squid" viewBox="0 0 100 100" aria-hidden="true"><use href="#squid"/></svg>'.repeat(n);
// what goes over the wire → what it looks like, and what it is called (talk.js has the list)
export const REACTS = {
  '😂': { mood: 'laugh', name: N_('大笑') },
  '😭': { mood: 'cry', name: N_('大哭') },
  '😡': { mood: 'angry', name: N_('生气') },
  '🤔': { mood: 'think', name: N_('想一想') },
  '😏': { mood: 'smirk', name: N_('得意') },
  '🙄': { mood: 'roll', name: N_('翻白眼') },
  '🤡': { mood: 'clown', name: N_('小丑') },
  '👍': { thing: 'thumb', name: N_('赞') },
  '🙏': { thing: 'pray', name: N_('拜托') },
  '🔥': { thing: 'fire', name: N_('火') },
  '💸': { thing: 'gone', name: N_('筹码飞了') },
  '🐟': { thing: 'fish', name: N_('鱼') },
};

// for the page's <defs> (parts.js)
export const faceDefs = () =>
  Object.entries(PEOPLE)
    .map(([k, p]) => `<g id="face-${k}">${drawing(p)}</g>`)
    .join('');
export const thingDefs = () =>
  Object.entries(THINGS)
    .map(([k, d]) => `<g id="do-${k}">${d}</g>`)
    .join('');

// ---- who looks like what ----
// head and what is worn: yellow, tomato, sky, pink, lilac, paper, orange, mint
export const COLOURS = [
    '#f0bf4c',
    '#e2603f',
    '#8cb6e2',
    '#f0b6c5',
    '#b6a7e2',
    '#f5eedf',
    '#eb9a48',
    '#a9d9c3',
  ],
  WITH = [1, 2, 0, 2, 0, 1, 2, 1];
// the bots, each in a colour of its own (and Turing in two)
const BOTS = {
  [BOT.JOE]: ['shades', 1],
  [BOT.SC]: ['cap', 5],
  [BOT.ST]: ['hood', 3],
  [BOT.TURING]: ['turing', 0, 2],
  [BOT.KMETSCH]: ['beard', 2],
  [BOT.DWAN]: ['curls', 7],
};
// A face a player chose is written as its head and the number of its colour: hat3. Where to look it up, main.js says:
// f(player) is what they chose, or the player themself.
let chosen = k => k;
export const facesFrom = f => {
  chosen = f;
};
const LOOK = /^([a-z]+)([0-7])$/;
// A face for a bot, a player, or one by its name. Who has chosen none always gets the same one.
export function lookOf(key) {
  const k = String(chosen(String(key))),
    [, who, i] = LOOK.exec(k) || [];
  if (BOTS[k]) return BOTS[k];
  if (WHO.includes(who)) return [who, Number(i)];
  let h = 2166136261;
  for (const c of k) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  return [WHO[h % WHO.length], (h >>> 8) % COLOURS.length];
}
const mug = (drawn, cls, attrs, style = '') => {
  const tag = attrs ? 'button' : 'span';
  return `<${tag}${attrs ? ' type="button"' : ''} class="mug ${cls}"${style}${attrs}><svg viewBox="0 0 100 100" aria-hidden="true">${drawn}</svg></${tag}>`;
};
// a place nobody has taken; as a button, one to be filled
export const emptyMug = (attrs = '') =>
  mug(`<path d="${HEAD.round}"/>${attrs ? '<path class="add" d="M50 39V63M38 51H62"/>' : ''}`, 'free', attrs);
const colours = key => {
  const [, i, j = WITH[i]] = lookOf(key);
  return `--c:${COLOURS[i]};--c2:${COLOURS[j]}`;
};
// Turing's hands, for in front of his cards; without any they are out of sight.
export const handsHTML = holds =>
  `<svg class="hands" viewBox="0 0 100 100" style="${colours(BOT.TURING)}" aria-hidden="true">${holds ? '<use href="#turing-hands"/>' : ''}</svg>`;
// attrs: what makes it a button; sends: what they are sending (REACTS). A mood shows on their face, a thing is drawn
// instead of it. body: with this under the head.
export function mugHTML(key, { attrs = '', cls = '', sends = '', body = '' } = {}) {
  const [who] = lookOf(key),
    { mood, thing } = REACTS[sends] || {},
    shows = mood ? `;--awake:none;--shut:none;--glad:none;--${mood}:inline` : '';
  return mug(
    `${body && `<use href="#${body}"/>`}<use href="#${thing ? `do-${thing}` : `face-${who}`}"/>${who === 'turing' && !thing ? TEETH : ''}`,
    cls,
    attrs,
    ` style="${colours(key)}${shows}"`,
  );
}
