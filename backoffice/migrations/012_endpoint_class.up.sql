-- The endpoint class (01/12, API.md § 5): who serves a session's model, comparable across installs (endpointKey is
-- per install). The provider is one of a closed list (a value off it stored as other), and the host a public API host
-- of the list in src/batch.ts or nothing: a private host never reaches this table. NULL when the install did not send
-- them; on the session's own row, so every deletion of the session or the install takes them.
ALTER TABLE sessions ADD COLUMN endpoint_provider text;
ALTER TABLE sessions ADD COLUMN endpoint_host text;
