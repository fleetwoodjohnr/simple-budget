-- The Simple Suite link (docs/SIMPLE_SUITE_LINK.md): apps the user paired with this profile, and what they did.

-- A paired app. Only the SHA-256 of its token is kept; the app holds the token in its own keychain.
CREATE TABLE suite_client (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                 -- as the app called itself when pairing (shown, never trusted)
  exe TEXT,                           -- the program that connected when it was approved (shown only)
  scopes TEXT NOT NULL,               -- comma list: read, dashboards
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

-- What paired apps asked for, newest kept (the oldest are dropped past 1,000 entries).
CREATE TABLE suite_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  client_id TEXT,
  client TEXT NOT NULL,
  op TEXT NOT NULL,
  detail TEXT,
  ok INTEGER NOT NULL
);
