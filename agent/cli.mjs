import { randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { BackupError, idPattern } from './archive.mjs';
import * as vault from './backup.mjs';
import { collect, settings } from './checks.mjs';
import { networkInventory } from './network.mjs';
import { dockerInventory } from './docker.mjs';
import { reportedPolicy, reviewPolicy } from './policy.mjs';
import {
  configPath, enqueue, fingerprint, flush, initialize, newIdentity, post, privatePath, readIdentity,
} from './reports.mjs';
import { scheduledRun } from './schedule.mjs';

process.umask(0o077);

const usage = 'node agent/cli.mjs init|digest|rotate|heartbeat|run|flush|init-key|backup|list|verify|restore --config /absolute/new-dir/config.json [--endpoint https://api.example.org] [--local-http] [--snapshot ID] [--destination /path] [--offline]\nnode agent/cli.mjs policy --config /absolute/config.json --file /absolute/aligator-policy.json [--apply]';

function requireOption(condition, message = usage) {
  if (!condition) throw new Error(message, { cause: 'settings' });
}

function reportError(error) {
  // Raw errors can include paths, request data, credentials or child-process output.
  if (error instanceof BackupError && errors.has(error.code)) return console.error('Storage error: ' + error.code);
  console.error(error?.cause === 'settings' ? error.message : 'Agent error. Check the config file, private state directory and permissions.');
}

function options() {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true, tokens: true,
    options: {
      config: { type: 'string' }, endpoint: { type: 'string' }, 'local-http': { type: 'boolean' },
      snapshot: { type: 'string' }, destination: { type: 'string' }, offline: { type: 'boolean' },
      file: { type: 'string' }, apply: { type: 'boolean' },
    },
  });
  const [command] = positionals;
  const { config, snapshot, destination, offline, endpoint, 'local-http': localHttp } = values;
  requireOption(positionals.length === 1 && configPath(config));
  if (command === 'policy') {
    const keys = tokens.filter(token => token.kind === 'option').map(token => token.name);
    requireOption(keys.every(key => ['config', 'file', 'apply'].includes(key)) && keys.length === new Set(keys).size);
    requireOption(values.file && isAbsolute(values.file));
    return { command, config, file: values.file, apply: values.apply, dir: dirname(config) };
  }
  requireOption(values.file === undefined && !values.apply);
  requireOption(command === 'init' ? endpoint : !endpoint && !localHttp);
  requireOption(['restore', 'verify'].includes(command) ? snapshot && idPattern.test(snapshot) : !snapshot);
  requireOption(command === 'restore' ? destination && isAbsolute(destination) : !destination);
  requireOption(!offline || ['backup', 'verify', 'restore'].includes(command));
  return { command, config, snapshot, destination, offline, endpoint, localHttp, dir: dirname(config) };
}

const errors = new Set(['config', 'busy', 'source', 'capacity', 'transfer', 'integrity', 'retention', 'destination', 'storage', 'timeout', 'other']);

async function operate(command, config, snapshot, destination, dir) {
  const id = randomUUID();
  const start = Date.now();
  const type = command === 'backup' ? 'backup' : 'restore';
  let result;
  try {
    if (command === 'backup') {
      const source = await realpath(config.source).catch(() => null);
      if (source) {
        const distance = relative(source, await realpath(dir));
        if (distance !== '..' && !distance.startsWith('../')) throw new BackupError('config');
      }
    }
    result = await vault[command](config, snapshot, destination);
  } catch (error) {
    const reference = error.snapshotId || snapshot || id;
    return {
      type, id, snapshot: reference, at: Date.now(), durationMs: Math.max(0, Date.now() - start),
      status: 'failure', bytes: 0, error: errors.has(error.code) ? error.code : 'other',
    };
  }
  const { snapshotId, bytes, retainedCount, retainedBytes, capacity } = result;
  return {
    type, id, snapshot: snapshotId, at: Date.now(), durationMs: Math.max(0, Date.now() - start),
    status: 'success', bytes, retainedCount, retainedBytes, capacity,
  };
}

