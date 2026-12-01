-- Reverses 010_proposal_started_at.up.sql: the windows' starts go; every other value stays.
ALTER TABLE load_proposals DROP CONSTRAINT IF EXISTS load_proposals_started_at;
ALTER TABLE load_proposals DROP COLUMN IF EXISTS started_at;
