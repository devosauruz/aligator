import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storeJson } from './reports.mjs';

// Align intervals to UTC, then spread hosts deterministically across the jitter window.
export function nextSlot({ hourUtc, everyHours = 24, jitterSeconds = 300 }, fingerprint, now) {
  const period = everyHours * 3600000;
  const offset = hourUtc * 3600000 + (parseInt(fingerprint.slice(0, 8), 16) % (jitterSeconds + 1)) * 1000;
  return offset + Math.ceil((now - offset) / period) * period;
}

export async function scheduledRun(dir, schedule, fingerprint, perform, now = Date.now()) {
  const path = join(dir, '.schedule.json');
  const policy = JSON.stringify(schedule);
  let state;
  try { state = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (state?.policy !== policy) {
    state = { policy, due: nextSlot(schedule, fingerprint, now), verified: 0 };
    await storeJson(path, state);
  }
  if (state.due > now) return;
  // Reserve before starting. After a crash or outage never run a backlog of jobs.
  const previous = state.due;
  state.due = nextSlot(schedule, fingerprint, now + 1);
  await storeJson(path, state);
  if (now - previous > 3600000) {
    console.error('Missed the backup window. Run backup manually or wait for the next scheduled slot.');
    return;
  }
  const snapshot = await perform('backup');
  if (snapshot && schedule.verifyEveryDays && now - state.verified >= schedule.verifyEveryDays * 86400000) {
    if (await perform('verify', snapshot)) {
      state.verified = now;
      await storeJson(path, state);
    }
  }
}
