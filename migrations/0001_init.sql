-- One row per daily run: its full record as JSON, a small summary for lists and counts,
-- and which copy of the app is working on it until when.
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  summary TEXT NOT NULL,
  data TEXT NOT NULL,
  lease_holder TEXT,
  lease_until INTEGER
);
CREATE INDEX runs_by_date ON runs (date);

-- Settings, state and the encrypted keys, one JSON document each.
CREATE TABLE docs (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
