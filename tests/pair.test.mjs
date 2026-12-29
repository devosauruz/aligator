import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fingerprint } from '../agent/reports.mjs';
import { directory, loopback } from './agent-fixture.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

const execute = promisify(execFile);

async function invoke(config, endpoint, step, code = 0, ...extra) {
  const args = ['agent/pair.mjs', step, '--config', config, '--endpoint', endpoint, ...extra];
  const result = await execute(process.execPath, args, { timeout: 12000 }).catch(error => error);
  assert.equal(result.code ?? 0, code, 'Unexpected ' + step + ' exit code');
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.trim().split('\n').length, 1);
  const data = JSON.parse(result.stdout);
  assert.equal(data.ok, code === 0);
  return data;
}

test('pairing plan makes no writes, prepare creates one private identity and never displays credentials', async t => {
  const parent = await directory(t);
  const dir = join(parent, 'agent');
  const config = join(dir, 'config.json');
  const endpoint = 'https://instance.test';
  const plan = await invoke(config, endpoint, 'plan');
  assert.deepEqual(await readdir(parent), []);
  assert.equal(plan.writes, false);
  assert.equal(plan.network, false);
  assert.equal(plan.schedule, false);
  const prepared = await invoke(config, endpoint, 'prepare');
  const identityPath = join(dir, '.identity.json');
  const identity = JSON.parse(await readFile(identityPath, 'utf8'));
  assert.equal(prepared.fingerprint, fingerprint(identity.token));
  assert.ok(!JSON.stringify(prepared).includes(identity.token));
  assert.equal((await stat(identityPath)).mode & 0o777, 0o600);
  assert.equal((await stat(config)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), { endpoint, heartbeatSeconds: 300, diskPath: '/', checks: [] });
  assert.equal((await invoke(config, endpoint, 'prepare', 1)).error, 'directory_exists');
  assert.equal((await invoke(config, 'https://another.test', 'confirm', 1)).error, 'origin_mismatch');
  assert.equal(fingerprint(JSON.parse(await readFile(identityPath, 'utf8')).token), prepared.fingerprint);
  await chmod(identityPath, 0o644);
  assert.equal((await invoke(config, endpoint, 'confirm', 1)).error, 'invalid_state');
});

test('pairing refuses redirects, invalid origins, unsafe paths, duplicate arguments and unwanted sampling', async t => {
  const parent = await directory(t);
  const config = join(parent, 'private', 'config.json');
  let requests = 0;
  const endpoint = await loopback(t, (_req, res) => {
    requests++;
    if (requests === 1) res.writeHead(307, { location: '/forward' });
    else res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"accepted":true,"ignored":"private response"}');
  });
  for (const origin of [endpoint, 'http://remote.test', 'https://user:pass@host.test', 'https://host.test/api', 'https://host.test?token=secret']) {
    const error = await invoke(config, origin, 'prepare', 1);
    assert.equal(error.error, 'invalid_arguments');
    assert.ok(!JSON.stringify(error).includes(origin));
  }
  await invoke(config, endpoint, 'prepare', 1, '--local-http', '--heartbeat');
  await invoke(config, endpoint, 'prepare', 1, '--local-http', '--endpoint', endpoint);
  await invoke('relative/config.json', endpoint, 'plan', 1, '--local-http');
  await mkdir(join(parent, 'target'));
  await symlink(join(parent, 'target'), join(parent, 'link'));
  await invoke(join(parent, 'link', 'agent', 'config.json'), endpoint, 'prepare', 1, '--local-http');
  await invoke(config, endpoint, 'prepare', 0, '--local-http');
  assert.equal(requests, 0);
  for (let i = 1; i <= 2; i++) {
    const denied = await invoke(config, endpoint, 'confirm', 2, '--local-http', '--heartbeat');
    assert.equal(denied.error, 'unavailable');
    assert.ok(!JSON.stringify(denied).includes('private response'));
    assert.equal(requests, i);
  }
});

