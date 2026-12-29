ALTER TABLE projects ADD COLUMN revoked INTEGER;
ALTER TABLE projects ADD COLUMN approvedBy TEXT;
CREATE TABLE enrollments (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
  heartbeatSeconds INTEGER NOT NULL, backupHours INTEGER NOT NULL,
  expires INTEGER NOT NULL, approvedBy TEXT NOT NULL
);
CREATE INDEX expire_approval ON enrollments(expires);
