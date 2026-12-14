CREATE TABLE feedback_events (
  id TEXT PRIMARY KEY NOT NULL,
  feedback_id TEXT NOT NULL,
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  recorded_at INTEGER NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  reported_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
  UNIQUE (stream, seq)
);
CREATE INDEX feedback_reports ON feedback_events (feedback_id, reported_at DESC, seq DESC) WHERE reported_at IS NOT NULL;
CREATE INDEX feedback_status ON feedback_events (feedback_id, seq DESC);
CREATE TRIGGER feedback_replay_consistent BEFORE INSERT ON feedback_events
WHEN EXISTS (SELECT 1 FROM feedback_events WHERE id = NEW.id AND event_json != NEW.event_json)
BEGIN
  SELECT RAISE(ABORT, 'Divergent feedback replay at the same stream:seq');
END;
