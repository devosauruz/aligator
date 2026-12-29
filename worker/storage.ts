import { instanceSettings } from "./settings";
import type { Preferences } from "../lib/settings";
import { day, hour, problems, type Alert, type History, type Job, type Project } from "../lib/model";

const projectQuery = `
  WITH latest AS (
    SELECT id, name, host, color, revoked, approvedBy, created, heartbeatSeconds, backupHours,
      (SELECT payload FROM samples WHERE projectId=p.id ORDER BY at DESC LIMIT 1) heartbeat,
      (SELECT payload FROM jobs WHERE projectId=p.id AND type='backup' ORDER BY at DESC LIMIT 1) backup,
      (SELECT payload FROM jobs WHERE projectId=p.id AND type='backup' AND status='success' ORDER BY at DESC LIMIT 1) success,
      (SELECT payload FROM jobs WHERE projectId=p.id AND type='restore' ORDER BY at DESC LIMIT 1) restore,
      (SELECT payload FROM jobs WHERE projectId=p.id AND type='backup' AND
        (json_extract(payload,'$.retainedBytes') IS NOT NULL OR json_extract(payload,'$.retainedCount') IS NOT NULL)
        ORDER BY at DESC LIMIT 1) inventory
    FROM projects p
  )
  SELECT *, (SELECT payload FROM jobs WHERE projectId=latest.id AND type='restore'
    AND snapshot=json_extract(success,'$.snapshot') AND at>=json_extract(success,'$.at') ORDER BY at DESC LIMIT 1) verification
  FROM latest`;

export async function projects(db: D1Database, id?: string) {
  const statement = id ? db.prepare(projectQuery+" WHERE id=?").bind(id) : db.prepare(projectQuery+" ORDER BY created");
  const {results} = await statement.all<Record<string, string>>();
  return results.map(row => {
    for (const key of ["heartbeat","backup","success","restore","verification","inventory"])
      if (row[key]) row[key] = JSON.parse(row[key]);
    return row as unknown as Project;
  });
}

export async function history(db: D1Database, before: number, projectId?: string, cursor?: {projectId:string;id:string}) {
  const boundary = cursor ? "(at,projectId,id) < (?,?,?)" : "at < ?";
  const values = cursor ? [before,cursor.projectId,cursor.id] : [before];
  if (projectId) values.push(projectId);
  const query = db.prepare("SELECT projectId,payload FROM jobs WHERE " + boundary +
    (projectId ? " AND projectId=?" : "") + " ORDER BY at DESC,projectId DESC,id DESC LIMIT 100");
  const rows = await query.bind(...values).all<{projectId:string;payload:string}>();
  return rows.results.map(({projectId,payload}):History => ({projectId,...JSON.parse(payload) as Job}));
}

const alertFields = "id,projectId,reason,title,detail,opened,acknowledged,resolved";
export async function alerts(db: D1Database) {
  return (await db.prepare("SELECT "+alertFields+" FROM alerts ORDER BY resolved IS NULL DESC,opened DESC LIMIT 100").all<Alert>()).results;
}

const backupReasons = ["backup","restore","overdue"];

export async function reconcile(db: D1Database, now: number, notify: boolean, projectId?: string, settings?: Preferences) {
  const prefs = settings ?? (await instanceSettings(db)).values;
  const [all, current] = await Promise.all([
    projects(db, projectId),
    (projectId ? db.prepare("SELECT id,projectId,reason,title,detail FROM alerts WHERE resolved IS NULL AND projectId=?").bind(projectId)
      : db.prepare("SELECT id,projectId,reason,title,detail FROM alerts WHERE resolved IS NULL")).all<Alert>()
  ]);
  const changes: D1PreparedStatement[] = [];
  for (const project of all) {
    const active = current.results.filter(a => a.projectId === project.id);
    const issues = problems(project, now, prefs.diskPercent);
    for (const item of issues) {
      const existing = active.find(a => a.reason === item.reason);
      if (!existing) {
        const enabled = backupReasons.includes(item.reason) ? prefs.notifyBackups : prefs.notifyHealth;
        changes.push(db.prepare(`INSERT OR IGNORE INTO alerts(id,projectId,reason,title,detail,opened,nextAttempt)
          VALUES(?,?,?,?,?,?,?)`).bind(crypto.randomUUID(), project.id, item.reason, item.title, item.detail, now, notify && enabled ? now : null));
      } else if (existing.detail !== item.detail || existing.title !== item.title) {
        changes.push(db.prepare("UPDATE alerts SET title=?,detail=? WHERE id=?").bind(item.title,item.detail,existing.id));
      }
    }
    for (const previous of active) {
      if (!issues.some(issue => issue.reason === previous.reason)) {
        changes.push(db.prepare("UPDATE alerts SET resolved=?,nextAttempt=NULL WHERE id=? AND resolved IS NULL").bind(now, previous.id));
      }
    }
  }
  if (changes.length) await db.batch(changes);
}

export async function prune(db: D1Database, now: number, prefs: Preferences) {
  await db.batch([
    db.prepare("DELETE FROM samples WHERE received < ?").bind(now - prefs.sampleHours * hour),
    db.prepare("DELETE FROM jobs WHERE at < ?").bind(now - prefs.historyDays * day),
    db.prepare("DELETE FROM alerts WHERE resolved < ?").bind(now - prefs.historyDays * day),
    db.prepare("DELETE FROM enrollments WHERE expires<=?").bind(now),
    db.prepare("DELETE FROM session WHERE expiresAt < ?").bind(new Date(now).toISOString()),
  ]);
}

export async function deliver(db: D1Database, webhook: string, now: number, prefs: Preferences) {
  if (!prefs.notifyBackups && !prefs.notifyHealth) return;
  const url = new URL(webhook);
  if (url.protocol !== "https:" || url.username || url.password) return;
  const pending = await db.prepare(`SELECT a.id,a.reason,a.title,a.detail,a.attempts,a.opened,p.name
    FROM alerts a JOIN projects p ON p.id=a.projectId WHERE nextAttempt<=?
      AND CASE WHEN a.reason IN (?,?,?) THEN ? ELSE ? END
      ORDER BY nextAttempt LIMIT 5`)
    .bind(now, ...backupReasons, Number(prefs.notifyBackups), Number(prefs.notifyHealth)).all<Alert & {attempts:number;name:string}>();
  for (const row of pending.results) {
    const next = row.attempts >= 4 ? null : now + 300_000 * 2 ** row.attempts;
    const claim = await db.prepare(`UPDATE alerts SET attempts=attempts+1,nextAttempt=?
      WHERE id=? AND nextAttempt<=? AND attempts=?`).bind(next, row.id, now, row.attempts).run();
    if (!claim.meta.changes) continue;
    try {
      const response = await fetch(url, {method:"POST", redirect:"manual", signal:AbortSignal.timeout(4000),
        headers:{"content-type":"application/json","idempotency-key":row.id},
        body:JSON.stringify({id:row.id,project:row.name,opened:row.opened,reason:row.reason,title:row.title,detail:row.detail})});
      await response.body?.cancel();
      if (response.ok) await db.prepare("UPDATE alerts SET sent=?,nextAttempt=NULL WHERE id=?").bind(now, row.id).run();
    } catch { /* Leave the pre-scheduled retry in place. Never log the webhook URL. */ }
  }
}