test('owner-gated pairing on Pages, Worker and D1 enforces revocation, expiry, one claim and opt-in heartbeat', async t => {
  const provider = fakeGoogle();
  const mf = await runtime({ bindings: provider.bindings, outboundService: provider.outboundService });
  t.after(() => mf.dispose());
  const origin = provider.bindings.AUTH_ORIGIN;
  const { cookie } = await localSession(mf, provider);
  const db = await mf.getD1Database('DB', 'api');
  const events = [];
  const endpoint = await loopback(t, async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.ok(!req.headers.origin && !req.headers.cookie);
    assert.ok(['/api/v1/enrollments/claim', '/api/v1/events'].includes(req.url));
    let body = '';
    for await (const part of req) body += part;
    if (req.url.endsWith('/claim')) assert.deepEqual(JSON.parse(body), {});
    else events.push(JSON.parse(body));
    const response = await mf.dispatchFetch(origin + req.url, {
      method: 'POST', body, headers: { 'content-type': req.headers['content-type'], authorization: req.headers.authorization },
    });
    res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') });
    res.end(await response.text());
  });

  async function api(path, method, status, fields, headers = { cookie, origin }) {
    const response = await mf.dispatchFetch(origin + '/api/v1/' + path, {
      method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(fields),
    });
    assert.equal(response.status, status, method + ' ' + path);
    return response.json();
  }
  const base = await directory(t);
  const prepare = async name => {
    const config = join(base, name, 'config.json');
    const { fingerprint } = await invoke(config, endpoint, 'prepare', 0, '--local-http');
    const fields = { name, host: 'Private host', fingerprint, heartbeatSeconds: 300, backupHours: 0 };
    return { config, fields };
  };
  const dashboard = () => api('dashboard', 'GET', 200);
  const pending = await prepare('Pending');
  const rejected = await invoke(pending.config, endpoint, 'confirm', 3, '--local-http', '--heartbeat');
  assert.equal(rejected.error, 'not_approved');
  await api('enrollments', 'POST', 401, pending.fields, { origin });
  await api('enrollments', 'POST', 403, pending.fields, { cookie, origin: 'https://other.test' });
  const approval = await api('enrollments', 'POST', 201, pending.fields);
  assert.ok(Math.abs(approval.expires - Date.now() - 600000) < 10000);
  const waiting = await dashboard();
  assert.equal(waiting.projects.length, 0);
  assert.equal(waiting.pending[0].prefix, pending.fields.fingerprint.slice(0, 12));
  assert.ok(!JSON.stringify(waiting).includes(pending.fields.fingerprint));
  await api('enrollments', 'POST', 409, pending.fields);
  await api('projects', 'POST', 409, pending.fields);
  await api('enrollments/' + approval.id, 'DELETE', 401, undefined, { origin });
  await api('enrollments/' + approval.id, 'DELETE', 200);
  await invoke(pending.config, endpoint, 'confirm', 3, '--local-http');

  const expired = await prepare('Expired');
  const aged = await api('enrollments', 'POST', 201, expired.fields);
  await db.prepare('UPDATE enrollments SET expires=? WHERE id=?').bind(Date.now() - 1000, aged.id).run();
  await invoke(expired.config, endpoint, 'confirm', 3, '--local-http');
  assert.equal((await dashboard()).projects.length, 0);

  const active = await prepare('Approved');
  await api('enrollments', 'POST', 201, active.fields);
  const { token } = JSON.parse(await readFile(join(dirname(active.config), '.identity.json'), 'utf8'));
  const authorization = 'Bearer ' + token;
  await api('enrollments/claim', 'POST', 403, {}, { authorization, origin });
  await api('enrollments/claim', 'POST', 400, { host: 'unapproved' }, { authorization });
  await api('events', 'POST', 401, {}, { authorization });
  const clean = JSON.parse(await readFile(active.config, 'utf8'));
  for (const fields of [
    { endpoint: 'https://unapproved.test' }, { diskPath: '/unapproved' }, { backup: { source: '/private' } },
    { checks: [{ kind: 'http', name: 'unapproved', port: 1, path: '/' }] },
  ]) {
    await writeFile(active.config, JSON.stringify({ ...clean, ...fields }));
    await invoke(active.config, endpoint, 'confirm', 1, '--local-http', '--heartbeat');
  }
  assert.equal((await dashboard()).projects.length, 0);
  await writeFile(active.config, JSON.stringify(clean));
  const paired = await invoke(active.config, endpoint, 'confirm', 0, '--local-http');
  assert.equal(paired.paired, true);
  assert.equal(paired.heartbeat, 'not_requested');
  assert.equal((await dashboard()).projects[0].heartbeat, null);
  assert.equal(events.length, 0);

  const sample = await invoke(active.config, endpoint, 'confirm', 0, '--local-http', '--heartbeat');
  assert.equal(sample.heartbeat, 'accepted');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'heartbeat');
  assert.deepEqual(events[0].checks, []);
  const state = await dashboard();
  assert.equal(state.projects.length, 1);
  assert.equal(state.pending.length, 0);
  assert.equal(state.projects[0].name, active.fields.name);
  assert.equal(state.projects[0].heartbeat.id, events[0].id);
  assert.ok(!JSON.stringify([paired, sample, state]).includes(token));

  const project = 'projects/' + state.projects[0].id;
  await api(project + '/revoke', 'POST', 401, {}, { origin });
  await api(project + '/revoke', 'POST', 200, {});
  await invoke(active.config, endpoint, 'confirm', 3, '--local-http');
  await api('events', 'POST', 401, events[0], { authorization });
  await api(project, 'PUT', 200, active.fields);
  await invoke(active.config, endpoint, 'confirm', 3, '--local-http');
  const replacement = await prepare('Replacement');
  await api(project, 'PUT', 200, { ...active.fields, fingerprint: replacement.fields.fingerprint });
  await invoke(replacement.config, endpoint, 'confirm', 0, '--local-http');
  await invoke(active.config, endpoint, 'confirm', 3, '--local-http');
  assert.equal((await dashboard()).projects[0].heartbeat.id, events[0].id);
});
