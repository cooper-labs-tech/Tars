-- A load window's report (01/12, API.md § 9.6): counts only, one per arrival (offered, started, blocked by reason,
-- ended, killed at a cap), sent by the install with its stop, or alone after a withdrawal. Stored once; NULL until
-- the install sends it. On the proposal's own row, so it goes with the proposal and with the install.
ALTER TABLE load_proposals ADD COLUMN report jsonb;
