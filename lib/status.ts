export const jobsPerHour = 30;
export const sampleIntervalMs = 45_000;

export interface InstanceStatus {
  now: number;
  lastSweep: number | null;
  sizeBytes: number | null;
  samples24h: number;
  jobs24h: number;
  projects: {
    id: string;
    jobs1h: number;
    /** Latest receipt within the last 24 hours, regardless of the agent clock. */
    lastSampleReceived: number | null;
  }[];
  webhook: {
    queued: number;
    exhausted: number;
    lastSent: number | null;
  };
}
