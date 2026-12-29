import type { BackupPolicy, InstanceSettings, WebhookState } from "./settings";
import type { DockerInventory } from "./docker";

export type Check = {
  name: string;
  kind: "http" | "tcp" | "container" | "service";
  state: "up" | "down" | "unknown";
  latencyMs?: number;
};
export interface NetworkInventory {
  platform: "linux" | "darwin" | "other";
  arch: "x64" | "arm64" | "other";
  addresses: string[] | null;
  listeners: {protocol:"tcp"|"udp";address:string;port:number}[] | null;
  truncated: boolean;
}

export interface VaultCapacity {
  scope: "filesystem" | "drive";
  totalBytes: number | null;
  availableBytes: number | null;
}

interface Report { id: string; at: number }
export interface Heartbeat extends Report {
  type: "heartbeat";
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  uptimeSeconds: number | null;
  checks: Check[];
  policy?: BackupPolicy;
  docker?: DockerInventory;
  network?: NetworkInventory | null;
}
export const failureHints = {
  config: "Review the agent settings and file permissions.",
  busy: "Another job held the backup lock. Check for overlapping runs.",
  source: "Check source permissions and whether files changed during capture.",
  capacity: "Check free space and the configured size limits.",
  transfer: "Check the storage connection, quota and upload limits.",
  integrity: "Integrity check failed. Preserve the snapshot and test a different copy.",
  retention: "Inspect the storage inventory before retrying retention.",
  destination: "Choose a new restore path on a disk with enough free space.",
  storage: "Check the storage path, access and quota.",
  timeout: "Check the time limit, available bandwidth and workload.",
  other: "Check the local job result on the server.",
};
export interface Job extends Report {
  type: "backup" | "restore";
  snapshot: string;
  status: "success" | "failure";
  bytes: number;
  durationMs: number;
  error?: keyof typeof failureHints;
  retainedBytes?: number;
  capacity?: VaultCapacity;
  retainedCount?: number;
}
export interface Availability {
  kind: Check["kind"];
  name: string;
  up: number;
  down: number;
  unknown: number;
}
export type Sample = Pick<Heartbeat, "at" | "cpu" | "memory" | "disk">;
export type History = Job & { projectId: string };
export interface Settings {
  name: string;
  host: string;
  heartbeatSeconds: number;
  backupHours: number;
}
export interface Enrollment extends Settings {
  id: string;
  expires: number;
  approvedBy: string;
  prefix: string;
}
export const serverColors = ["Iris","Sky","Turquoise","Lilac","Rose","Sand"] as const;
export type ServerColor = typeof serverColors[number];
export function isServerColor(value:unknown):value is ServerColor {
  return serverColors.some(color=>color===value);
}

export interface Project extends Settings {
  color?: ServerColor | null;
  revoked?: number | null;
  approvedBy?: string;
  id: string;
  created: number;
  heartbeat: Heartbeat | null;
  backup: Job | null;
  success: Job | null;
  restore: Job | null;
  verification: Job | null;
  inventory: Job | null;
}
export interface Alert {
  id: string;
  projectId: string;
  reason: string;
  title: string;
  detail: string;
  opened: number;
  resolved: number | null;
  acknowledged: number | null;
}
export interface Dashboard {
  backupWindow: Record<string, Array<{ ok: number; failed: number; bytes: number }>>;
  loadWindow: Record<string, Array<import("./window").LoadBin | null>>;
  email: string;
  now: number;
  projects: Project[];
  events: History[];
  alerts: Alert[];
  notifications: boolean;
  webhook: WebhookState;
  settings: InstanceSettings;
  pending: Enrollment[];
}
export const hour = 3_600_000;
export const day = 24 * hour;

export function storageSummary(projects: Project[]) {
  const sized=projects.filter(p=>p.inventory?.retainedBytes!=null);
  const counted=projects.filter(p=>p.inventory?.retainedCount!=null);
  const total=sized.reduce((sum,p)=>sum+p.inventory!.retainedBytes!,0);
  const count=counted.length?counted.reduce((sum,p)=>sum+p.inventory!.retainedCount!,0):null;
  const largest=sized.reduce<Project|undefined>((leader,p)=>
    !leader||p.inventory!.retainedBytes!>leader.inventory!.retainedBytes!?p:leader,undefined);
  return {reporting:sized.length,counted:counted.length,total,count,largest};
}

export function serverState(p: Project, now: number) {
  if (p.revoked) return "Revoked";
  const elapsed = now - (p.heartbeat?.at ?? p.created);
  if (elapsed >= p.heartbeatSeconds * 3000) return "Stale";
  if (!p.heartbeat) return "Waiting";
  if (p.heartbeat.checks.some(c => c.state !== "up")) return "Degraded";
  return "Online";
}
export function backupState(p: Project, now: number) {
  if (p.backup?.status === "failure") return "Failed";
  if (p.backupHours && now - (p.success?.at ?? p.created) > p.backupHours * hour) return "Overdue";
  if (p.success) return "Successful";
  return p.backupHours ? "Pending" : "No backups";
}
function latestBackupTest({success, verification}: Project) {
  if (!success || verification?.snapshot !== success.snapshot || verification.at < success.at) return null;
  return verification;
}
export function recoveryState(p: Project) {
  const test = latestBackupTest(p);
  if (!test) return "Untested";
  return test.status === "success" ? "Restore tested" : "Restore failed";
}
export function problems(p: Project, now: number, diskPercent=90) {
  const result: Pick<Alert, "reason" | "title" | "detail">[] = [];
  if (p.revoked) return result;
  const add = (reason: string, title: string, detail: string) => result.push({reason, title, detail});
  if (serverState(p, now) === "Stale") {
    add("stale", "Heartbeat missing", "Three check-ins missed. Check the agent and network.");
  } else if (p.heartbeat) {
    if ((p.heartbeat.disk ?? 0) >= diskPercent) add("disk", diskPercent>=90?"Disk almost full":"Disk usage warning", `At least ${diskPercent}% of disk space is in use.`);
    for (const check of p.heartbeat.checks) if (check.state !== "up") {
      add("check:"+check.name, check.name + (check.state === "down" ? " is down" : " is unknown"),
        "Inspect the " + check.kind + " check on the server.");
    }
  }
  if (backupState(p, now) === "Overdue")
    add("overdue", "Backup overdue", "No successful backup within the expected window.");
  // One restore incident per project. A different snapshot cannot clear a failed current test.
  const verification = latestBackupTest(p);
  const restore = verification?.status === "failure" ? verification : p.restore;
  for (const job of [p.backup, restore]) {
    if (job?.status === "failure") add(job.type, job.type === "backup" ? "Backup failed" : "Restore failed",
      failureHints[job.error ?? "other"]);
  }
  return result;
}
