import { execFile } from 'node:child_process';
import { readFile, statfs } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { cpus, freemem, totalmem, uptime } from 'node:os';
import { isAbsolute } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

function valid(condition, field) {
  if (!condition) throw new Error('Invalid ' + field, { cause: 'settings' });
}

export function scheduleSettings(schedule) {
  valid(schedule && typeof schedule === 'object' && !Array.isArray(schedule) &&
    Object.keys(schedule).every(key => ['hourUtc', 'everyHours', 'jitterSeconds', 'verifyEveryDays'].includes(key)), 'schedule');
  const { hourUtc, everyHours = 24, jitterSeconds = 300, verifyEveryDays } = schedule;
  valid(Number.isInteger(hourUtc) && hourUtc >= 0 && hourUtc < 24, 'schedule.hourUtc');
  valid(Number.isInteger(everyHours) && everyHours >= 1 && everyHours <= 720, 'schedule.everyHours');
  valid(Number.isInteger(jitterSeconds) && jitterSeconds >= 0 && jitterSeconds <= 1800, 'schedule.jitterSeconds');
  valid(verifyEveryDays === undefined || Number.isInteger(verifyEveryDays) && verifyEveryDays >= 1 && verifyEveryDays <= 90,
    'schedule.verifyEveryDays');
  return { hourUtc, everyHours, jitterSeconds, ...(verifyEveryDays === undefined ? {} : { verifyEveryDays }) };
}

export function settings(input) {
  valid(input && typeof input === 'object' && !Array.isArray(input), 'settings');
  const fields = ['endpoint', 'diskPath', 'heartbeatSeconds', 'timeoutMs', 'concurrency', 'checks', 'backup', 'schedule', 'dockerInventoryPath', 'networkInventory'];
  valid(Object.keys(input).every(key => fields.includes(key)), 'settings field');
  const options = {
    diskPath: '/', heartbeatSeconds: 300, timeoutMs: 1500, concurrency: 1,
    checks: [], networkInventory: false, ...input,
  };
  const { diskPath, heartbeatSeconds, timeoutMs, concurrency, checks, schedule } = options;
  valid(typeof diskPath === 'string' && isAbsolute(diskPath), 'diskPath');
  valid(typeof options.networkInventory === 'boolean', 'networkInventory');
  valid(Number.isInteger(heartbeatSeconds) && heartbeatSeconds >= 60 && heartbeatSeconds <= 3600, 'heartbeatSeconds');
  valid(Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 3000, 'timeoutMs');
  valid([1, 2, 3, 4].includes(concurrency), 'concurrency');
  valid(Array.isArray(checks) && checks.length <= 24, 'checks');
  valid(Math.ceil(checks.length / concurrency) * timeoutMs <= heartbeatSeconds * 500, 'check time budget');
  const names = new Set();
  for (const check of checks) {
    valid(check && typeof check === 'object', 'check');
    const { kind, name, unit, port, path } = check;
    valid(['http', 'tcp', 'container', 'service'].includes(kind), 'check kind');
    valid(typeof name === 'string' && /^[ -~]{1,48}$/.test(name) && name.trim() === name && !names.has(name), 'check name');
    names.add(name);
    valid(Object.keys(check).every(key => ['name', 'kind', 'port', 'path', 'unit'].includes(key)), 'check field');
    if (unit !== undefined) {
      valid((kind === 'service' || kind === 'container') && port === undefined && path === undefined &&
        typeof unit === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,95}\.service$/.test(unit), 'unit');
    } else {
      valid(Number.isInteger(port) && port >= 1 && port <= 65535, 'check port');
      if (kind === 'http' || path !== undefined) {
        valid(kind !== 'tcp' && typeof path === 'string' && /^\/[a-zA-Z0-9_./~-]{0,255}$/.test(path) &&
          !path.includes('//') && !path.includes('..'), 'readiness path');
      }
    }
  }
  if (schedule !== undefined) {
    valid(options.backup, 'schedule');
    scheduleSettings(schedule);
  }
  return options;
}

