// Online play: the Verve server deals (see server/ and net.js). This file is shared by both ends:
// in the browser it follows the table and writes your seat doc; on the server (M.host) it applies
// everyone's seat docs to the table, plus the owner's approvals and removals.
import { randInt } from './cards.js';
import { tidyChips } from './chips.js';
import { BETTING, BUY } from './config.js';
import { serverMoney } from './net.js';
import {
  applySeatChanges,
  checkRemoteAct,
  checkStraddle,
  checkVotes,
  maybeStart,
  releaseLeaver,
} from './engine.js';
import {
  M,
  MYDOC,
  MYHOLE,
  S,
  SEATDOCS,
  SESSION,
  SUBMITTED,
  UNSUBS,
  myRef,
  setFLASH,
  setMYDOC,
  setMYHOLE,
  setS,
  setSEATDOCS,
  setSUBMITTED,
  setmyRef,
  settableRef,
  tableRef,
  view,
} from './state.js';
import { applyMoney, handLive, isKicked, log, who } from './table.js';
import { syncEmoji } from './talk.js';
import { tr } from './i18n.js';

export function syncDoc(p) {
  // pull cumulative buy/cash counters from the player's own seat doc
  const d = SEATDOCS[p.uid];
  if (!d) return false;
  if (d.paid) {
    // on the server, while they waited for this seat (server/room.js); it takes no counters from anybody
    p.moneyWait = (p.moneyWait || 0) + d.paid;
    d.paid = 0;
    applyMoney(p);
    return true;
  }
  const nb = Math.max(0, Math.min(50, (Number(d.buyN) || 0) - p.seenB)),
    nc = Math.max(0, Math.min(50, (Number(d.cashN) || 0) - p.seenC));
  const nt = (Number(d.tidyN) || 0) - (p.seenT || 0);
  if (nt > 0) {
    p.seenT = Number(d.tidyN);
    tidyChips(p);
    if (!nb && !nc) return true;
  }
  if (!nb && !nc) return false;
  // 联机：入座时的第一手自动生效，之后每次买入都要房主同意（房主自己除外）
  let ok = nb;
  if (S.mode === 'online' && p.uid !== S.ownerUid && nb > 0) {
    const first = p.seenB === 0 && !((S.book[p.uid] || {}).in > 0) ? 1 : 0;
    ok = first;
    p.askB = (p.askB || 0) + nb - first;
    if (nb - first > 0) log(`${who(p)} 申请买入，等待房主同意`, 'h');
  }
  p.qBuy += ok;
  p.qCash += nc;
  p.seenB += nb;
  p.seenC += nc;
  applyMoney(p);
  return true;
}
// who has asked for a seat and brought something for it, in the order they came
export const inLine = () =>
  Object.keys(SEATDOCS)
    .filter(u => {
      const { join, paid, buyN } = SEATDOCS[u];
      return join && (paid || Number(buyN)) > 0 && !isKicked(u) && !S.seats.some(p => p.uid === u);
    })
    .sort((a, b) => (SEATDOCS[a].t || 0) - (SEATDOCS[b].t || 0));
// the table changed: redraw here; on the server that also sends it to everyone in the room
export function commit() {
  S.updated = Date.now();
  view.render();
}

// re-run the seat docs we already hold (values captured first: onSeatDocs resets SEATDOCS)
export function reapplySeatDocs() {
  const cur = Object.entries(SEATDOCS);
  onSeatDocs({ docs: cur.map(([id, v]) => ({ id, data: () => v })) });
}
function onSeatDocs(snap) {
  setSEATDOCS({});
  snap.docs.forEach(d => {
    const v = d.data();
    if (v) SEATDOCS[d.id] = v;
  });
  if (!M.ready || !S || (S.mode !== 'online' && S.mode !== 'bots')) return;
  let changed = false,
    dealt = false;
  S.names = S.names || {};
  S.faces = S.faces || {};
  for (const u in SEATDOCS) {
    const nm = String(SEATDOCS[u].name || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 16);
    if (nm && S.names[u] !== nm) {
      S.names[u] = nm;
      changed = true;
    }
    const face = SEATDOCS[u].face || '';
    if (face !== (S.faces[u] || '')) {
      S.faces[u] = face;
      changed = true;
    }
  }
  S.seats.slice().forEach(p => {
    if (!p.uid) return;
    const d = SEATDOCS[p.uid],
      stay = !!(d && d.join) && !isKicked(p.uid);
    if (p.leaving === stay) {
      p.leaving = !stay;
      changed = true;
      if (p.leaving) {
        p.askB = 0;
        if (releaseLeaver(p)) dealt = true;
      }
    }
    if (dealt) return;
    if (syncDoc(p)) changed = true;
    if (syncEmoji(p, d)) changed = true;
  });
  if (dealt) return;
  if (!handLive()) {
    if (applySeatChanges()) changed = true;
  } else {
    const pend = inLine();
    if (JSON.stringify(pend) !== JSON.stringify(S.pending)) {
      S.pending = pend;
      changed = true;
    }
  }
  if (BETTING.includes(S.street)) {
    const before = S.turn;
    checkRemoteAct();
    if (S.turn !== before) return;
  }
  if (S.runout && S.runout.stage === 'vote') checkVotes();
  checkStraddle();
  if (changed) commit();
  maybeStart();
}

