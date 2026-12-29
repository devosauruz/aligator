import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { cli, directory, loopback, accept } from './agent-fixture.mjs';
import { collect, parseCpu, serviceState, settings } from '../agent/checks.mjs';
import { apiOrigin, enqueue, fingerprint, flush, newIdentity, post, readIdentity } from '../agent/reports.mjs';
import { nextSlot, scheduledRun } from '../agent/schedule.mjs';

test('only origin-bound HTTPS or explicit local test HTTP may receive events', () => {
  assert.equal(apiOrigin('https://api.example.org'), 'https://api.example.org');
  for (const url of [
    'http://example.org', 'https://user:pass@example.org', 'https://example.org/private',
    'https://example.org#header', 'file:///etc', 'http://localhost', 'http://127.0.0.1:3210@attacker.org',
  ]) assert.throws(() => apiOrigin(url, true));
  assert.throws(() => apiOrigin('http://127.0.0.1'));
});

test('bounded, explicit health checks never follow redirects or send probe details', async t => {
  const paths = [];
  const endpoint = await loopback(t, (req, res) => {
    paths.push(req.url);
    if (req.url === '/stall') return;
    if (req.url === '/redirect') res.writeHead(302, { location: '/wrong' });
    res.end('private response');
  });
  const port = Number(new URL(endpoint).port);
  const sample = await collect(settings({
    checks: [
      { name: 'API', kind: 'container', port, path: '/ready' },
      { name: 'Cache', kind: 'service', port },
      { name: 'Redirect', kind: 'http', port, path: '/redirect' },
      { name: 'Slow', kind: 'http', port, path: '/stall' },
      { name: 'Port', kind: 'tcp', port },
    ],
    timeoutMs: 350, concurrency: 1,
  }));
  assert.deepEqual(paths, ['/ready', '/redirect', '/stall']);
  assert.deepEqual(sample.checks.map(check => check.state), ['up', 'up', 'down', 'down', 'up']);
  for (const check of sample.checks) {
    assert.deepEqual(Object.keys(check).sort(), ['kind', 'latencyMs', 'name', 'state']);
  }
  for (const value of [sample.cpu, sample.disk, sample.memory]) assert.ok(value === null || value >= 0 && value <= 100);
  assert.ok(sample.uptimeSeconds >= 0);
  assert.deepEqual(parseCpu('cpu 10 2 3 100 5 4 6 1 2 1\ncpu0 50'), { total: 131, idle: 105 });
  assert.equal(serviceState('LoadState=loaded\nActiveState=failed'), 'down');
  assert.equal(serviceState('ActiveState=active\nLoadState=not-found'), 'unknown');
  assert.equal(serviceState('LoadState=loaded\nActiveState=active'), 'up');
});

test('invalid, arbitrary or excessive probes are rejected before dispatch', () => {
  const http = { name: 'Worker', kind: 'http', path: '/live', port: 3000 };
  for (const bad of [
    { heartbeatSeconds: 1 }, { concurrency: 5 }, { timeoutMs: 9000 },
    { checks: Array(25).fill(http) }, { checks: [http, http] },
    { heartbeatSeconds: 60, timeoutMs: 3000, checks: Array.from({ length: 11 }, (_, i) => ({ ...http, name: String(i) })) },
    { checks: [{ ...http, path: '//private' }] }, { checks: [{ ...http, host: '10.0.0.1' }] },
    { checks: [{ kind: 'service', name: 'service', unit: '--bad.service' }] },
    { checks: [{ kind: 'service', name: 'service', unit: 'bad;command.service' }] },
    { backup: {}, schedule: { hourUtc: 0, everyHours: 0 } },
  ]) assert.throws(() => settings(bad));
});

test('CLI pins the endpoint, keeps the raw secret private and rotates it', async t => {
  const dir = await directory(t);
  const root = join(dir, 'new');
  const config = join(root, 'config.json');
  const events = [];
  const endpoint = await loopback(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    events.push({ digest: fingerprint(req.headers.authorization.slice(7)), path: req.url, data: JSON.parse(body) });
    accept(res);
  });
  await assert.rejects(cli(config, 'init', '--endpoint', endpoint));
  const { stdout } = await cli(config, 'init', '--endpoint', endpoint, '--local-http');
  const digest = stdout.trim();
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  assert.equal((await stat(join(root, '.identity.json'))).mode & 0o777, 0o600);
  assert.equal((await cli(config, 'digest')).stdout.trim(), digest);
  await assert.rejects(cli(config, 'init', '--endpoint', endpoint, '--local-http'));
  await cli(config, 'heartbeat');
  assert.equal(events[0].digest, digest);
  assert.equal(events[0].path, '/api/v1/events');
  assert.equal(events[0].data.type, 'heartbeat');
  assert.deepEqual(events[0].data.checks, []);
  assert.notEqual((await cli(config, 'rotate')).stdout.trim(), digest);
  await writeFile(config, JSON.stringify({ endpoint: 'http://127.0.0.1:1' }));
  await assert.rejects(cli(config, 'heartbeat'), /does not match/);
  await chmod(config, 0o644);
  await assert.rejects(cli(config, 'heartbeat'), /permissions/);
});

