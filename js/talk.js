// Table talk: avatars, bot banter, emoji reactions.
import { commit } from './online.js';
import { M, MYDOC, S, myRef, setFLASH, view } from './state.js';
import { later, mySeat } from './table.js';
import { BOT } from './config.js';
import { tr } from './i18n.js';

export const BOT_AV = {
  [BOT.JOE]: '🐯',
  [BOT.SC]: '🐰',
  [BOT.ST]: '🐺',
  [BOT.TURING]: '🧠',
  [BOT.KMETSCH]: '🐻',
  [BOT.DWAN]: '🦈',
};
export const HUMAN_AV = ['🐼', '🐨', '🐸', '🐵', '🐧', '🦁', '🐷', '🐮', '🐔', '🦄', '🐙', '🦉', '🐶', '🐹'];
export function avatarOf(p) {
  if (p.kind === 'bot') return BOT_AV[p.id] || '🤖';
  let h = 0;
  for (const c of String(p.uid)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUMAN_AV[h % HUMAN_AV.length];
}
export const LINES = {
  fold: ['这牌我都不好意思看', '溜了溜了', '你们玩，我看戏', '手气留给下一把', '打扰了', '算你狠'],
  check: ['过～', '我先看看', '让一让', '稳住'],
  call: ['跟就跟，谁怕谁', '我就看一眼', '不信你有', '来都来了', '我是来交朋友的'],
  raise: ['加点料', '你敢跟吗？', '我牌很大（真的）', '今天手热', '不服来战'],
  allin: ['梭哈！', '全部家当都在这了', '不装了，摊牌了', '要么吃肉要么回家', '信我一次'],
  win: ['谢谢老板', '承让承让', '这就是实力', '晚饭有着落了', '运气也是实力'],
  bust: ['我的筹码…', '重来重来', '今天不宜打牌', '我去充个值', '这不科学'],
  reply: ['😂', '🙄', '你别得意', '🐟', '👍', '😏', '就这？', '下把见真章'],
};
// lines that only one bot says (fall back to LINES)
export const PERSONA_LINES = {
  [BOT.TURING]: {
    call: ['赔率够，跟', '防守到位'],
    check: ['过牌也是策略'],
    raise: ['按均衡频率加注', '这个尺度是算出来的'],
    fold: ['不在我的范围里', '这手按策略弃掉'],
    allin: ['全下，期望值为正'],
    win: ['长期来看就是这样', '期望值兑现了'],
    bust: ['方差而已', '样本还不够大'],
  },
  [BOT.JOE]: {
    fold: ['这牌不打', '下一把再来'],
    allin: ['要么不玩，要么玩大的', '全下，来吧'],
    win: ['按计划来', '打的就是这种池子'],
    call: ['跟，看你下一枪'],
    raise: ['加倍！', '翻前就是要加倍', '牌好，下大注', '不让你便宜看牌', '把池子做大'],
  },
  [BOT.SC]: {
    fold: ['其实我能赢'],
    call: ['看看', '先看一张'],
    check: ['看牌'],
    raise: ['加一点点', '小加一手'],
    win: ['我早就看穿你了', '这就是读牌'],
    bust: ['要不是运气，我每把都赢', '这种牌你也跟？'],
  },
  [BOT.KMETSCH]: {
    raise: ['这把是真的', '我有牌'],
    call: ['跟一下', '慢慢来'],
    allin: ['全下', '等你很久了'],
    bluff: ['信我，我有', '这把我认真的', '你敢跟吗？', '我从不诈唬'],
    win: ['我说了我有', '嘿嘿'],
    fold: ['这次算你赢'],
  },
  [BOT.ST]: {
    call: ['先 limp 一下', '我看看', '你在偷吧？跟'],
    check: ['过'],
    raise: ['打大一点', '这个池子我要了'],
    allin: ['全下，开牌吧'],
    win: ['运气好', '大池子就是要赢'],
    bust: ['再来一个买入'],
  },
  [BOT.DWAN]: {
    raise: ['你没那么强', '加注，你怎么办？', '再来一枪'],
    call: ['我觉得你在诈唬', '跟，我不信'],
    allin: ['全下，你敢跟吗？'],
    fold: ['这把让你'],
    win: ['durrrr', '承让'],
    bust: ['下一手再来'],
  },
};
// a bot that always says its line for a given action
export const PERSONA_ALWAYS = { [BOT.SC]: { fold: 1 } };
export const EMOJIS = ['😂', '👍', '😭', '😡', '🤔', '🔥', '🙏', '🤡', '💸', '🐟'];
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
