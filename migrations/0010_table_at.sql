-- Where the chips in table_chips are: a friends room's code, or a regular table's blinds ("1/2"). A table with nothing
-- of a person's leaves the number of another one alone, and the lobby knows which table to offer (DATABASE.md, players).
ALTER TABLE players ADD COLUMN table_at TEXT NOT NULL DEFAULT '';
