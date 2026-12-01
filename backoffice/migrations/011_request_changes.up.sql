-- The request feed (01/12, API.md § 6.7): each request's place in the readers' change sequence, as sessions have
-- theirs, so a reader pulls requests across sessions by cursor. Every write that adds or changes a request gives it a
-- new place. The requests already stored get one each, in no particular order: a reader starting the feed reads them
-- all once.
ALTER TABLE requests ADD COLUMN changed_seq bigint;
UPDATE requests SET changed_seq = nextval('change_seq');
ALTER TABLE requests ALTER COLUMN changed_seq SET NOT NULL;
CREATE INDEX requests_changed ON requests (changed_seq);
