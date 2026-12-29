import { instanceStatus, recordSweep } from "./status";
import { instanceSettings, saveSettings, webhookState } from "./settings";
import { jobsPerHour, sampleIntervalMs } from "../lib/status";
import { agentFingerprint, approve, claim, pending } from "./enrollment";
import { authenticate, type AuthEnv } from "./auth";
import { alerts, deliver, history, projects, prune, reconcile } from "./storage";
import { ApiError, event, readBody, settings } from "./validation";
import { backupWindow, loadWindow } from "../lib/window";
import { backupBins, loadBins } from "./window";
import { day, hour, isServerColor, type Dashboard, type Availability, type Sample } from "../lib/model";

type Env = AuthEnv & { ALERT_WEBHOOK?: string };
const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "cache-control":"private, no-store", "x-content-type-options":"nosniff",
    ...(status === 429 ? {"retry-after":"60"} : {}) }
});

async function ingest(request: Request, env: Env, now: number) {
  const db = env.DB;
  const fingerprint = await agentFingerprint(request);
  const project = await db.prepare("SELECT id FROM projects WHERE fingerprint=? AND revoked IS NULL").bind(fingerprint).first<{id:string}>();
  if (!project) throw new ApiError(401,"Invalid agent.");

  const data = event(await readBody(request), now);
  const {id, at} = data;
  const payload = JSON.stringify(data);
  // The owner can change enrollment while the body arrives. Bind both the
  // write and replay check to the same active identity in one D1 transaction.
  const active = "p.id=? AND p.fingerprint=? AND p.revoked IS NULL";
  const insert = data.type === "heartbeat"
    ? db.prepare(`INSERT OR IGNORE INTO samples(projectId,id,at,received,payload)
        SELECT p.id,?,?,?,? FROM projects p WHERE ${active}
        AND NOT EXISTS(SELECT 1 FROM samples INDEXED BY samples_expiry WHERE projectId=p.id AND received>?)`)
      .bind(id,at,now,payload,project.id,fingerprint,now-sampleIntervalMs)
    : db.prepare(`INSERT OR IGNORE INTO jobs(projectId,id,at,received,type,status,snapshot,payload)
        SELECT p.id,?,?,?,?,?,?,? FROM projects p WHERE ${active}
        AND (SELECT count(*) FROM jobs WHERE projectId=p.id AND received>?)<?`)
      .bind(id,at,now,data.type,data.status,data.snapshot,payload,project.id,fingerprint,now-hour,jobsPerHour);
  const table = data.type === "heartbeat" ? "samples" : "jobs";
  const lookup = db.prepare(`SELECT (SELECT payload FROM ${table} WHERE projectId=p.id AND id=?) AS payload
    FROM projects p WHERE ${active}`).bind(id,project.id,fingerprint);
  const [, found] = await db.batch<{payload:string|null}>([insert,lookup]);
  const row = found.results[0];
  if (!row) throw new ApiError(401,"Invalid agent.");
  if (row.payload === null) throw new ApiError(429,"Reporting too frequently.");
  if (row.payload !== payload) throw new ApiError(409,"Conflicting event ID.");
  await reconcile(db, now, webhookState(env.ALERT_WEBHOOK)==="configured", project.id);
  return json({accepted:true});
}

