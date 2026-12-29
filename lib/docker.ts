export const dockerLimit = 12;
export const dockerMaxAgeMs = 15 * 60_000;
export const dockerStates = ["running", "paused", "restarting", "exited", "created", "removing", "dead", "unknown"] as const;
export const dockerHealth = ["healthy", "unhealthy", "starting"] as const;

export interface DockerContainer {
  name: string;
  state: typeof dockerStates[number];
  health?: typeof dockerHealth[number];
}

export type DockerInventory =
  | { status: "ok"; at: number; containers: DockerContainer[]; truncated: boolean }
  | { status: "error" | "stale" | "unsupported" };
