CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL, heartbeatSeconds INTEGER NOT NULL, backupHours INTEGER NOT NULL
);
CREATE TABLE samples (
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL, at INTEGER NOT NULL, received INTEGER NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(projectId,id)
);
CREATE INDEX samples_by_time ON samples(projectId,at DESC);
CREATE INDEX samples_expiry ON samples(received);
CREATE TABLE jobs (
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL, at INTEGER NOT NULL, received INTEGER NOT NULL, type TEXT NOT NULL,
  status TEXT NOT NULL, snapshot TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(projectId,id)
);
CREATE INDEX job_order ON jobs(projectId,type,at DESC);
CREATE INDEX job_history ON jobs(at DESC);
CREATE INDEX job_quota ON jobs(projectId,received);
CREATE TABLE alerts (
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
  opened INTEGER NOT NULL, resolved INTEGER, acknowledged INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0, nextAttempt INTEGER, sent INTEGER
);
CREATE UNIQUE INDEX one_incident ON alerts(projectId,reason) WHERE resolved IS NULL;
CREATE INDEX alert_queue ON alerts(nextAttempt) WHERE nextAttempt IS NOT NULL;
CREATE INDEX alert_history ON alerts(resolved,opened DESC);
