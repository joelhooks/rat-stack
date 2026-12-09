CREATE TABLE swag_contacts (
  request_id TEXT PRIMARY KEY NOT NULL CHECK (request_id GLOB 'swag_*' AND request_id NOT GLOB 'swag_*[^0-9a-f]*' AND length(request_id) = 37),
  envelope TEXT NOT NULL CHECK (json_valid(envelope))
) WITHOUT ROWID;
CREATE TABLE swag_forgotten (
  request_id TEXT PRIMARY KEY NOT NULL CHECK (request_id GLOB 'swag_*' AND request_id NOT GLOB 'swag_*[^0-9a-f]*' AND length(request_id) = 37)
) WITHOUT ROWID;
CREATE TRIGGER swag_contacts_stay_forgotten BEFORE INSERT ON swag_contacts
WHEN EXISTS (SELECT 1 FROM swag_forgotten WHERE request_id = NEW.request_id)
BEGIN
  SELECT RAISE(IGNORE);
END;
