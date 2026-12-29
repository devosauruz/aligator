-- UTC hours summarize complete intervals. Rolling six-hour boundaries still
-- use the original measurements if an hour straddles a boundary.
CREATE TABLE load_hours (
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  start INTEGER NOT NULL,
  cpu REAL, memory REAL, cpuCount INTEGER NOT NULL, memoryCount INTEGER NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (projectId, start)
) WITHOUT ROWID;

INSERT INTO load_hours (projectId,start,cpu,memory,cpuCount,memoryCount)
SELECT projectId, at - at % 3600000,
  max(json_extract(payload,'$.cpu')), max(json_extract(payload,'$.memory')),
  count(json_extract(payload,'$.cpu')), count(json_extract(payload,'$.memory'))
FROM samples GROUP BY projectId, at - at % 3600000;

CREATE TRIGGER record_load AFTER INSERT ON samples BEGIN
  INSERT INTO load_hours (projectId,start,cpu,memory,cpuCount,memoryCount)
  VALUES (NEW.projectId, NEW.at - NEW.at % 3600000,
    json_extract(NEW.payload,'$.cpu'), json_extract(NEW.payload,'$.memory'),
    json_extract(NEW.payload,'$.cpu') IS NOT NULL, json_extract(NEW.payload,'$.memory') IS NOT NULL)
  ON CONFLICT(projectId,start) DO UPDATE SET
    cpu = coalesce(max(cpu,excluded.cpu),cpu,excluded.cpu),
    memory = coalesce(max(memory,excluded.memory),memory,excluded.memory),
    cpuCount = cpuCount + excluded.cpuCount,
    memoryCount = memoryCount + excluded.memoryCount
  WHERE partial=0;
END;

-- A deleted reading may have supplied the peak. Invalidate once instead of
-- repeatedly recomputing an expiring hour as individual readings age out.
CREATE TRIGGER forget_load AFTER DELETE ON samples BEGIN
  DELETE FROM load_hours
  WHERE projectId=OLD.projectId AND start=OLD.at - OLD.at % 3600000
    AND NOT EXISTS (
      SELECT 1 FROM samples WHERE projectId=OLD.projectId AND at>=start AND at<start+3600000
    );
  UPDATE load_hours SET partial=1, cpu=NULL, memory=NULL, cpuCount=0, memoryCount=0
  WHERE projectId=OLD.projectId AND start=OLD.at - OLD.at % 3600000 AND partial=0;
END;
