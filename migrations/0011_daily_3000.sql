-- Everyone begins the day with 3,000 instead of 1,000 (js/config.js, START_CASH). Whoever is playing as this runs gets the
-- other 2,000 as well, written down like the first 1,000 and in the same day as their players row; and the saved bests go
-- up by as much, so that old and new can be compared.

INSERT INTO transactions (id, ref, sender_id, receiver_id, asset, amount, status, remarks, created_at, completed_at, is_previous_day)
  SELECT 't' || substr(id, 2), 't' || substr(id, 2), 'ubank', id, 1, 2000, 'completed', 'Money for the day.',
    strftime('%s', 'now') * 1000, strftime('%s', 'now') * 1000, is_previous_day
  FROM players WHERE is_bot = 0;
UPDATE players SET balance = balance + 2000 WHERE is_bot = 0;
UPDATE leaderboard SET balance = balance + 2000;