test('daemon delivers queued metadata, samples the host and drains before shutdown', { timeout: 10000 }, async t => {
  const root = await directory(t);
  const dir = join(root, 'agent');
  const config = join(dir, 'config.json');
  const types = [];
  const delivered = Promise.withResolvers();
  const endpoint = await loopback(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    types.push(JSON.parse(body).type);
    accept(res);
    if (types.length === 2) delivered.resolve();
  });
  await cli(config, 'init', '--endpoint', endpoint, '--local-http');
  await enqueue(dir, { id: randomUUID(), at: Date.now(), type: 'backup' });
  const child = spawn(process.execPath, ['agent/cli.mjs', 'run', '--config', config], { stdio: 'ignore' });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const stopped = once(child, 'exit');
  await Promise.race([delivered.promise, stopped.then(() => assert.fail('agent exited early'))]);
  child.kill('SIGTERM');
  assert.deepEqual(await stopped, [0, null]);
  assert.deepEqual(types.sort(), ['backup', 'heartbeat']);
  assert.deepEqual(await readdir(join(dir, 'outbox')), []);
});

test('backoff survives restarts, retries preserve UUIDs, permanent failures do not block the queue', async t => {
  const dir = await directory(t);
  const attempts = [];
  const endpoint = await loopback(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    attempts.push(JSON.parse(body).id);
    if (attempts.length === 1) {
      res.writeHead(429, { 'Retry-After': 60 });
      return res.end();
    }
    if (attempts.length === 3) { res.writeHead(422); return res.end(); }
    accept(res);
  });
  await newIdentity(dir, endpoint, true);
  const identity = await readIdentity(dir, { endpoint });
  const now = Date.now();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, id] of ids.entries()) await enqueue(dir, { id, at: now + i });
  assert.equal((await flush(dir, identity, now)).status, 'rate-limited');
  assert.equal((await flush(dir, identity, now + 50000)).status, 'backoff');
  const restarted = await readIdentity(dir, { endpoint });
  assert.deepEqual(await flush(dir, restarted, now + 90000), { pending: 0, status: 'rejected' });
  assert.deepEqual(attempts, [ids[0], ...ids]);
  assert.match((await readdir(join(dir, 'outbox')))[0], /\.failed$/);
  await enqueue(dir, { id: randomUUID(), at: now });
  assert.equal((await flush(dir, restarted, now + 8 * 86400000)).status, 'expired');
});

test('credentialed reports reject redirects and static HTML successes', async t => {
  let n = 0;
  const endpoint = await loopback(t, (req, res) => {
    if (++n === 1) res.writeHead(307, { location: '/other' });
    res.end('<html>OK</html>');
  });
  const identity = { token: 'local-only', endpoint, localHttp: true };
  for (const id of [1, 2]) assert.equal((await post(identity, { id })).status, 'unavailable');
  assert.equal(n, 2);
});

test('UTC schedule spreads agents, reserves slots across restart and verifies only on successful backup', async t => {
  const dir = await directory(t);
  const day = 86400000;
  const policy = { hourUtc: 2, everyHours: 24, jitterSeconds: 0, verifyEveryDays: 2 };
  const start = Date.UTC(2026, 5, 10, 2);
  const key = '00000039';
  assert.equal(nextSlot({ ...policy, jitterSeconds: 100 }, key, start), start + 57000);
  const work = [];
  const run = (time, backup = 'snap') => scheduledRun(dir, policy, key, async (type, snapshot) => {
    work.push([type, snapshot]);
    return type === 'backup' ? backup : snapshot;
  }, time);
  await run(start - 5);
  await run(start);
  await run(start + 10);
  await run(start + day);
  await run(start + 2 * day, null);
  await run(start + 3 * day);
  assert.deepEqual(work.map(([type]) => type), ['backup', 'verify', 'backup', 'backup', 'backup', 'verify']);
  assert.equal(work[1][1], 'snap');
});

test('CLI backup, restore drill and failure reach a loopback API without leaking source files or secrets', async t => {
  const dir = await directory(t);
  const config = join(dir, 'agent', 'config.json');
  const events = [];
  const endpoint = await loopback(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    events.push(JSON.parse(body));
    accept(res);
  });
  await cli(config, 'init', '--endpoint', endpoint, '--local-http');
  const backup = { source: join(dir, 'source'), stateDir: join(dir, 'backup-state'), destination: join(dir, 'snapshots') };
  await mkdir(backup.source);
  await writeFile(join(backup.source, 'private.txt'), 'secret payload');
  await writeFile(config, JSON.stringify({ endpoint, backup }));
  await cli(config, 'init-key');
  const result = JSON.parse((await cli(config, 'backup')).stdout);
  assert.equal(result.status, 'success');
  assert.equal(result.bytes, 14);
  assert.deepEqual(JSON.parse((await cli(config, 'list')).stdout), [result.snapshot]);
  await cli(config, 'verify', '--snapshot', result.snapshot);
  const destination = join(dir, 'restore');
  await cli(config, 'restore', '--snapshot', result.snapshot, '--destination', destination, '--offline');
  assert.equal(await readFile(join(destination, 'private.txt'), 'utf8'), 'secret payload');
  await writeFile(config, JSON.stringify({ endpoint, backup: { ...backup, source: dir } }));
  await assert.rejects(cli(config, 'backup'));
  assert.deepEqual(events.map(event => [event.type, event.status]), [
    ['backup', 'success'], ['restore', 'success'], ['backup', 'failure'],
  ]);
  assert.equal(events.at(-1).error, 'config');
  assert.doesNotMatch(JSON.stringify(events), /secret payload|private\.txt|aligator-cli-/);
});
