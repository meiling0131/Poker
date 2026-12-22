-- A hand writes about ten chip rows, and nothing looks them up one by one: they carry no index but their id.
-- What is looked up keeps one: rows still pending, by ref, and each person's cash rows, for the balance check at night.
DROP INDEX IF EXISTS transactions_status;
DROP INDEX IF EXISTS transactions_ref;
DROP INDEX IF EXISTS transactions_sender;
DROP INDEX IF EXISTS transactions_receiver;
CREATE INDEX IF NOT EXISTS transactions_pending ON transactions (ref) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS transactions_cash_out ON transactions (sender_id) WHERE asset = 1;
CREATE INDEX IF NOT EXISTS transactions_cash_in ON transactions (receiver_id) WHERE asset = 1;
