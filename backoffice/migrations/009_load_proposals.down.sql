-- Reverses 009_load_proposals.up.sql: the proposals and the proposers' tokens go; every other value stays.
DROP TABLE IF EXISTS load_proposals;
DROP TABLE IF EXISTS proposers;
