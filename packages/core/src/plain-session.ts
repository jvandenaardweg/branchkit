/**
 * What SQL means depends on these, and a server, a database or a role can have others: a regular expression in a query of ours then finds
 * nothing, without an error. Every connection sets them, so that no query has to think of it. A merge and a sync of the snapshot then
 * set some back: see `SETTINGS_SQL` in node.
 */
export const PLAIN_SESSION_SQL = `SELECT pg_catalog.set_config(name, value, false) FROM (VALUES ('standard_conforming_strings', 'on'), ('quote_all_identifiers', 'off'),
  ('array_nulls', 'on'), ('transform_null_equals', 'off'), ('default_transaction_isolation', 'read committed')) AS settings(name, value)`;
