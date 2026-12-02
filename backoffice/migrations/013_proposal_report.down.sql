-- Reverses 013_proposal_report.up.sql: the windows' reports go; every other value stays.
ALTER TABLE load_proposals DROP COLUMN IF EXISTS report;
