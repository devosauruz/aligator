import { type Enrollment } from "../lib/model";
import { ApiError, settings, readBody } from "./validation";

export async function agentFingerprint(request: Request) {
  const token = /^Bearer ([\w-]{43})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) throw new ApiError(401,"Invalid agent.");
  const hash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}

export async function pending(db: D1Database, now: number) {
  return (await db.prepare(`SELECT id,name,host,heartbeatSeconds,backupHours,expires,approvedBy,
    substr(fingerprint,1,12) AS prefix FROM enrollments WHERE expires>? ORDER BY expires`)
    .bind(now).all<Enrollment>()).results;
}

export async function approve(db: D1Database, now: number, email: string, request: Request) {
  const { name,host,fingerprint,heartbeatSeconds,backupHours } = settings(await readBody(request),true);
  const id = crypto.randomUUID();
  const expires = now + 600_000;
  const [,saved] = await db.batch([
    db.prepare("DELETE FROM enrollments WHERE expires<=?").bind(now),
    db.prepare(`INSERT OR IGNORE INTO enrollments
      SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM projects WHERE fingerprint=?)`)
      .bind(id,name,host,fingerprint,heartbeatSeconds,backupHours,expires,email,fingerprint),
  ]);
  if (!saved.meta.changes) throw new ApiError(409,"Fingerprint already approved or enrolled.");
  return {id, expires};
}

export async function claim(db: D1Database, now: number, request: Request) {
  const fingerprint = await agentFingerprint(request);
  const body = await readBody(request);
  if (Object.keys(body).length) throw new ApiError(400,"Unexpected claim fields.");
  // Approval and consumption are atomic. A lost reply can be retried by the
  // same identity without issuing a second grant or changing its settings.
  const [, ,active] = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO projects(id,name,host,fingerprint,created,heartbeatSeconds,backupHours,approvedBy)
      SELECT id,name,host,fingerprint,?,heartbeatSeconds,backupHours,approvedBy
      FROM enrollments WHERE fingerprint=? AND expires>?`).bind(now,fingerprint,now),
    db.prepare("DELETE FROM enrollments WHERE fingerprint=?").bind(fingerprint),
    db.prepare("SELECT 1 FROM projects WHERE fingerprint=? AND revoked IS NULL").bind(fingerprint),
  ]);
  if (!active.results.length) throw new ApiError(403,"No active approval.");
  return {paired:true};
}
