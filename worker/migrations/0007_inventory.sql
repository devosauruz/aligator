-- Either inventory field is optional in the agent contract.
DROP INDEX job_last_inventory;
CREATE INDEX job_last_inventory ON jobs(projectId,at DESC) WHERE type='backup' AND
  (json_extract(payload,'$.retainedBytes') IS NOT NULL OR json_extract(payload,'$.retainedCount') IS NOT NULL);
