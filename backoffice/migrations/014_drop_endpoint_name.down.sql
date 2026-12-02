-- Reverses 014_drop_endpoint_name.up.sql: the column comes back empty (its values went with the up); every other value
-- stays.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS endpoint_name text;
