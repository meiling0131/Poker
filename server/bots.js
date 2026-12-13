// The six bots are players too, with fixed ids. Their players rows are never wiped at night and hold no money:
// each table's copy of a bot buys its chips from the bank (server/room.js). Safe to run any number of times.
import { BOT_PLAYERS, setBotNames } from '../js/config.js';
import { easternDay } from '../js/util.js';
import { START_CASH } from './bank.js';

import { cacheFor } from './cache.js';

const SEEDED = new WeakMap();
const cachedNames = cacheFor(60000);

export async function seedBots(db) {
  const ids = BOT_PLAYERS.map(b => b.id);
  const have = await db
    .prepare(`SELECT id FROM players WHERE id IN (${ids.map(() => '?').join(', ')})`)
    .bind(...ids)
    .all();
  const present = new Set(have.results.map(r => r.id));
  const missing = BOT_PLAYERS.filter(b => !present.has(b.id));
  if (!missing.length) return 0;
  try {
    await db.batch(
      missing.map(b =>
        db
          .prepare(
            "INSERT INTO players (id, token_hash, name, is_bot, balance, is_previous_day) VALUES (?, '', ?, 1, ?, 0)",
          )
          .bind(b.id, b.name, START_CASH),
      ),
    );
  } catch (e) {
    // Another room may have seeded concurrently. Do not cache a real database failure.
    if ((await botNames(db)).length < ids.length) throw e;
    return 0;
  }
  return missing.length;
}

// The bots' names as players holds them. Tables show these, not the seed names in config.
export async function botNames(db) {
  const got = await db.prepare('SELECT id, name FROM players WHERE is_bot = 1 ORDER BY id').all();
  return got.results.map(r => ({ id: r.id, name: r.name }));
}

export async function loadBotNames(db, key = db) {
  const rows = await cachedNames(key, easternDay(), async () => {
    await seedBotsToday(db, key);
    return botNames(db);
  });
  setBotNames(rows);
  return rows;
}

// Once per Eastern day per Worker instance, before the first player read or write.
export async function seedBotsToday(db, key = db) {
  const day = easternDay();
  if (SEEDED.get(key) === day) return;
  await seedBots(db);
  SEEDED.set(key, day);
}
