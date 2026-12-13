-- Index only humans. Both the normal and closing leaderboards use the same key.
CREATE INDEX IF NOT EXISTS players_live_score
  ON players(is_previous_day, (balance + table_chips) DESC)
  WHERE is_bot = 0;
