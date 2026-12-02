-- A session's endpointName (#722's Audit, I-2, 02/12): a free label up to 60 characters that no Tars sends (its client
-- pins it), which any install token could fill and the read API served. A batch carrying it is now refused like any
-- unknown key, and its column (from 001) goes, with whatever an install put in it. A migration of its own rather than
-- a line in 012: a database that already ran 012 gets it too. Numbered 014, after 013_proposal_report of the same set
-- of changes: the runner applies every version it has not applied, in order, and needs no unbroken run of numbers.
ALTER TABLE sessions DROP COLUMN IF EXISTS endpoint_name;
