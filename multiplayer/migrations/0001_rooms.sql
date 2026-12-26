CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  contents TEXT NOT NULL
);

CREATE INDEX rooms_by_expiry ON rooms (expires_at);
