CREATE TABLE steward_repo_events (
  id TEXT PRIMARY KEY NOT NULL,
  repo TEXT NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  recorded_at INTEGER NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  UNIQUE (stream, seq)
);
CREATE INDEX steward_repo_by_repo ON steward_repo_events (repo, seq);
CREATE TRIGGER steward_repo_replay_consistent BEFORE INSERT ON steward_repo_events
WHEN EXISTS (SELECT 1 FROM steward_repo_events WHERE id = NEW.id AND event_json != NEW.event_json)
BEGIN
  SELECT RAISE(ABORT, 'Divergent steward repo replay at the same stream:seq');
END;
CREATE TABLE steward_repo_quarantine (
  id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE steward_drill_events (
  id TEXT PRIMARY KEY NOT NULL,
  drill_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  recorded_at INTEGER NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  UNIQUE (stream, seq)
);
CREATE INDEX steward_drill_by_id ON steward_drill_events (drill_id, seq);
CREATE TRIGGER steward_drill_replay_consistent BEFORE INSERT ON steward_drill_events
WHEN EXISTS (SELECT 1 FROM steward_drill_events WHERE id = NEW.id AND event_json != NEW.event_json)
BEGIN
  SELECT RAISE(ABORT, 'Divergent steward drill replay at the same stream:seq');
END;
CREATE TABLE steward_drill_quarantine (
  id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT NOT NULL
);

CREATE TABLE steward_vendor_events (
  id TEXT PRIMARY KEY NOT NULL,
  surface_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  recorded_at INTEGER NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  UNIQUE (stream, seq)
);
CREATE INDEX steward_vendor_by_surface ON steward_vendor_events (surface_id, seq);
CREATE TRIGGER steward_vendor_replay_consistent BEFORE INSERT ON steward_vendor_events
WHEN EXISTS (SELECT 1 FROM steward_vendor_events WHERE id = NEW.id AND event_json != NEW.event_json)
BEGIN
  SELECT RAISE(ABORT, 'Divergent steward vendor replay at the same stream:seq');
END;
CREATE TABLE steward_vendor_quarantine (
  id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT NOT NULL
);
