import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { cli, directory, loopback } from './agent-fixture.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

test('private enrollment through Pages and workerd, real backup, restore drill, failure alert and rotation', async t => {
  const provider = fakeGoogle();
  const { bindings, outboundService } = provider;
  const mf = await runtime({ bindings, outboundService });
  t.after(() => mf.dispose());
  const origin = bindings.AUTH_ORIGIN;
  const { cookie } = await localSession(mf, provider);

  async function api(path, method = 'GET', body) {
    const response = await mf.dispatchFetch(origin + '/api/v1/' + path, {
      method, headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
    return response.json();
  }

  // Loopback entry to the emulated HTTPS host. Agent credentials never become browser cookies.
  const endpoint = await loopback(t, async (req, res) => {
    if (req.url === '/readiness') return res.writeHead(204).end();
    assert.equal(req.url, '/api/v1/events');
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const response = await mf.dispatchFetch(origin + req.url, {
      method: req.method, body: Buffer.concat(chunks), headers: {
        authorization: req.headers.authorization, 'content-type': req.headers['content-type'],
      },
    });
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') });
    res.end(await response.text());
  });

  const dir = await directory(t);
  const config = join(dir, 'agent', 'config.json');
  const fingerprint = (await cli(config, 'init', '--endpoint', endpoint, '--local-http')).stdout.trim();
  await assert.rejects(cli(config, 'heartbeat'), /unauthorized/);
  const project = { name: 'Local', host: 'fixture', heartbeatSeconds: 300, backupHours: 26, fingerprint };
  const { id } = await api('projects', 'POST', project);

  const backup = { reportCapacity: true, source: join(dir, 'export'), stateDir: join(dir, 'state'), destination: join(dir, 'vault') };
  const checks = [{ kind: 'container', name: 'Web', port: Number(new URL(endpoint).port), path: '/readiness' }];
  await mkdir(backup.source);
  await writeFile(join(backup.source, 'sample'), 'private source');
  const dockerInventoryPath = join(dir, 'docker-inventory.json');
  const docker = {status:'ok',at:Date.now(),truncated:false,containers:[{name:'web',state:'running',health:'healthy'}]};
  await writeFile(dockerInventoryPath, JSON.stringify(docker), {mode:0o600});
  await writeFile(config, JSON.stringify({ endpoint, backup, checks, dockerInventoryPath }));
  await cli(config, 'heartbeat');
  await cli(config, 'init-key');
  const job = JSON.parse((await cli(config, 'backup')).stdout);
  let state = await api('dashboard');
  assert.equal(state.projects[0].heartbeat.checks[0].state, 'up');
  assert.equal(state.projects[0].heartbeat.checks[0].kind, 'container');
  assert.deepEqual(state.projects[0].heartbeat.docker, docker);
  assert.equal(state.loadWindow[id][27]?.cpu ?? null, state.projects[0].heartbeat.cpu);
  assert.equal(state.loadWindow[id][27]?.memory ?? null, state.projects[0].heartbeat.memory);
  assert.equal(state.projects[0].success.snapshot, job.snapshot);
  assert.equal(state.projects[0].verification, null);
  assert.equal(state.projects[0].inventory.retainedCount, 1);
  const {capacity} = state.projects[0].inventory;
  assert.equal(capacity.scope, 'filesystem');
  assert.ok(capacity.totalBytes >= capacity.availableBytes && capacity.totalBytes > 0);
  assert.equal('capacity' in job, false, 'Capacity is excluded from CLI logs');
  assert.equal('network' in state.projects[0].heartbeat, false, 'Network collection needs opt-in');
  assert.equal(state.events.length, 1);
  assert.ok(!JSON.stringify(state).includes(fingerprint));

  await cli(config, 'verify', '--snapshot', job.snapshot);
  const result = join(dir, 'result');
  await cli(config, 'restore', '--snapshot', job.snapshot, '--destination', result);
  assert.equal(await readFile(join(result, 'sample'), 'utf8'), 'private source');
  await writeFile(config, JSON.stringify({ endpoint, backup: { ...backup, maxBytes: 3 } }));
  await assert.rejects(cli(config, 'backup'));
  state = await api('dashboard');
  const current = state.projects[0];
  assert.equal(current.verification.status, 'success');
  assert.equal(current.verification.snapshot, job.snapshot);
  assert.equal(current.success.snapshot, job.snapshot);
  assert.equal(current.backup.status, 'failure');
  assert.equal(current.backup.error, 'capacity');
  assert.ok(state.alerts.some(alert => alert.reason === 'backup' && !alert.resolved));
  assert.doesNotMatch(JSON.stringify(state), /private source|aligator-cli-/);

  const replacement = (await cli(config, 'rotate')).stdout.trim();
  await assert.rejects(cli(config, 'heartbeat'), /unauthorized/);
  await api('projects/' + id, 'PUT', { ...project, fingerprint: replacement });
  await writeFile(config, JSON.stringify({ endpoint, backup, checks }));
  await cli(config, 'backup');
  state = await api('dashboard');
  assert.equal(state.projects[0].verification, null);
  assert.ok(state.alerts.some(alert => alert.reason === 'backup' && alert.resolved));
  assert.equal(state.events.length, 5);
});