async function api(request: Request, env: Env) {
  const {method} = request;
  const db = env.DB;
  const url = new URL(request.url);
  const path = url.pathname;
  const now = Date.now();
  if (url.origin !== env.AUTH_ORIGIN && env.AUTH_ORIGIN) throw new ApiError(403, "Invalid origin.");
  if ((path === "/api/v1/events" || path === "/api/v1/enrollments/claim") && method === "POST") {
    if (request.headers.has("origin") || url.protocol !== "https:" || !env.AUTH_ORIGIN)
      throw new ApiError(403,"Expected an agent request.");
    if (path === "/api/v1/enrollments/claim") return json(await claim(db,now,request));
    return ingest(request, env, now);
  }
  const user = await authenticate(request,env);
  if (user instanceof Response) return user;
  if (method === "GET" && path === "/api/v1/status") return json(await instanceStatus(db,now));
  if (path === "/api/v1/settings") {
    if (method === "GET") return json(await instanceSettings(db));
    if (method === "PUT") {
      const saved=await saveSettings(db,await readBody(request));
      await reconcile(db,now,webhookState(env.ALERT_WEBHOOK)==="configured",undefined,saved.values);
      return json(saved);
    }
  }
  if (method === "POST" && path === "/api/v1/enrollments") return json(await approve(db, now, user.email, request),201);
  const approval = path.match(/^\/api\/v1\/enrollments\/([a-f0-9-]{36})$/)?.[1];
  if (method === "DELETE" && approval) {
    const result = await db.prepare("DELETE FROM enrollments WHERE id=?").bind(approval).run();
    if (!result.meta.changes) throw new ApiError(409,"Approval already expired or claimed. Check the project list.");
    return json({removed:true});
  }
  const colorId = path.match(/^\/api\/v1\/projects\/([a-f0-9-]{36})\/color$/)?.[1];
  if (method === "PUT" && colorId) {
    const fields = await readBody(request);
    const { color } = fields;
    if (Object.keys(fields).length !== 1 || !(color === null || isServerColor(color)))
      throw new ApiError(400,"Choose a server color from the palette.");
    const result = await db.prepare("UPDATE projects SET color=? WHERE id=?").bind(color,colorId).run();
    if (!result.meta.changes) throw new ApiError(404,"Server unavailable.");
    return json({color});
  }
  const revoke = path.match(/^\/api\/v1\/projects\/([a-f0-9-]{36})\/revoke$/)?.[1];
  if (method === "POST" && revoke) {
    const result = await db.prepare("UPDATE projects SET revoked=? WHERE id=? AND revoked IS NULL").bind(now,revoke).run();
    if (!result.meta.changes) throw new ApiError(409,"Agent already revoked or missing.");
    await reconcile(db, now, false, revoke);
    return json({revoked:true});
  }
  const id = path.match(/^\/api\/v1\/projects\/([a-f0-9-]{36})$/)?.[1];
  if (method === "GET" && path === "/api/v1/dashboard") {
    const settingsPromise = instanceSettings(db);
    const [all, events, incidents, approvals, bins, settings, loads] = await Promise.all([
      projects(db), history(db,now+60001), alerts(db), pending(db,now), backupBins(db,now), settingsPromise,
      settingsPromise.then(({values}) => loadBins(db,now,values.sampleHours))
    ]);
    const webhook=webhookState(env.ALERT_WEBHOOK);
    return json({email:user.email,settings,webhook,projects:all,pending:approvals,events,alerts:incidents,now,
      backupWindow:backupWindow(all,bins),loadWindow:loadWindow(all,loads),notifications:webhook==="configured"} satisfies Dashboard);
  }
  if (method === "GET" && path === "/api/v1/history") {
    const params = url.searchParams;
    const project = params.get("project") || undefined;
    const before = Number(params.get("before") ?? now+60001);
    if (!Number.isSafeInteger(before) || !/^\d+$/.test(params.get("before") ?? "0"))
      throw new ApiError(400,"Invalid date.");
    const projectId = params.get("beforeProject");
    const jobId = params.get("beforeId");
    if (projectId === null && jobId === null) return json(await history(db,before,project));
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
    if (!projectId || !jobId || !uuid.test(projectId) || !uuid.test(jobId) || (project && project !== projectId)
        || ["before","beforeProject","beforeId"].some(key => params.getAll(key).length !== 1))
      throw new ApiError(400,"Invalid history cursor.");
    return json(await history(db,before,project,{projectId,id:jobId}));
  }
  const checkId = path.match(/^\/api\/v1\/projects\/([a-f0-9-]{36})\/uptime$/)?.[1];
  if (method === "GET" && checkId) {
    const result = await db.prepare(`SELECT json_extract(c.value,'$.name') AS name,
      json_extract(c.value,'$.kind') AS kind,
      sum(json_extract(c.value,'$.state')='up') AS up,
      sum(json_extract(c.value,'$.state')='down') AS down,
      sum(json_extract(c.value,'$.state')='unknown') AS unknown
      FROM samples AS s, json_each(s.payload,'$.checks') AS c
      WHERE s.projectId=? AND s.at>=? GROUP BY name,kind`).bind(checkId,now-day).all<Availability>();
    return json(result.results);
  }
  const seriesId = path.match(/^\/api\/v1\/projects\/([a-f0-9-]{36})\/samples$/)?.[1];
  if (method === "GET" && seriesId) {
    const result = await db.prepare(`SELECT at,json_extract(payload,'$.cpu') cpu,
      json_extract(payload,'$.memory') memory,json_extract(payload,'$.disk') disk
      FROM samples WHERE projectId=? AND at>=? ORDER BY at DESC LIMIT 1920`).bind(seriesId, now-day).all<Sample>();
    return json(result.results.reverse());
  }
  if ((method === "POST" && path === "/api/v1/projects") || (method === "PUT" && id)) {
    const config = settings(await readBody(request), !id);
    const { name, host, heartbeatSeconds, backupHours, fingerprint } = config;
    const projectId = id ?? crypto.randomUUID();
    const saved = id
      ? await db.prepare(`UPDATE OR IGNORE projects SET name=?,host=?,heartbeatSeconds=?,backupHours=?,
          revoked=CASE WHEN ? IS NULL OR fingerprint=? THEN revoked ELSE NULL END,
          fingerprint=coalesce(?,fingerprint),approvedBy=? WHERE id=?
          AND NOT EXISTS (SELECT 1 FROM enrollments WHERE fingerprint=? AND expires>?)`)
          .bind(name,host,heartbeatSeconds,backupHours,fingerprint ?? null,fingerprint ?? null,fingerprint ?? null,user.email,id,fingerprint ?? null,now).run()
      : await db.prepare(`INSERT OR IGNORE INTO projects(id,name,host,fingerprint,created,heartbeatSeconds,backupHours,approvedBy)
          SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM enrollments WHERE fingerprint=? AND expires>?)`)
          .bind(projectId,name,host,fingerprint,now,heartbeatSeconds,backupHours,user.email,fingerprint,now).run();
    if (!saved.meta.changes) throw new ApiError(409,"Fingerprint already enrolled or project unavailable.");
    if (id) await reconcile(db,now,webhookState(env.ALERT_WEBHOOK)==="configured",id);
    return json({id:projectId}, id ? 200 : 201);
  }
  if (method === "DELETE" && id) {
    await db.prepare("DELETE FROM projects WHERE id=?").bind(id).run();
    return json({removed:true});
  }
  const alertId = path.match(/^\/api\/v1\/alerts\/([a-f0-9-]{36})\/acknowledge$/)?.[1];
  if (method === "POST" && alertId) {
    const result = await db.prepare(`UPDATE alerts SET acknowledged=coalesce(acknowledged,?),nextAttempt=NULL
      WHERE id=? AND resolved IS NULL`).bind(now,alertId).run();
    if (!result.meta.changes) throw new ApiError(404,"Alert is no longer active.");
    return json({acknowledged:true});
  }
  throw new ApiError(404,"Unknown route.");
}

export default {
  async fetch(request, env) {
    try {
      return await api(request,env);
    } catch (e) {
      return e instanceof ApiError ? json({error:e.message}, e.status) : json({error:"Could not access instance data."},503);
    }
  },
  async scheduled(controller, env) {
    const now = controller.scheduledTime;
    const {values}=await instanceSettings(env.DB);
    const notify=webhookState(env.ALERT_WEBHOOK)==="configured";
    await prune(env.DB,now,values);
    await reconcile(env.DB,now,notify,undefined,values);
    if (notify && env.ALERT_WEBHOOK) await deliver(env.DB,env.ALERT_WEBHOOK,now,values);
    await recordSweep(env.DB,now);
  }
} satisfies ExportedHandler<Env>;