function percent(used, total) {
  if (!Number.isFinite(used) || !(total > 0) || used < 0 || used > total) return null;
  return Math.round(used * 1000 / total) / 10;
}

export function parseCpu(text) {
  // guest and guest_nice are already included in user and nice.
  const ticks = text.split('\n', 1)[0].trim().split(/\s+/).slice(1, 9).map(Number);
  return { idle: ticks[3] + ticks[4], total: ticks.reduce((a, b) => a + b, 0) };
}

async function cpuTicks() {
  if (process.platform === 'linux') return parseCpu(await readFile('/proc/stat', 'utf8'));
  return cpus().reduce(({ idle, total }, { times }) => ({
    idle: idle + times.idle, total: total + Object.values(times).reduce((a, b) => a + b, 0),
  }), { idle: 0, total: 0 });
}

async function cpuSample() {
  const before = await cpuTicks();
  await wait(250);
  const after = await cpuTicks();
  const delta = after.total - before.total;
  return percent(delta - (after.idle - before.idle), delta);
}

async function memorySample() {
  if (process.platform !== 'linux') return percent(totalmem() - freemem(), totalmem());
  const info = await readFile('/proc/meminfo', 'utf8');
  const total = Number(/^MemTotal:\s+(\d+)/m.exec(info)?.[1]);
  const free = Number(/^MemAvailable:\s+(\d+)/m.exec(info)?.[1]);
  return percent(total - free, total);
}

async function diskSample(path) {
  const { blocks, bavail } = await statfs(path);
  return percent(blocks - bavail, blocks);
}

export function serviceState(output) {
  const fields = new Set(output.trim().split('\n'));
  if (!fields.has('LoadState=loaded')) return 'unknown';
  if (fields.has('ActiveState=active') || fields.has('ActiveState=reloading')) return 'up';
  return fields.has('ActiveState=failed') || fields.has('ActiveState=inactive') ? 'down' : 'unknown';
}

async function checkState({ unit, port, path }, timeoutMs) {
  if (unit) {
    // No shell, no user command, no unit details or output copied into telemetry.
    const { stdout } = await exec('/usr/bin/systemctl',
      ['show', '--property=LoadState,ActiveState', '--no-pager', '--', unit],
      { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024, env: { LANG: 'C' } });
    return serviceState(stdout);
  }
  return new Promise(resolve => {
    const options = { host: '127.0.0.1', port, signal: AbortSignal.timeout(timeoutMs) };
    if (path !== undefined) {
      const req = request({ ...options, path, agent: false, maxHeaderSize: 8192 }, res => {
        res.destroy(); // Only HTTP status matters. Never follow a redirect or consume the body.
        resolve(res.statusCode >= 200 && res.statusCode < 300 ? 'up' : 'down');
      });
      req.once('error', () => resolve('down'));
      req.end();
    } else {
      const socket = connect(options);
      socket.once('error', () => resolve('down'));
      socket.once('connect', () => { socket.destroy(); resolve('up'); });
    }
  });
}

async function probe({ kind, name, ...target }, timeoutMs) {
  const start = performance.now();
  const state = await checkState(target, timeoutMs).catch(() => 'unknown');
  const result = { kind, name, state };
  if (target.port !== undefined) result.latencyMs = Math.min(60000, Math.round(performance.now() - start));
  return result;
}

async function runChecks({ checks, timeoutMs, concurrency }) {
  const results = [];
  for (let i = 0; i < checks.length; i += concurrency) {
    const batch = checks.slice(i, i + concurrency).map(check => probe(check, timeoutMs));
    results.push(...await Promise.all(batch));
  }
  return results;
}

export async function collect(options) {
  const [cpu, memory, disk, checks] = await Promise.all([
    cpuSample().catch(() => null),
    memorySample().catch(() => null),
    diskSample(options.diskPath).catch(() => null),
    runChecks(options),
  ]);
  return { cpu, memory, disk, uptimeSeconds: Math.floor(uptime()), checks };
}
