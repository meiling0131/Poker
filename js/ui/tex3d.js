// Pictures for the 3D table (table3d.js), drawn on canvases: card faces and backs as the HTML cards draw them
// (3-theme.css, 9-depth.css), chips in the table's four colours (0-tokens.css), the walnut of 一楼's table and the
// stone of 二楼's, and the soft shapes for shadows, glows and empty board places.
import { SUITS, rankOf, rankStr, suitOf } from '../cards.js';

export const CW = 256,
  CH = Math.round(CW * 1.4); // a card, 1 : 1.4 like the HTML ones; k: one CSS pixel of a 50px card
const K = CW / 50;
const BODY =
  '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}
// a rounded rectangle's path
export function rrect(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
// a seeded random number generator, so the wood and the stone look the same every time
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// card c face up: the rank over the suit, in the middle, red or black ink on cream paper
export function cardFace(c) {
  const cv = canvas(CW, CH),
    g = cv.getContext('2d'),
    s = suitOf(c),
    ink = s === 1 || s === 2 ? '#b52b39' : '#212923';
  const paper = g.createLinearGradient(0, 0, CW * 0.32, CH);
  paper.addColorStop(0, '#fffdf8');
  paper.addColorStop(0.52, '#f7f2e7');
  paper.addColorStop(1, '#ece4d3');
  rrect(g, 0, 0, CW, CH, CW * 0.12);
  g.fillStyle = paper;
  g.fill();
  g.lineWidth = 1.5 * K;
  g.strokeStyle = '#fffaf0';
  rrect(g, 0.75 * K, 0.75 * K, CW - 1.5 * K, CH - 1.5 * K, CW * 0.12 - K);
  g.stroke();
  g.fillStyle = ink;
  g.strokeStyle = ink;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // as .card.faceup: the rank at .48 of the width, the suit at .40, .06 apart, the pair centred
  const r = CW * 0.48,
    su = CW * 0.4,
    top = (CH - (r + CW * 0.06 + su)) / 2,
    rank = rankStr(rankOf(c));
  g.font = `900 ${Math.round(r)}px Georgia,"Times New Roman",serif`;
  try {
    g.letterSpacing = `${(-0.025 * r).toFixed(1)}px`;
  } catch (e) {}
  g.lineWidth = 0.35 * K * 2;
  g.lineJoin = 'round';
  g.strokeText(rank, CW / 2, top + r * 0.53);
  g.fillText(rank, CW / 2, top + r * 0.53);
  try {
    g.letterSpacing = '0px';
  } catch (e) {}
  g.font = `${Math.round(su)}px ${BODY}`;
  g.fillText(SUITS[s], CW / 2, top + r + CW * 0.06 + su * 0.52);
  return cv;
}
// the back: a white border, blue with a fine crosshatch and a soft light, a thin inner frame and a diamond
export function cardBack() {
  const cv = canvas(CW, CH),
    g = cv.getContext('2d'),
    b = 2 * K,
    R = CW * 0.12;
  rrect(g, 0, 0, CW, CH, R);
  g.fillStyle = '#f0ebdf';
  g.fill();
  g.save();
  rrect(g, b, b, CW - 2 * b, CH - 2 * b, R - b);
  g.clip();
  const blue = g.createLinearGradient(0, 0, CW * 0.36, CH);
  blue.addColorStop(0, '#3d5c7c');
  blue.addColorStop(1, '#243a52');
  g.fillStyle = blue;
  g.fillRect(0, 0, CW, CH);
  g.strokeStyle = 'rgba(255,255,255,.075)';
  g.lineWidth = 1.5 * K;
  for (let d = -CH; d < CW + CH; d += 6 * K) {
    g.beginPath();
    g.moveTo(d, 0);
    g.lineTo(d + CH, CH);
    g.stroke();
    g.beginPath();
    g.moveTo(d, 0);
    g.lineTo(d - CH, CH);
    g.stroke();
  }
  const light = g.createRadialGradient(CW / 2, CH * 0.3, 0, CW / 2, CH * 0.3, CW * 0.75);
  light.addColorStop(0, 'rgba(255,255,255,.12)');
  light.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = light;
  g.fillRect(0, 0, CW, CH);
  g.restore();
  g.strokeStyle = 'rgba(237,232,218,.4)';
  g.lineWidth = K;
  rrect(g, b + 3 * K, b + 3 * K, CW - 2 * b - 6 * K, CH - 2 * b - 6 * K, 2 * K);
  g.stroke();
  g.fillStyle = '#f0ebdf';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `500 ${Math.round(CW * 0.52)}px Georgia,serif`;
  g.fillText('◇', CW / 2, CH / 2);
  return cv;
}
// the cream of a card's edge
export const CARD_EDGE = '#e6decb';

// chips: [face colour, edge colour] by value (0-tokens.css)
export const CHIP = {
  1: ['#ece6d8', '#2f63a8'],
  5: ['#b8232f', '#f3ece0'],
  10: ['#1f4f9c', '#f3ece0'],
  25: ['#1f7a45', '#f3ece0'],
};
// the top of a chip: sixteen edge spots round the rim, a plain middle with a thin ring (as .chip-d)
export function chipTop(d) {
  const n = 128,
    cv = canvas(n, n),
    g = cv.getContext('2d'),
    [c, e] = CHIP[d],
    r = n / 2;
  for (let k = 0; k < 16; k++) {
    g.beginPath();
    g.moveTo(r, r);
    g.arc(r, r, r, (k * Math.PI) / 8, ((k + 1) * Math.PI) / 8);
    g.closePath();
    g.fillStyle = k % 2 ? e : c;
    g.fill();
  }
  const ri = r * 0.64;
  g.beginPath();
  g.arc(r, r, ri, 0, Math.PI * 2);
  g.fillStyle = c;
  g.fill();
  g.lineWidth = n * 0.022;
  g.strokeStyle = e;
  g.beginPath();
  g.arc(r, r, ri - n * 0.02, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = n * 0.012;
  g.strokeStyle = 'rgba(255,255,255,.28)';
  g.beginPath();
  g.arc(r, r, ri - n * 0.05, 0, Math.PI * 2);
  g.stroke();
  const shade = g.createRadialGradient(r, r, r * 0.6, r, r, r);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,.18)');
  g.fillStyle = shade;
  g.beginPath();
  g.arc(r, r, r, 0, Math.PI * 2);
  g.fill();
  return cv;
}
// its side: the same sixteen spots going round
export function chipSide(d) {
  const cv = canvas(256, 16),
    g = cv.getContext('2d'),
    [c, e] = CHIP[d];
  for (let k = 0; k < 16; k++) {
    g.fillStyle = k % 2 ? e : c;
    g.fillRect(k * 16, 0, 16, 16);
  }
  g.fillStyle = 'rgba(0,0,0,.12)';
  g.fillRect(0, 0, 256, 2);
  g.fillRect(0, 14, 256, 2);
  return cv;
}

// 一楼: walnut, the grain running along the table's long side: across (a wide table) or up it (tall, on a phone)
export function walnut(tall) {
  const flat = grain();
  if (!tall) return flat;
  const cv = canvas(flat.height, flat.width),
    g = cv.getContext('2d');
  g.translate(cv.width, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(flat, 0, 0);
  return cv;
}
function grain() {
  const w = 2048,
    h = 1024,
    cv = canvas(w, h),
    g = cv.getContext('2d'),
    rnd = rng(11);
  const base = g.createLinearGradient(0, 0, w, h * 0.45);
  [
    [0, '#a9673d'],
    [0.35, '#8f532f'],
    [0.55, '#b07040'],
    [0.8, '#8a4e2b'],
    [1, '#9b5c34'],
  ].forEach(([o, c]) => base.addColorStop(o, c));
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  // planks' worth of long grain: dark and light lines, wavering
  for (let k = 0; k < 900; k++) {
    const y0 = rnd() * h,
      a = 0.04 + rnd() * 0.12,
      dark = rnd() < 0.65,
      lw = 0.6 + rnd() * 2.8,
      amp = 1.5 + rnd() * 9,
      f = ((0.6 + rnd() * 2.2) * Math.PI * 2) / w,
      ph = rnd() * 6.28;
    g.strokeStyle = dark ? `rgba(52,20,5,${a.toFixed(3)})` : `rgba(255,222,180,${(a * 0.45).toFixed(3)})`;
    g.lineWidth = lw;
    g.beginPath();
    for (let x = -16; x <= w + 16; x += 16) {
      const y = y0 + Math.sin(x * f + ph) * amp + Math.sin(x * f * 2.9 + ph * 1.7) * amp * 0.3;
      if (x < 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
  // a few darker figures in the grain
  for (let k = 0; k < 14; k++) {
    const x = rnd() * w,
      y = rnd() * h,
      rx = 60 + rnd() * 220,
      ry = 6 + rnd() * 18;
    const fig = g.createRadialGradient(x, y, 0, x, y, rx);
    fig.addColorStop(0, 'rgba(60,26,8,.16)');
    fig.addColorStop(1, 'rgba(60,26,8,0)');
    g.save();
    g.translate(x, y);
    g.scale(1, ry / rx);
    g.translate(-x, -y);
    g.fillStyle = fig;
    g.beginPath();
    g.arc(x, y, rx, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
  // Inset felt on the walnut top. Rotate the complete texture for portrait tables.
  g.fillStyle = '#24130db0';
  g.fillRect(0, 0, w, h);
  rrect(g, 28, 28, w - 56, h - 56, 108);
  g.strokeStyle = '#b38c51';
  g.lineWidth = 6;
  g.stroke();
  g.clip();
  g.scale(2, 1);
  const felt = g.createRadialGradient(512, 495, 0, 512, 512, 650);
  felt.addColorStop(0, '#176953');
  felt.addColorStop(0.65, '#0e503f');
  felt.addColorStop(1, '#052e28');
  g.fillStyle = felt;
  g.fillRect(0, 0, 1024, h);
  g.resetTransform();
  g.fillStyle = '#ffffff0c';
  for (let i = 0; i < 85000; i++) g.fillRect(rnd() * w, rnd() * h, 2, 1);
  rrect(g, 78, 78, w - 156, h - 156, 94);
  g.strokeStyle = '#f6d99c55';
  g.lineWidth = 2;
  g.stroke();
  return cv;
}
// 二楼: dark stone, finely speckled
export function stone() {
  const w = 1024,
    h = 1024,
    cv = canvas(w, h),
    g = cv.getContext('2d'),
    rnd = rng(5);
  const base = g.createRadialGradient(w / 2, h * 0.42, 0, w / 2, h * 0.42, w * 0.75);
  base.addColorStop(0, '#3d4147');
  base.addColorStop(0.6, '#2e3136');
  base.addColorStop(1, '#25282c');
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  for (let k = 0; k < 26000; k++) {
    const x = rnd() * w,
      y = rnd() * h,
      r = 0.4 + rnd() * 1.3,
      l = rnd() < 0.5;
    g.fillStyle = l
      ? `rgba(255,255,255,${(0.02 + rnd() * 0.07).toFixed(3)})`
      : `rgba(0,0,0,${(0.04 + rnd() * 0.1).toFixed(3)})`;
    g.fillRect(x, y, r, r);
  }
  for (let k = 0; k < 40; k++) {
    const x = rnd() * w,
      y = rnd() * h,
      len = 40 + rnd() * 180,
      a = rnd() * Math.PI;
    g.strokeStyle = `rgba(255,255,255,${(0.015 + rnd() * 0.03).toFixed(3)})`;
    g.lineWidth = 0.6 + rnd();
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(
      x + Math.cos(a) * len * 0.5 + rnd() * 20,
      y + Math.sin(a) * len * 0.5 + rnd() * 20,
      x + Math.cos(a) * len,
      y + Math.sin(a) * len,
    );
    g.stroke();
  }
  return cv;
}
// a soft dark blot (the table's shadow on the floor)
export function blot() {
  const n = 256,
    cv = canvas(n, n),
    g = cv.getContext('2d'),
    s = g.createRadialGradient(n / 2, n / 2, n * 0.18, n / 2, n / 2, n / 2);
  s.addColorStop(0, 'rgba(0,0,0,.62)');
  s.addColorStop(0.6, 'rgba(0,0,0,.32)');
  s.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = s;
  g.fillRect(0, 0, n, n);
  return cv;
}
// a warm glow round a card (the winning five)
export function glow() {
  const w = 160,
    h = Math.round(w * 1.4 * 1.0),
    pad = 26,
    cv = canvas(w + 2 * pad, h + 2 * pad),
    g = cv.getContext('2d');
  g.shadowColor = 'rgba(240,214,150,.95)';
  g.shadowBlur = 22;
  g.strokeStyle = 'rgba(240,214,150,.9)';
  g.lineWidth = 6;
  rrect(g, pad, pad, w, h, w * 0.12);
  g.stroke();
  g.shadowBlur = 0;
  return cv;
}
// an empty place on the board
export function slot() {
  const w = CW / 2,
    h = CH / 2,
    cv = canvas(w, h),
    g = cv.getContext('2d');
  rrect(g, 2, 2, w - 4, h - 4, w * 0.12);
  g.fillStyle = 'rgba(0,0,0,.12)';
  g.fill();
  g.lineWidth = 2.5;
  g.strokeStyle = 'rgba(255,232,196,.22)';
  g.stroke();
  return cv;
}
