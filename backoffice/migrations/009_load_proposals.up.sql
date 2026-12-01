-- Load window proposals (the owner's decision of 01/12, API.md § 9). A proposer the operator trusts proposes a window
-- to one install; the install reads it, checks it against its own approval, and says what it did. The proposers'
-- tokens are a table of their own: a reader's token never proposes, and a proposer's never reads a trace.
CREATE TABLE proposers (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- One proposal, made by one proposer and addressed to one install, deleted with the install. Every number is whole
-- and in its bounds here too, so a row the code did not check cannot hold anything the API refuses. A proposer sees
-- and withdraws its own proposals only (#700's Audit, M1): another's is not found, as an unknown one is.
CREATE TABLE load_proposals (
  proposal_id text PRIMARY KEY CHECK (proposal_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  proposer_id uuid NOT NULL REFERENCES proposers (id),
  install_id uuid NOT NULL REFERENCES installs (id) ON DELETE CASCADE,
  -- No C0, DEL, C1 or bidi control (src/proposals.ts, CONTROLS); a text value never holds NUL in Postgres.
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 200
    AND model !~ '[\x01-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]'),
  endpoint_id text NOT NULL CHECK (endpoint_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  rate_per_hour int NOT NULL CHECK (rate_per_hour BETWEEN 1 AND 3600),
  max_concurrent int NOT NULL CHECK (max_concurrent BETWEEN 1 AND 16),
  length_minutes int NOT NULL CHECK (length_minutes BETWEEN 1 AND 1440),
  pool_sha256 text NOT NULL CHECK (pool_sha256 ~ '^[0-9a-f]{64}$'),
  not_before bigint NOT NULL CHECK (not_before >= 0),
  not_after bigint NOT NULL CHECK (not_after > not_before AND not_after - not_before <= 86400000),
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'taken', 'refused', 'stopped', 'withdrawn')),
  reason text CHECK ((reason IS NULL) = (state NOT IN ('refused', 'stopped'))),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  ended_at timestamptz,
  -- Its place in the change sequence (db.ts, nextChange): each change gives it a new one, for both feeds.
  change_seq bigint NOT NULL
);
CREATE INDEX load_proposals_install_change ON load_proposals (install_id, change_seq);
CREATE INDEX load_proposals_proposer_change ON load_proposals (proposer_id, change_seq);
-- The open ones per install, for the cap of 20.
CREATE INDEX load_proposals_open ON load_proposals (install_id) WHERE state IN ('proposed', 'taken');
