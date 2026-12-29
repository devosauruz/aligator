import { hour } from "../lib/model";
import { binCount, binMs, clockSkewMs, type BackupBin, type ProjectLoad } from "../lib/window";

export async function loadBins(db: D1Database, now: number, sampleHours: number) {
  const start = now - binCount * binMs;
  // A UTC hour fits a rolling bin when its last millisecond is still in that bin.
  // Keep split hours on the outside of the indexed join, even before D1 has stats.
  const rows = await db.prepare(`WITH hours AS (
      SELECT *, (partial=0 AND start>=?1 AND start+?6-1<=?2
        AND (start-?3) % ?4 <= ?4-?6) AS whole
      FROM load_hours WHERE start+?6>?1 AND start<=?2
    ), readings AS (
      SELECT projectId, start AS at, cpu, memory, cpuCount, memoryCount FROM hours WHERE whole
      UNION ALL
      SELECT s.projectId, s.at, json_extract(s.payload,'$.cpu'), json_extract(s.payload,'$.memory'),
        json_extract(s.payload,'$.cpu') IS NOT NULL, json_extract(s.payload,'$.memory') IS NOT NULL
      FROM hours AS h CROSS JOIN samples AS s INDEXED BY samples_by_time
      WHERE NOT h.whole AND s.projectId=h.projectId
        AND s.at>=max(h.start,?1) AND s.at<min(h.start+?6,?2+1)
    )
    SELECT projectId, min(?5, CAST((at-?3) / ?4 AS INTEGER)) AS bin,
      max(cpu) AS cpu, max(memory) AS memory,
      sum(cpuCount) AS cpuCount, sum(memoryCount) AS memoryCount
    FROM readings GROUP BY projectId, bin`)
    .bind(now - sampleHours * hour, now + clockSkewMs, start, binMs, binCount - 1, hour).all<ProjectLoad>();
  return rows.results;
}

export async function backupBins(db: D1Database, now: number) {
  const start = now - binCount * binMs;
  // Filter by indexed event time before grouping. Accepted clock skew belongs to the latest bin.
  const rows = await db.prepare(`SELECT projectId,
    min(?, CAST((at - ?) / ? AS INTEGER)) AS bin,
    sum(status='success') AS ok, sum(status='failure') AS failed,
    total(CASE WHEN status='success' THEN json_extract(payload,'$.bytes') END) AS bytes
    FROM jobs WHERE type='backup' AND at BETWEEN ? AND ?
    GROUP BY projectId, bin`)
    .bind(binCount - 1, start, binMs, start, now + clockSkewMs).all<BackupBin>();
  return rows.results;
}
