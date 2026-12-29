import { constants, open, readFile } from 'node:fs/promises';
import { configuredKeep } from './backup.mjs';
import { scheduleSettings, settings } from './checks.mjs';
import { privatePath, storeJson } from './reports.mjs';

function invalid(message) {
  throw new Error(message, { cause: 'settings' });
}

export function reportedPolicy({ backup, schedule }) {
  if (!backup) return;
  try {
    const keep = configuredKeep(backup);
    return { version: 1, keep, schedule: schedule === undefined ? null : scheduleSettings(schedule) };
  } catch {
    // A restore-only or incomplete config must not appear as a known backup policy.
    return undefined;
  }
}

async function readPolicy(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o022 || info.size > 4096) {
      invalid('Use a regular policy file you own, at most 4 KiB, without group or public write access.');
    }
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== info.size) invalid('Policy file changed during review.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
    const policy = JSON.parse(text);
    const { version, keep, schedule } = policy ?? {};
    // In this numeric-only format a colon occurs once per field. Reject duplicate
    // keys that JSON.parse would silently collapse, including escaped spellings.
    const fieldCount = 3 + Object.keys(schedule ?? {}).length;
    if (version !== 1 || Object.keys(policy).length !== 3 || text.split(':').length - 1 !== fieldCount ||
        !Number.isInteger(keep) || keep < 2 || keep > 90 ||
        (schedule !== null && (schedule?.everyHours === undefined || schedule?.jitterSeconds === undefined))) {
      invalid('Expected a version 1 backup policy with keep (2–90) and a complete schedule or null.');
    }
    return { version, keep, schedule: schedule === null ? null : scheduleSettings(schedule) };
  } finally {
    await handle.close();
  }
}

export async function reviewPolicy(config, original, file, apply) {
  const input = JSON.parse(original);
  const current = reportedPolicy(settings(input));
  if (!current) invalid('Configure a valid backup source, state directory and destination before using a policy.');
  let proposed;
  try {
    proposed = await readPolicy(file);
  } catch (error) {
    if (error.cause === 'settings') throw error;
    invalid('Cannot read policy. Check its JSON, permissions and file type.');
  }
  console.log('Current:', JSON.stringify(current));
  console.log('Proposed:', JSON.stringify(proposed));
  console.log('Retention can remove older snapshots on the next successful backup. No backup or deletion runs now.');
  console.log(proposed.schedule ? 'Scheduled backups and any restore drills consume disk space and transfer bandwidth.'
    : 'Automatic backups and restore drills will be disabled.');
  if (!apply) return console.log('Preview only. Review the policy, then repeat with --apply and restart only the Aligator agent.');

  input.backup.keep = proposed.keep;
  if (proposed.schedule === null) delete input.schedule;
  else input.schedule = proposed.schedule;
  await privatePath(config);
  if (original !== await readFile(config, 'utf8')) invalid('Config changed. Preview the policy again.');
  await storeJson(config, input);
  console.log('Policy applied. Restart only the Aligator agent to use the new settings.');
}
