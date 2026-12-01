-- When a load window really started (01/12, API.md § 9.5): the install's taken answer says so, by its own clock, and
-- the proposer reads it back. A migration of its own rather than a change to 009: this ships apart from 009, and a
-- database already migrated through 009 applies a version once, so it would never get the column otherwise. NULL
-- until the proposal is taken; kept once it is stopped or withdrawn.
ALTER TABLE load_proposals ADD COLUMN started_at bigint;
ALTER TABLE load_proposals ADD CONSTRAINT load_proposals_started_at
  CHECK (started_at IS NULL OR (started_at >= 0 AND state IN ('taken', 'stopped', 'withdrawn')));
