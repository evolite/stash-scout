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

-- Legacy: skips now live in Whisparr; rows here are still waiting to be migrated.
CREATE TABLE IF NOT EXISTS ignored_scenes (
  id TEXT PRIMARY KEY,
  ignored_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ignored_scenes_migrated (
  id TEXT PRIMARY KEY,
  ignored_at TEXT NOT NULL,
  migrated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skip_log (
  stash_id TEXT PRIMARY KEY,
  movie_id INTEGER NOT NULL,
  created INTEGER NOT NULL,
  skipped_at TEXT NOT NULL
);

-- Every add, skip, removal and undo made in the app, with the score shown at that moment, to measure the scorer on real decisions.
CREATE TABLE IF NOT EXISTS decision_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stash_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  at TEXT NOT NULL,
  score INTEGER,
  model TEXT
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
