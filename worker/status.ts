import { day, hour } from "../lib/model";
import type { InstanceStatus } from "../lib/status";

export async function recordSweep(db: D1Database, at: number) {
  // An older invocation may finish after a newer one.
  await db.prepare(`INSERT INTO scheduler(id, lastSweep) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET lastSweep=excluded.lastSweep
    WHERE excluded.lastSweep > scheduler.lastSweep`).bind(at).run();
}

type Health = InstanceStatus["webhook"] & Pick<InstanceStatus, "lastSweep">;
type Usage = InstanceStatus["projects"][number] & Pick<InstanceStatus, "samples24h" | "jobs24h">;

export async function instanceStatus(db: D1Database, now: number): Promise<InstanceStatus> {
  // Count by receipt time, matching the ingestion limits even for delayed job reports.
  const usage = db.prepare(`WITH recent AS (
      SELECT projectId, count(*) AS samples24h, max(received) AS lastSampleReceived
      FROM samples INDEXED BY samples_expiry
      WHERE received > ? AND received <= ? GROUP BY projectId
    )
    SELECT p.id, coalesce(s.samples24h, 0) AS samples24h, s.lastSampleReceived,
      count(j.received) AS jobs24h, count(*) FILTER (WHERE j.received > ?) AS jobs1h
    FROM projects p
    LEFT JOIN recent s ON s.projectId=p.id
    LEFT JOIN jobs j ON j.projectId=p.id AND j.received > ? AND j.received <= ?
    GROUP BY p.id ORDER BY p.id`).bind(now - day, now, now - hour, now - day, now);

  const health = db.prepare(`SELECT
    (SELECT lastSweep FROM scheduler WHERE id=1) AS lastSweep,
    (SELECT max(sent) FROM alerts WHERE sent IS NOT NULL) AS lastSent,
    count(*) FILTER (WHERE nextAttempt IS NOT NULL) AS queued,
    count(*) FILTER (WHERE attempts > 0 AND nextAttempt IS NULL) AS exhausted
    FROM alerts WHERE resolved IS NULL AND acknowledged IS NULL AND sent IS NULL`);

  const [counts, delivery] = await db.batch([usage, health]);
  const { lastSweep, ...webhook } = delivery.results[0] as Health;
  let samples24h = 0;
  let jobs24h = 0;
  const projects = (counts.results as Usage[]).map(row => {
    samples24h += row.samples24h;
    jobs24h += row.jobs24h;
    return { id: row.id, jobs1h: row.jobs1h, lastSampleReceived: row.lastSampleReceived };
  });
  return { now, lastSweep, sizeBytes: counts.meta.size_after ?? null, samples24h, jobs24h, projects, webhook };
}
