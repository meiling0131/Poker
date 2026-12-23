// A player's seat doc: their name and face, whether they are at the table, their next action, their emoji and their
// counters. The browser writes its own (js/online.js, js/actions.js); this is everything it may write. Whatever else a
// message carries is dropped before it reaches the table, which is stored and sent to everyone in the room.
import { KINDS } from '../js/chips.js';
import { EMOJIS } from '../js/talk.js';

const NAME_MAX = 16;
const FACE = /^[a-z]{2,8}[0-7]$/; // a head and its colour (js/ui/faces.js)
const ACTS = new Set(['fold', 'check', 'call', 'raise']);
const whole = v => {
  const n = Math.floor(Number(v));
  return n > 0 ? Math.min(n, 1e9) : 0;
};

function action(a) {
  if (!a || typeof a !== 'object') return null;
  const at = { turn: whole(a.turn), hand: whole(a.hand) };
  if (a.type === 'rit') return { type: 'rit', n: Number(a.n) === 2 ? 2 : 1, ...at };
  if (a.type === 'str') return { type: 'str', n: Number(a.n) === 1 ? 1 : 0, ...at };
  if (!ACTS.has(a.type)) return null;
  const c = a.chips && typeof a.chips === 'object' ? a.chips : null;
  return {
    type: a.type,
    to: whole(a.to),
    chips: c && Object.fromEntries(KINDS.map(d => [d, whole(c[d])]).filter(([, n]) => n)),
    ...at,
  };
}

// null when the message is not a seat doc at all
export function seatWrite(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const out = {};
  if (typeof d.name === 'string') out.name = d.name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (typeof d.face === 'string') out.face = FACE.test(d.face) ? d.face : '';
  if ('join' in d) out.join = !!d.join;
  if ('act' in d) out.act = action(d.act);
  if ('emo' in d) {
    const e = d.emo || {};
    out.emo = { e: EMOJIS.includes(e.e) ? e.e : '', n: whole(e.n) };
  }
  for (const k of ['buyN', 'cashN', 'tidyN']) if (k in d) out[k] = whole(d[k]);
  return out;
}
