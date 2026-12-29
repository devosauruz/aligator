-- Bound the dashboard lookups even if a host only reports failures.
CREATE INDEX job_last_success ON jobs(projectId,at DESC) WHERE type='backup' AND status='success';
CREATE INDEX job_last_inventory ON jobs(projectId,at DESC)
  WHERE type='backup' AND json_extract(payload,'$.retainedBytes') IS NOT NULL;
CREATE INDEX job_recovery ON jobs(projectId,snapshot,at DESC) WHERE type='restore';
