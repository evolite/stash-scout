CREATE TABLE IF NOT EXISTS filters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  filter TEXT NOT NULL,
  watched INTEGER NOT NULL DEFAULT 0,
  auto_add INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS global_exclude_tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  added_at TEXT NOT NULL
);

-- Skips waiting for Whisparr (scenes it doesn't know yet); moved into Whisparr on the next start.
CREATE TABLE IF NOT EXISTS ignored_scenes (
  id TEXT PRIMARY KEY,
  ignored_at TEXT NOT NULL
);

-- Every add, skip, removal and undo made in the app, with the score shown at that moment, to measure the scorer
-- on real decisions. A skip also keeps what it changed in Whisparr, for undo (created, was_monitored; NULL = not known).
CREATE TABLE IF NOT EXISTS decision_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stash_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  at TEXT NOT NULL,
  score INTEGER,
  model TEXT,
  created INTEGER,
  was_monitored INTEGER
);
CREATE INDEX IF NOT EXISTS decision_log_stash ON decision_log (stash_id, at);

-- What performers look like on StashDB, for the Preference Scorer; data is NULL for performers StashDB doesn't know.
CREATE TABLE IF NOT EXISTS performer_attributes (
  id TEXT PRIMARY KEY,
  data TEXT,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS performer_searches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  filter TEXT NOT NULL,
  results TEXT NOT NULL
);
