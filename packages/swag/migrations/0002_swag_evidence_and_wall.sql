CREATE TABLE swag_evidence (
  request_id TEXT PRIMARY KEY NOT NULL CHECK (request_id GLOB 'swag_*' AND request_id NOT GLOB 'swag_*[^0-9a-f]*' AND length(request_id) = 37),
  envelope TEXT NOT NULL CHECK (json_valid(envelope))
) WITHOUT ROWID;
CREATE TRIGGER swag_evidence_stays_forgotten BEFORE INSERT ON swag_evidence
WHEN EXISTS (SELECT 1 FROM swag_forgotten WHERE request_id = NEW.request_id)
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TABLE swag_wall (
  request_id TEXT PRIMARY KEY NOT NULL CHECK (request_id GLOB 'swag_*' AND request_id NOT GLOB 'swag_*[^0-9a-f]*' AND length(request_id) = 37),
  entry TEXT NOT NULL CHECK (json_valid(entry)),
  digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*')
) WITHOUT ROWID;