export function approveBuy(uid, yes) {
  if (!M.host || !S) return;
  const p = S.seats.find(q => q.uid === uid);
  if (!p || !(p.askB > 0)) return;
  p.askB--;
  if (yes) {
    p.qBuy++;
    applyMoney(p);
    log(`房主同意了 ${who(p)} 的买入`, 'h');
  } else log(`房主拒绝了 ${who(p)} 的买入`, 'h');
  commit();
  maybeStart();
}
export function kick(uid) {
  if (!M.host || !S || S.mode !== 'online' || uid === M.me) return;
  S.kicked = S.kicked || {};
  S.kicked[uid] = Date.now();
  if (SEATDOCS[uid]) SEATDOCS[uid].join = false;
  S.pending = (S.pending || []).filter(u => u !== uid);
  const p = S.seats.find(q => q.uid === uid);
  log(`房主将 ${who({ kind: 'human', uid })} 移出房间`, 'h');
  if (p) {
    p.leaving = true;
    p.askB = 0;
    if (releaseLeaver(p)) return;
  }
  commit();
  maybeStart();
}
export function unkick(uid) {
  if (!M.host || !S || !S.kicked) return;
  delete S.kicked[uid];
  log(`房主允许 ${who({ kind: 'human', uid })} 重新加入`, 'h');
  commit();
}
// your seat as it is first written: who you are, and that you sit down
const mySeatDoc = (buyN = 0) => ({
  name: M.nick,
  face: M.face,
  join: true,
  t: Date.now(),
  act: null,
  buyN,
  cashN: 0,
});
export async function joinTable() {
  const { room } = M;
  setFLASH('');
  try {
    await myRef.set(mySeatDoc(1));
    await M.home; // chips on their way from another table count for this buy-in
    if (M.server && M.room === room) serverMoney(BUY);
  } catch (e) {
    setFLASH(tr('入座失败，请检查网络'));
  }
  view.render();
}
export async function leaveTable() {
  if (!myRef) return;
  try {
    await myRef.update({ join: false });
  } catch (e) {
    setFLASH(tr('操作失败，请重试'));
  }
  view.render();
}

const ROOM_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normRoom = r =>
  String(r || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
export const newRoomCode = () =>
  Array.from({ length: 5 }, () => ROOM_ALPHA[randInt(ROOM_ALPHA.length)]).join('');
export function roomLink() {
  return location.origin && location.origin !== 'null'
    ? `${location.origin}${location.pathname}?room=${M.room}`
    : `?room=${M.room}`;
}
// the server sends your own two cards with the table
function takeMine() {
  if (S && S.mine && S.mine.h === S.hand && MYHOLE.hand !== S.hand) {
    setMYHOLE({ hand: S.hand, c: S.mine.c });
    view.render();
  }
}
export async function startOnline() {
  const g = SESSION,
    R = M.room;
  settableRef(M.db.doc(`rooms/${R}`));
  setmyRef(M.db.doc(`rooms/${R}/seats/${M.uid}`));
  try {
    const ms = await myRef.get();
    if (g !== SESSION) return;
    const had = ms.exists ? ms.data() : null,
      mine = { name: M.nick, face: M.face };
    if (M.solo) await (had ? myRef.update({ ...mine, join: true }) : myRef.set(mySeatDoc()));
    // in a friends room only who you are: without an answer yet, a seat you have there is not ours to give up
    else if (!had || had.name !== mine.name || (had.face || '') !== mine.face) await myRef.update(mine);
  } catch (e) {
    console.warn(e);
  }
  if (g !== SESSION) return; // turned away by the server while we waited
  UNSUBS.push(
    myRef.onSnapshot(
      s => {
        if (g !== SESSION) return;
        setMYDOC(s.exists ? s.data() : null);
        if (M.mode) view.render();
      },
      () => {},
    ),
  );
  UNSUBS.push(
    tableRef.onSnapshot(
      s => {
        if (g !== SESSION) return;
        M.ready = true;
        setS(s.exists ? s.data() : null);
        if (
          S &&
          (S.v !== 6 || !Array.isArray(S.seats) || (S.mode !== 'online' && !(M.solo && S.mode === 'bots')))
        )
          setS(null);
        if (S && SUBMITTED >= 0 && SUBMITTED < S.turn) setSUBMITTED(-1);
        if (S && isKicked(M.me) && MYDOC && MYDOC.join) myRef.update({ join: false }).catch(() => {});
        view.render();
        takeMine();
      },
      e => {
        console.warn(e);
      },
    ),
  );
  setTimeout(() => {
    if (g === SESSION && !M.ready) {
      M.ready = true;
      view.render();
    }
  }, 6000);
}
