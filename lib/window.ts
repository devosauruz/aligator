import type { Dashboard, History, Project, Sample } from "./model";

export const binCount = 28;
export const binMs = 6 * 3_600_000;
export const clockSkewMs = 60_000;
export type BackupBin = { projectId: string; bin: number; ok: number; failed: number; bytes: number };
export type LoadBin = { cpu: number | null; memory: number | null; cpuCount: number; memoryCount: number };
export type ProjectLoad = LoadBin & { projectId: string; bin: number };

export function loadWindow(projects: Pick<Project, "id">[], bins: ProjectLoad[]): Dashboard["loadWindow"] {
  const result = Object.fromEntries(projects.map(({ id }) => [id, Array<LoadBin | null>(binCount).fill(null)]));
  for (const { projectId, bin, cpu, memory, cpuCount, memoryCount } of bins) {
    const target = result[projectId];
    if (!target || (!cpuCount && !memoryCount)) continue;
    target[bin] = { cpu, memory, cpuCount, memoryCount };
  }
  return result;
}

export function sampleLoadWindow(projects: Project[], now: number, sampleHours: number,
  readings: (project: Project) => Sample[]): Dashboard["loadWindow"] {
  const start = now - binCount * binMs;
  const cutoff = now - sampleHours * 3_600_000;
  const result = loadWindow(projects, []);
  for (const project of projects) {
    const bins = result[project.id];
    for (const {at, cpu, memory} of readings(project)) {
      if (at < cutoff || at > now + clockSkewMs || (cpu === null && memory === null)) continue;
      const index = Math.min(binCount - 1, Math.floor((at - start) / binMs));
      const bin = bins[index] ??= { cpu:null, memory:null, cpuCount:0, memoryCount:0 };
      if (cpu !== null) {
        bin.cpu = Math.max(cpu, bin.cpu ?? cpu);
        bin.cpuCount++;
      }
      if (memory !== null) {
        bin.memory = Math.max(memory, bin.memory ?? memory);
        bin.memoryCount++;
      }
    }
  }
  return result;
}

export function backupWindow(projects: Pick<Project, "id">[], bins: BackupBin[]): Dashboard["backupWindow"] {
  const result = Object.fromEntries(projects.map(({ id }) => [
    id, Array.from({ length: binCount }, () => ({ ok: 0, failed: 0, bytes: 0 })),
  ]));
  for (const { projectId, bin, ok, failed, bytes } of bins) {
    const target = result[projectId]?.[bin];
    if (!target) continue;
    target.ok += ok;
    target.failed += failed;
    target.bytes += bytes;
  }
  return result;
}

// Only the sample adapter has a complete event list in memory.
export function sampleBins(events: History[], now: number): BackupBin[] {
  const start = now - binCount * binMs;
  return events.filter(job => job.type === "backup" && job.at >= start && job.at <= now + clockSkewMs)
    .map(job => ({
      projectId: job.projectId,
      bin: Math.min(binCount - 1, Math.floor((job.at - start) / binMs)),
      ok: Number(job.status === "success"),
      failed: Number(job.status === "failure"),
      bytes: job.status === "success" ? job.bytes ?? 0 : 0,
    }));
}
