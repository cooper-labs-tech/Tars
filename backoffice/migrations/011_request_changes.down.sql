-- Reverses 011_request_changes.up.sql: the requests' places in the change sequence go; every other value stays.
DROP INDEX IF EXISTS requests_changed;
ALTER TABLE requests DROP COLUMN IF EXISTS changed_seq;
