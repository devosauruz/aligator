import { constants, lstat, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { configPath } from './reports.mjs';

const states = ['running', 'paused', 'restarting', 'exited', 'created', 'removing', 'dead', 'unknown'];
const healthStates = ['healthy', 'unhealthy', 'starting'];
export const maxContainers = 12;
export const maxInventoryBytes = 4096;

function check(condition) {
  if (!condition) throw new Error('Invalid Docker inventory');
}

export function containers(rows, limit = maxContainers) {
  check(Array.isArray(rows) && rows.length <= limit);
  const names = new Set();
  return rows.map(row => {
    check(row && Object.keys(row).every(key => ['name', 'state', 'health'].includes(key)));
    const { name, state, health } = row;
    check(typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(name) && !names.has(name));
    check(states.includes(state) && (health === undefined || healthStates.includes(health)));
    names.add(name);
    return health === undefined ? { name, state } : { name, state, health };
  });
}

// The producer owns the directory. A dedicated read-only group can include the agent.
export async function inventoryDirectory(path) {
  const dir = await lstat(path);
  check(dir.isDirectory() && !(dir.mode & 0o027));
  if (dir.uid !== process.getuid()) check(process.getgroups().includes(dir.gid));
  return dir;
}

async function readInventory(path) {
  check(configPath(path));
  const dir = await inventoryDirectory(dirname(path));
  check((await lstat(path)).isFile());
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    check(info.isFile() && info.nlink === 1 && info.uid === dir.uid && !(info.mode & 0o137));
    if (info.mode & 0o040) check(info.gid === dir.gid);
    check(info.size > 0 && info.size <= maxInventoryBytes);
    const bytes = Buffer.alloc(maxInventoryBytes + 1);
    const { bytesRead } = await file.read(bytes);
    check(bytesRead === info.size);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)));
  } finally {
    await file.close();
  }
}

export async function dockerInventory(path, now) {
  try {
    const report = await readInventory(path);
    const { status, at, truncated } = report;
    check(Number.isSafeInteger(at) && at > 0 && at <= now);
    if (now - at > 15 * 60_000) return { status: 'stale' };
    if (status === 'unsupported' || status === 'error') {
      check(Object.keys(report).length === 2);
      return { status };
    }
    check(status === 'ok' && typeof truncated === 'boolean' && Object.keys(report).length === 4);
    return { status, at, containers: containers(report.containers), truncated };
  } catch {
    // A malformed inventory must never break a heartbeat or disclose its contents.
    return { status: 'error' };
  }
}