async function main() {
  const { command, config, snapshot, destination, offline, endpoint, localHttp, dir, file, apply } = options();
  if (command === 'init') {
    console.log(await initialize(config, endpoint, localHttp));
    return;
  }

  await privatePath(dir, true);
  await privatePath(config);
  const original = await readFile(config, 'utf8');
  if (command === 'policy') return reviewPolicy(config, original, file, apply);
  const input = JSON.parse(original);
  if (['backup', 'restore', 'verify', 'init-key', 'list'].includes(command)) {
    requireOption(input?.backup?.stateDir, 'Configure backup.stateDir first.');
  }
  if (command === 'init-key' || command === 'list') {
    if (command === 'init-key') {
      await vault.initBackupKey(input.backup);
      console.log('Backup key created. Store an offline copy before backing up.');
    } else {
      console.log(JSON.stringify(await vault.listSnapshots(input.backup)));
    }
    return;
  }

  const identity = offline ? null : await readIdentity(dir, input);
  if (command === 'digest') return console.log(fingerprint(identity.token));
  if (command === 'rotate') return console.log(await newIdentity(dir, identity.endpoint, identity.localHttp));

  async function sendPending() {
    const { pending, status } = await flush(dir, identity);
    if (pending || status !== 'accepted') {
      console.error('Event delivery ' + status + '. Pending records: ' + pending + '. Check outbox and retry with flush.');
      if (command !== 'run') process.exitCode = 2;
    } else if (command === 'flush') console.log('No pending events.');
  }

  let delivering;
  function deliver() {
    // A completed backup can arrive while the timer is retrying older events.
    delivering = (delivering ?? Promise.resolve()).then(sendPending, sendPending);
    return delivering;
  }

  async function perform(action, reference) {
    const event = await operate(action, input.backup, reference, destination, dir);
    // Capacity is for the authenticated inventory, not service logs.
    const { capacity, ...summary } = event;
    console.log(JSON.stringify(summary));
    if (identity) {
      try {
        await enqueue(dir, event);
      } catch {
        console.error('Could not persist the event. Check outbox capacity and state directory permissions.');
        const response = await post(identity, event);
        if (response.status !== 'accepted') console.error('Failed to report this operation. No local retry available.');
        if (command !== 'run') process.exitCode = 2;
        return event.status === 'success' ? event.snapshot : null;
      }
      await deliver();
    }
    return event.status === 'success' ? event.snapshot : null;
  }

  if (command === 'flush') return deliver();
  if (['backup', 'restore', 'verify'].includes(command)) {
    if (!await perform(command, snapshot)) process.exitCode = 1;
    return;
  }

  requireOption(['heartbeat', 'run'].includes(command));
  const opts = settings(input);
  const policy = reportedPolicy(opts);
  async function heartbeat() {
    const sample = await collect(opts);
    const event = { type: 'heartbeat', id: randomUUID(), at: Date.now(), ...sample, policy };
    if (opts.dockerInventoryPath !== undefined) {
      event.docker = await dockerInventory(opts.dockerInventoryPath, event.at);
    }
    if (opts.networkInventory === true) {
      event.network = await networkInventory().catch(() => null);
    }
    const reply = await post(identity, event);
    if (reply.status !== 'accepted') {
      console.error('Heartbeat ' + reply.status + '. Check enrollment, endpoint and clock.');
      if (command === 'heartbeat') process.exitCode = 2;
    } else if (command === 'heartbeat') console.log('Heartbeat accepted.');
  }
  if (command === 'heartbeat') return heartbeat();

  // Independent loops keep heartbeats flowing during a transfer. No overlapping work per loop.
  const timers = [];
  function repeat(task, period) {
    let busy = false;
    async function tick() {
      if (busy) return;
      busy = true;
      try { await task(); } catch (error) { reportError(error); }
      finally { busy = false; }
    }
    void tick();
    timers.push(setInterval(tick, period));
  }
  repeat(heartbeat, opts.heartbeatSeconds * 1000);
  repeat(deliver, opts.heartbeatSeconds * 1000);
  if (opts.schedule) repeat(() => scheduledRun(dir, opts.schedule, fingerprint(identity.token), perform), 30000);
  // Allow an in-flight transfer or restore to finish and release its lock.
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => timers.forEach(clearInterval));
}

main().catch(error => {
  reportError(error);
  process.exitCode = 1;
});
