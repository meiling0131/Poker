// Table talk: the bots' banter and the players' reactions.
import { commit } from './online.js';
import { M, MYDOC, S, myRef, setFLASH, view } from './state.js';
import { later, mySeat } from './table.js';
import { BOT } from './config.js';
import { tr } from './i18n.js';

// Few words each: they are playing, not chatting.
export const LINES = {
  fold: ['不跟', '下一手', '让给你', '算了'],
  check: ['过', '看看', '不急'],
  call: ['跟', '看一眼', '值得一看'],
  raise: ['再加一点', '考虑一下', '涨价了'],
  allin: ['全下', '全在这了', '到你了'],
  win: ['承让', '多谢', '收下了'],
  bust: ['再来', '到此为止', '运气不好'],
  reply: ['😏', '🙄', '👍', '🐟', '嗯', '是吗'],
};
// lines that only one bot says (fall back to LINES)
export const PERSONA_LINES = {
  [BOT.TURING]: {
    call: ['赔率合适', '在防守范围内'],
    check: ['过牌也是策略'],
    raise: ['按频率加注', '尺度算过了'],
    fold: ['不在范围内', '期望值为负'],
    allin: ['期望值为正'],
    win: ['正常发挥', '期望值而已'],
    bust: ['方差而已', '样本太小'],
  },
  [BOT.JOE]: {
    fold: ['这手不打', '等下一手'],
    allin: ['要玩就玩大的', '全下'],
    win: ['按计划', '这才像个底池'],
    call: ['等你下一枪'],
    raise: ['加倍', '底池太小了', '看牌要付钱', '再大一点'],
  },
  [BOT.SC]: {
    fold: ['本来能赢'],
    call: ['看看', '先看一张'],
    check: ['过'],
    raise: ['加一点', '不多'],
    win: ['早看穿了', '这叫读牌'],
    bust: ['输给运气', '这也能跟？'],
  },
  [BOT.KMETSCH]: {
    raise: ['这次是真的', '有牌'],
    call: ['跟', '慢慢来'],
    allin: ['全下', '等很久了'],
    bluff: ['信我', '考虑清楚', '我从不诈唬'],
    win: ['早说过了', '嗯'],
    fold: ['这次让你'],
  },
  [BOT.ST]: {
    call: ['先进来看看', '你在偷'],
    check: ['过'],
    raise: ['打大一点', '这个底池我要了'],
    allin: ['全下，开牌吧'],
    win: ['运气而已', '底池越大越好'],
    bust: ['再买一次'],
  },
  [BOT.DWAN]: {
    raise: ['你没那么强', '怎么办？', '再来一枪'],
    call: ['你在诈唬', '不信'],
    allin: ['敢跟吗？'],
    fold: ['让你一次'],
    win: ['durrrr', '承让'],
    bust: ['下一手'],
  },
};
// a bot that always says its line for a given action
export const PERSONA_ALWAYS = { [BOT.SC]: { fold: 1 } };
// What a player can send. These characters are what goes over the wire; js/ui/faces.js draws them.
export const EMOJIS = ['😂', '😏', '🤔', '🙄', '😡', '😭', '🤡', '👍', '🙏', '🔥', '💸', '🐟'];
export function say(p, t, ms = 3600) {
  p.say = { t: String(t).slice(0, 24), until: Date.now() + ms };
}
export function botSay(p, kind, prob) {
  const L = (PERSONA_LINES[p && p.id] || {})[kind] || LINES[kind];
  const always = !!(PERSONA_ALWAYS[p && p.id] || {})[kind];
  if (!p || p.kind !== 'bot' || S.mode !== 'bots' || !L || (!always && Math.random() > prob)) return;
  const big = kind === 'win' || kind === 'bust' || kind === 'rebuy';
  if (!always && !big && p.say && p.say.until > Date.now()) return;
  // small talk: one bot at a time
  if (!always && !big && S.seats.some(q => q !== p && q.say && q.say.until > Date.now())) return;
  say(p, L[Math.floor(Math.random() * L.length)]);
}
export let EMO_OPEN = false,
  EMO_LAST = 0,
  EMO_N = 0;
export async function sendEmoji(e) {
  const m = mySeat();
  if (m < 0 || !EMOJIS.includes(e) || Date.now() - EMO_LAST < 1500) return;
  EMO_LAST = Date.now();
  EMO_OPEN = false;
  const p = S.seats[m];
  if (M.host) {
    say(p, e);
    commit();
    if (S.mode === 'bots' && Math.random() < 0.45) {
      const pool = S.seats.filter(q => q.kind === 'bot' && q.stack + q.total > 0);
      const b = pool[Math.floor(Math.random() * pool.length)];
      if (b)
        later(
          () => {
            botSay(b, 'reply', 1);
            commit();
          },
          700 + Math.random() * 900,
        );
    }
    return;
  }
  EMO_N = Math.max(EMO_N, Number((MYDOC && MYDOC.emo && MYDOC.emo.n) || 0)) + 1;
  say(p, e);
  view.render(); // shown at once here; the host relays it to everyone else
  try {
    await myRef.update({ emo: { e, n: EMO_N } });
  } catch (err) {
    setFLASH(tr('表情发送失败'));
    view.render();
  }
}
// host: pick up emoji a player sent through their own seat doc
export function syncEmoji(p, d) {
  const n = Number(d && d.emo && d.emo.n) || 0;
  if (!(n > (p.emoN || 0))) return false;
  p.emoN = n;
  if (EMOJIS.includes(d.emo.e)) say(p, d.emo.e);
  return true;
}
export function setEMO_OPEN(v) {
  EMO_OPEN = v;
}
