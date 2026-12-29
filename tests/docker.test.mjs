import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { dockerInventory } from '../agent/docker.mjs';
import { accept, cli, directory, loopback } from './agent-fixture.mjs';

function exportInventory(dir, mode, input = '', code = 0) {
  const result = spawnSync(process.execPath, ['agent/docker-export.mjs', mode, dir],
    { input, timeout: 5000, encoding: 'utf8' });
  assert.equal(result.status, code);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /private|secret-token|aligator-cli-\w+\//);
}

test('the separate sanitizer distinguishes empty success, explicit failures and bounded listings', async t => {
  const dir = await directory(t);
  const file = join(dir, 'docker-inventory.json');
  const read = () => dockerInventory(file, Date.now());
  exportInventory(dir, '--ok');
  const empty = await read();
  assert.deepEqual(empty, { status: 'ok', at: empty.at, containers: [], truncated: false });
  assert.ok(empty.at > 0);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const rows = Array.from({ length: 13 }, (_, i) =>
    JSON.stringify(['app-' + i, i ? 'running' : 'exited', i ? 'healthy' : '']));
  exportInventory(dir, '--ok', rows.join('\n'));
  const report = await read();
  assert.equal(report.truncated, true);
  assert.equal(report.containers.length, 12);
  assert.deepEqual(report.containers[0], { name: 'app-0', state: 'exited' });
  assert.deepEqual(report.containers[1], { name: 'app-1', state: 'running', health: 'healthy' });
  exportInventory(dir, '--ok', rows.slice(0, 12).join('\n'));
  assert.equal((await read()).truncated, false);
  for (const status of ['error', 'unsupported']) {
    exportInventory(dir, '--' + status);
    assert.deepEqual(await read(), { status });
  }
  for (const input of ['secret-token', '[1,2,3,4]', rows[0] + '\n' + rows[0], 'x'.repeat(4097)]) {
    exportInventory(dir, '--ok', input, 1);
    assert.deepEqual(await read(), { status: 'error' });
    assert.doesNotMatch(await readFile(file, 'utf8'), /secret-token|containers/);
  }
  assert.deepEqual(await readdir(dir), ['docker-inventory.json']);
});

test('rejects unsafe, stale, malformed or excessive inventories without leaking their contents', async t => {
  const dir = await directory(t);
  const file = join(dir, 'snapshot.json');
  const at = Date.now();
  const item = { name: 'web.1', state: 'running', health: 'starting' };
  const report = { status: 'ok', at, containers: [item], truncated: false };
  const read = () => dockerInventory(file, at);
  const error = { status: 'error' };
  assert.deepEqual(await read(), error);
  await writeFile(file, JSON.stringify(report), { mode: 0o600 });
  assert.deepEqual(await dockerInventory(file, at + 900000), report);
  assert.deepEqual(await dockerInventory(file, at + 900001), { status: 'stale' });
  assert.deepEqual(await dockerInventory(file, at - 1), error);
  await symlink(file, file + '-link.json');
  assert.deepEqual(await dockerInventory(file + '-link.json', at), error);
  await chmod(file, 0o644);
  assert.deepEqual(await read(), error);
  await chmod(file, 0o640);
  await chmod(dir, 0o750);
  assert.deepEqual(await read(), report);
  await chmod(dir, 0o770);
  assert.deepEqual(await read(), error);
  await chmod(dir, 0o700);
  const invalid = [
    { extra: 'secret-token' }, { at: '123' }, { truncated: 1 }, { containers: [item, item] },
    { containers: Array.from({ length: 13 }, (_, i) => ({ ...item, name: 'app' + i })) },
    ...[{ name: '../secret-token' }, { name: 'x'.repeat(64) }, { name: '_hidden' }, { state: 'up' },
      { health: 'ok' }, { command: 'secret-token' }].map(extra => ({ containers: [{ ...item, ...extra }] })),
  ];
  for (const raw of ['{', ' '.repeat(4097) + JSON.stringify(report), ...invalid.map(x => JSON.stringify({ ...report, ...x }))]) {
    await writeFile(file, raw);
    assert.deepEqual(await read(), error);
  }
});

test('normal heartbeats omit Docker by default, fit all checks and survive a bad file', async t => {
  const root = await directory(t);
  const config = join(root, 'agent', 'config.json');
  const producer = join(root, 'producer');
  await mkdir(producer, { mode: 0o700 });
  const events = [];
  const endpoint = await loopback(t, async (req, res) => {
    if (req.method === 'GET') return res.writeHead(204).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.ok(Buffer.byteLength(body) <= 8192);
    assert.doesNotMatch(body, /aligator-cli-|secret-token|docker-inventory|127\.0\.0\.1/);
    events.push(JSON.parse(body));
    accept(res);
  });
  await cli(config, 'init', '--endpoint', endpoint, '--local-http');
  await cli(config, 'heartbeat');
  assert.ok(!('docker' in events[0]));
  const dockerInventoryPath = join(producer, 'docker-inventory.json');
  const checks = Array.from({ length: 24 }, (_, i) => ({
    name: String(i).padStart(48, '"'), kind: 'container', port: Number(new URL(endpoint).port), path: '/ready',
  }));
  const backup = { source: join(root, 'export'), stateDir: join(root, 'state'), destination: join(root, 'vault') };
  await writeFile(config, JSON.stringify({ endpoint, checks, backup, schedule: { hourUtc: 1 }, dockerInventoryPath }));
  const rows = Array.from({ length: 12 }, (_, i) =>
    JSON.stringify([String(i).padStart(63, 'w'), 'restarting', 'unhealthy']));
  exportInventory(producer, '--ok', rows.join('\n'));
  await cli(config, 'heartbeat');
  assert.equal(events[1].checks.length, 24);
  assert.equal(events[1].policy.keep, 7);
  assert.equal(events[1].docker.containers.length, 12);
  assert.equal(events[1].docker.containers[0].health, 'unhealthy');
  await writeFile(dockerInventoryPath, 'secret-token');
  await cli(config, 'heartbeat');
  assert.deepEqual(events[2].docker, { status: 'error' });
  assert.equal(events[2].checks.length, 24);
});
