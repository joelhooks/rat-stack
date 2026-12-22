CREATE TABLE decision_events (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('card', 'bulletin')),
  entity_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  UNIQUE (stream, seq)
);
CREATE TRIGGER decision_replay_consistent BEFORE INSERT ON decision_events
WHEN EXISTS (SELECT 1 FROM decision_events WHERE id = NEW.id AND event_json != NEW.event_json)
BEGIN
  SELECT RAISE(ABORT, 'Divergent decision replay at the same stream:seq');
END;

CREATE TABLE decision_cards (
  id TEXT PRIMARY KEY NOT NULL,
  seq INTEGER NOT NULL,
  state TEXT NOT NULL,
  shown INTEGER NOT NULL,
  owner_desk TEXT NOT NULL,
  bucket TEXT NOT NULL,
  position TEXT NOT NULL,
  due_at INTEGER,
  record_json TEXT NOT NULL CHECK (json_valid(record_json))
);
CREATE INDEX decision_cards_by_state ON decision_cards (state, position);
CREATE INDEX decision_cards_by_desk ON decision_cards (owner_desk, state, position);
CREATE INDEX decision_cards_due ON decision_cards (due_at) WHERE due_at IS NOT NULL;

CREATE TABLE decision_bulletins (
  id TEXT PRIMARY KEY NOT NULL,
  seq INTEGER NOT NULL,
  acknowledged INTEGER NOT NULL,
  position TEXT NOT NULL,
  record_json TEXT NOT NULL CHECK (json_valid(record_json))
);
CREATE INDEX decision_bulletins_by_state ON decision_bulletins (acknowledged, position);

CREATE TABLE decision_quarantine (
  id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL,
  reason TEXT NOT NULL
);
