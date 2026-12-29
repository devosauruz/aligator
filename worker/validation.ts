/// <reference types="node" />
import { isIP } from "node:net";
import { validPolicy } from "../lib/settings";
import { dockerHealth, dockerLimit, dockerMaxAgeMs, dockerStates } from "../lib/docker";
import { failureHints, day, type Heartbeat, type Job, type Settings } from "../lib/model";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function requireValid(valid: unknown, message = "Invalid event."): asserts valid {
  if (!valid) throw new ApiError(400, message);
}
type Fields = Record<string, unknown>;
function object(value: unknown): asserts value is Fields {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
}
export async function readBody(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    throw new ApiError(415,"Expected JSON.");
  const reader = request.body?.getReader();
  requireValid(reader);
  const bytes = new Uint8Array(8192);
  let size = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    if (size + value.length > bytes.length) throw new ApiError(413, "Body exceeds 8 KiB.");
    bytes.set(value, size);
    size += value.length;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(0,size))); }
  catch { throw new ApiError(400, "Invalid JSON."); }
  object(parsed);
  return parsed;
}
function integer(n: unknown, min=0, max=Number.MAX_SAFE_INTEGER): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
}
function exact(fields: Fields, keys: string) {
  const allowed = keys.split(" ");
  requireValid(Object.keys(fields).every(k => allowed.includes(k)), "Unexpected field.");
}
function label(value: unknown): value is string {
  return typeof value === "string" && /^[^\x00-\x1f\x7f]{1,48}$/u.test(value) && value.trim() === value;
}
function addressKey(value: unknown) {
  requireValid(typeof value === "string" && value.length <= 45 && !value.includes("%"));
  const family = isIP(value);
  requireValid(family !== 0);
  // Compare expanded and compressed IPv6 literals as the same address.
  return family === 6 ? new URL("http://[" + value + "]").hostname : value;
}
function validateNetwork(value: unknown) {
  object(value);
  exact(value, "platform arch addresses listeners truncated");
  const {platform, arch, addresses, listeners, truncated} = value;
  requireValid(platform === "linux" || platform === "darwin" || platform === "other");
  requireValid(arch === "x64" || arch === "arm64" || arch === "other");
  requireValid(typeof truncated === "boolean");
  if (addresses !== null) {
    requireValid(Array.isArray(addresses) && addresses.length <= 8);
    requireValid(new Set(addresses.map(addressKey)).size === addresses.length);
  }
  if (listeners !== null) {
    requireValid(Array.isArray(listeners) && listeners.length <= 24);
    const seen = new Set<string>();
    for (const listener of listeners) {
      object(listener);
      exact(listener, "protocol address port");
      const {protocol, address, port} = listener;
      requireValid(protocol === "tcp" || protocol === "udp");
      requireValid(integer(port, 1, 65535));
      const key = protocol + "/" + addressKey(address) + "/" + port;
      requireValid(!seen.has(key));
      seen.add(key);
    }
  }
}
function validateCapacity(value: unknown) {
  object(value);
  exact(value, "scope totalBytes availableBytes");
  const {scope, totalBytes, availableBytes} = value;
  requireValid(scope === "filesystem" || scope === "drive");
  requireValid(totalBytes === null || integer(totalBytes));
  requireValid(availableBytes === null || integer(availableBytes));
  requireValid(totalBytes === null || availableBytes === null || availableBytes <= totalBytes);
}
function validateDocker(value: unknown, heartbeatAt: number) {
  object(value);
  if (value.status !== "ok") {
    exact(value, "status");
    requireValid(value.status === "error" || value.status === "stale" || value.status === "unsupported");
    return;
  }
  exact(value, "status at containers truncated");
  requireValid(integer(value.at, Math.max(1, heartbeatAt - dockerMaxAgeMs), heartbeatAt));
  requireValid(typeof value.truncated === "boolean");
  requireValid(Array.isArray(value.containers) && value.containers.length <= dockerLimit);
  const names = new Set<string>();
  for (const container of value.containers) {
    object(container);
    exact(container, "name state health");
    const {name, state, health} = container;
    requireValid(typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name) && !names.has(name));
    names.add(name);
    requireValid(dockerStates.some(s => s === state));
    requireValid(health === undefined || dockerHealth.some(h => h === health));
  }
}
export function settings(fields: Fields, creating: boolean): Settings & {fingerprint?:string} {
  exact(fields, "name host heartbeatSeconds backupHours fingerprint");
  const {name, host, heartbeatSeconds, backupHours, fingerprint} = fields;
  requireValid(label(name) && label(host), "Use a project and server name of 1–48 characters.");
  requireValid(integer(heartbeatSeconds,60,3600) && integer(backupHours,0,720), "Check the reporting intervals.");
  requireValid(!creating && fingerprint === undefined || typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint),
    "Enter the 64-character agent fingerprint.");
  return {name, host, heartbeatSeconds, backupHours, fingerprint};
}
export function event(fields: Fields, now: number): Heartbeat | Job {
  const {id, at, type} = fields;
  requireValid(typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id));
  requireValid(integer(at,now - (type === "heartbeat" ? 600_000 : 7 * day),now + 60_000),"Event time outside allowed window.");
  if (type === "heartbeat") {
    exact(fields, "id at type cpu memory disk uptimeSeconds checks policy docker network");
    if (fields.network != null) validateNetwork(fields.network);
    if (fields.docker !== undefined) validateDocker(fields.docker, at);
    requireValid(fields.policy===undefined || validPolicy(fields.policy),"Invalid backup policy.");
    for (const n of [fields.cpu,fields.memory,fields.disk])
      requireValid(n === null || typeof n === "number" && n >= 0 && n <= 100);
    requireValid(fields.uptimeSeconds === null || integer(fields.uptimeSeconds));
    requireValid(Array.isArray(fields.checks) && fields.checks.length <= 24);
    const names = new Set<string>();
    for (const check of fields.checks) {
      object(check);
      exact(check,"name kind state latencyMs");
      requireValid(label(check.name) && /^[ -~]+$/.test(check.name) && !names.has(check.name));
      names.add(check.name);
      requireValid(typeof check.kind === "string" && ["http","tcp","service","container"].includes(check.kind));
      requireValid(typeof check.state === "string" && ["up","down","unknown"].includes(check.state));
      requireValid(check.latencyMs === undefined || typeof check.latencyMs === "number" && check.latencyMs >= 0 && check.latencyMs <= 60000);
    }
    return fields as unknown as Heartbeat;
  }
  exact(fields, "id at type snapshot status bytes durationMs error retainedBytes retainedCount capacity");
  requireValid(type === "backup" || type === "restore");
  requireValid(typeof fields.snapshot === "string" && /^[a-zA-Z0-9_.-]{1,96}$/.test(fields.snapshot));
  requireValid(fields.status === "success" && fields.error === undefined ||
    fields.status === "failure" && typeof fields.error === "string" && Object.hasOwn(failureHints,fields.error));
  requireValid(integer(fields.bytes) && integer(fields.durationMs));
  for (const field of [fields.retainedBytes, fields.retainedCount]) requireValid(field === undefined || integer(field));
  if (fields.capacity !== undefined) {
    requireValid(type === "backup" && fields.status === "success" &&
      (fields.retainedBytes !== undefined || fields.retainedCount !== undefined));
    validateCapacity(fields.capacity);
  }
  return fields as unknown as Job;
}
