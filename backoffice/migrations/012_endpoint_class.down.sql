-- Reverses 012_endpoint_class.up.sql: the sessions' endpoint class goes; every other value stays.
ALTER TABLE sessions DROP COLUMN IF EXISTS endpoint_host;
ALTER TABLE sessions DROP COLUMN IF EXISTS endpoint_provider;
