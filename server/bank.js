// Real money in D1: the day's starting cash, buy-ins and cash-outs. transactions is the source of truth;
// players.balance changes in the same batch as each completed cash row.
// The bank's supply is unlimited: it has no players row and its side of a movement is never checked.
import { START_CASH } from '../js/config.js';

export const BANK = 'ubank';
const CHIPS = 0,
  CASH = 1;
const ALPHA = 'abcdefghijklmnopqrstuvwxyz0123456789';
const rand15 = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), b => ALPHA[b % 36]).join('');
export const txId = () => 't' + rand15();
export const gameId = () => 'g' + rand15();

const COLS =
  'id, ref, sender_id, receiver_id, asset, amount, status, remarks, created_at, completed_at, is_previous_day';
// A person's money row belongs to that person's day: it takes is_previous_day from their players row.
const INSERT = `INSERT INTO transactions (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT is_previous_day FROM players WHERE id = ?), 0))`;
// A hand's chip rows and a bot's buy-in carry the flag the room works out (prevFlag in js/util.js).
const INSERT_CHIPS = `INSERT INTO transactions (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const ONCE = INSERT + ' ON CONFLICT(id) DO NOTHING';

export function startingCash(db, uid, now) {
  const id = txId();
  return db
    .prepare(INSERT)
    .bind(id, id, BANK, uid, CASH, START_CASH, 'completed', 'Money for the day.', now, now, uid);
}

export async function balanceOf(db, uid) {
  const row = await db.prepare('SELECT balance FROM players WHERE id = ? AND is_bot = 0').bind(uid).first();
  return row ? row.balance : null;
}

// A buy is cash from the player to the bank and chips from the bank to the player. A cash-out is the reverse.
function sides(uid, delta) {
  return delta > 0 ? { cash: [uid, BANK], chips: [BANK, uid] } : { cash: [BANK, uid], chips: [uid, BANK] };
}

// Both rows start pending under one ref.
export function newMove(uid, delta, now) {
  return { ref: txId(), cashId: txId(), chipId: txId(), uid, delta, created: now };
}
export async function openMove(db, uid, delta, now, move = newMove(uid, delta, now)) {
  const { ref, cashId, chipId } = move,
    amt = Math.abs(delta),
    s = sides(uid, delta);
  await db.batch([
    db.prepare(ONCE).bind(cashId, ref, s.cash[0], s.cash[1], CASH, amt, 'pending', null, now, null, uid),
    db.prepare(ONCE).bind(chipId, ref, s.chips[0], s.chips[1], CHIPS, amt, 'pending', null, now, null, uid),
  ]);
  return move;
}

export async function cancelMove(db, move, why) {
  await db
    .prepare("UPDATE transactions SET status = 'cancelled', remarks = ? WHERE ref = ? AND status = 'pending'")
    .bind(why, move.ref)
    .run();
}

// A person's stack is in their row too, with the table it is on (table_chips, table_at): for the live board, which ranks by
// balance + table_chips, and for the way back the lobby offers. Someone with nothing left at one table may be at another
// by now, so a table takes back only what it wrote itself ('': before table_at was written). Should they have chips at
// two, a regular table's count: a room sends its own home after a few minutes away.
const OURS = "table_at IN (?, '')",
  OPEN = `(${OURS} OR ? > 0 AND (table_chips = 0 OR ?))`; // may this table (at) write these chips there?
const forOpen = (at, chips) => [at, chips, Number(at.includes('/'))];

// The pending cash row is the guard, not a millisecond timestamp. The balance, the chips on the table (at) and both
// status changes commit together, so the money is never in neither place. A lost response can be retried.
async function complete(db, move, now, at) {
  const { uid, delta, ref, cashId } = move,
    open = forOpen(at, delta);
  const result = await db.batch([
    ...(delta > 0
      ? [
          db
            .prepare(
              `UPDATE transactions SET status='cancelled', remarks='Not enough cash.'
      WHERE ref=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM players WHERE id=? AND balance>=?)`,
            )
            .bind(ref, uid, delta),
        ]
      : []),
    db
      .prepare(
        `UPDATE players SET balance=balance-?,
      table_chips=CASE WHEN ${OPEN} THEN MAX(0, ?+CASE WHEN ${OURS} THEN table_chips ELSE 0 END) ELSE table_chips END,
      table_at=CASE WHEN ${OPEN} THEN ? ELSE table_at END
      WHERE id=? AND EXISTS (SELECT 1 FROM transactions WHERE id=? AND ref=? AND status='pending')`,
      )
      .bind(delta, ...open, delta, at, ...open, at, uid, cashId, ref),
    db
      .prepare("UPDATE transactions SET status='completed', completed_at=? WHERE ref=? AND status='pending'")
      .bind(now, ref),
  ]);
  if (result.at(-1).meta.changes) return true;
  const row = await db.prepare('SELECT status FROM transactions WHERE id=?').bind(cashId).first();
  return row?.status === 'completed';
}
export { complete as completeBuy, complete as completeCash };

// The stacks at a table (at), after each hand. Buying in, cashing out and leaving write theirs with the balance.
export async function setTableChips(db, list, at) {
  if (list.length)
    await db.batch(
      list.map(([uid, chips]) =>
        db
          .prepare(
            `UPDATE players SET table_chips = ?, table_at = ? WHERE id = ? AND is_bot = 0
      AND (table_chips != ? OR table_at != ?) AND ${OPEN}`,
          )
          .bind(chips, at, uid, chips, at, ...forOpen(at, chips)),
      ),
    );
}

// Chips that moved at a table: one hand's bets and payouts under its game_id, or a bot's rebuy.
// They already happened at the table, so the rows are written completed. A bot has no cash, so nothing else changes.
// `also` rides in the same batch: the hand's games and stats rows.
export async function writeChips(db, rows, also = [], prev = 0) {
  if (!rows.length && !also.length) return;
  await db.batch(
    rows
      .map((r, i) =>
        db
          .prepare(INSERT_CHIPS + ' ON CONFLICT(id) DO NOTHING')
          .bind(
            r.id || `t${r.ref}:${i}`,
            r.ref,
            r.from,
            r.to,
            CHIPS,
            r.amt,
            'completed',
            r.why,
            r.at,
            r.at,
            prev,
          ),
      )
      .concat(also),
  );
}

// Standing up takes the whole stack home. The chips have already left the table, so the rows are written completed.
// left: what they have at this table again by now, back and bought in before this was written.
export async function settleLeave(db, uid, amt, now, ref, at, left = 0) {
  if (!ref) throw new Error('Missing leave reference');
  const s = sides(uid, -amt);
  await db.batch([
    db
      .prepare(
        `UPDATE players SET balance=balance+?, table_chips=CASE WHEN ${OURS} THEN ? ELSE table_chips END WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM transactions WHERE id=?)`,
      )
      .bind(amt, at, left, uid, ref),
    db.prepare(ONCE).bind(ref, ref, ...s.cash, CASH, amt, 'completed', 'Left the table.', now, now, uid),
    db
      .prepare(ONCE)
      .bind(ref + ':chips', ref, ...s.chips, CHIPS, amt, 'completed', 'Left the table.', now, now, uid),
  ]);
}
