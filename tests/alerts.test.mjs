import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { fingerprint } from '../agent/reports.mjs';
import { recoveryState, storageSummary } from '../lib/model.ts';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

const minute = 60000;
const hour = 60 * minute;
const day = 24 * hour;
const webhook = 'https://alerts.example.test/events';

function heartbeat(fields = {}) {
  return { id: randomUUID(), at: Date.now(), type: 'heartbeat', cpu: 10, memory: 20, disk: 30,
    uptimeSeconds: 999, checks: [], ...fields };
}

function job(fields = {}) {
  return { id: randomUUID(), at: Date.now(), type: 'backup', snapshot: 'test-snapshot',
    bytes: 1000, durationMs: 100, status: 'success', ...fields };
}

async function instance(t, notify) {
  const provider = fakeGoogle();
  const origin = provider.bindings.AUTH_ORIGIN;
  const mf = await runtime({
    bindings: { ...provider.bindings, ...(notify && { ALERT_WEBHOOK: webhook }) },
    outboundService(request) {
      if (notify && request.url === webhook) return notify(request);
      return provider.outboundService(request);
    },
  });
  t.after(() => mf.dispose());
  const worker = await mf.getWorker('api');
  const db = await mf.getD1Database('DB', 'api');
  const { cookie } = await localSession(mf, provider);
  const base = origin + '/api/v1/';
  const token = randomBytes(32).toString('base64url');

  async function api(path, body, expected = 200) {
    const response = await mf.dispatchFetch(base + path, {
      method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expected, path);
    return response.json();
  }
  async function ingest(event, expected, headers = {}) {
    const response = await mf.dispatchFetch(base + 'events', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
      body: typeof event === 'string' ? event : JSON.stringify(event),
    });
    assert.equal(response.status, expected);
    if (expected === 429) assert.ok(Number(response.headers.get('retry-after')) > 0);
    if (expected === 200) assert.equal((await response.json()).accepted, true);
    else await response.body?.cancel();
  }

  const { id } = await api('projects', {
    name: 'Test project', host: 'Test host', heartbeatSeconds: 60, backupHours: 1, fingerprint: fingerprint(token),
  }, 201);
  return { api, ingest, id, db, cron: scheduledTime => worker.scheduled({ scheduledTime, cron: '*/5 * * * *' }) };
}

test('event boundary rejects untrusted fields, rate limits new samples and accepts exact replays', async t => {
  const { api, ingest, id } = await instance(t);
  const probe = { name: 'API', kind: 'service', state: 'down' };
  const down = heartbeat({ disk: 93, checks: [probe] });
  await ingest(down, 401, { authorization: 'Bearer invalid' });
  await ingest(down, 403, { origin: 'https://instance.test' });
  await ingest(down, 415, { 'content-type': 'text/plain' });
  await ingest('x'.repeat(8200), 413);
  for (const invalid of [
    '{', null, [], heartbeat({ cpu: 101 }), heartbeat({ uptimeSeconds: -1 }), heartbeat({ checks: [probe, probe] }),
    heartbeat({ checks: [{ ...probe, url: 'https://example.test' }] }), heartbeat({ at: Date.now() - 11 * minute }),
    heartbeat({ checks: [{ ...probe, name: 'bad\nname' }] }), heartbeat({ checks: Array(25).fill(probe) }),
    job({ error: 'timeout' }), job({ status: 'failure', error: 'details' }), job({ snapshot: '../file' }),
    job({ projectId: id }), job({ at: Date.now() - 8 * day }), job({ at: Date.now() + 3 * minute }),
  ]) await ingest(invalid, 400);
  assert.equal((await api('dashboard')).projects[0].heartbeat, null);
  await ingest(down, 200);
  await ingest(down, 200);
  await ingest({ ...down, cpu: 15 }, 409);
  await ingest(heartbeat(), 429);
  const state = await api('dashboard');
  assert.equal(state.notifications, false);
  assert.deepEqual(state.alerts.map(a => a.reason).sort(), ['check:API', 'disk']);
  assert.deepEqual(await api('projects/' + id + '/uptime'), [
    { name: 'API', kind: 'service', up: 0, down: 1, unknown: 0 }
  ]);
  assert.deepEqual(await api('projects/' + id + '/samples'), [{ at: down.at, cpu: 10, memory: 20, disk: 93 }]);
});

test('Docker inventory is bounded, exact, timestamped and independent of uptime checks', async t => {
  const { api, ingest, id, db } = await instance(t);
  const at = Date.now() - minute;
  const entry = { name: 'svc-1.api_2', state: 'running', health: 'healthy' };
  const inventory = { status: 'ok', at, containers: [entry], truncated: false };
  const states = ['running', 'paused', 'restarting', 'exited', 'created', 'removing', 'dead', 'unknown'];
  const containers = Array.from({length: 12}, (_, i) => ({
    name: i ? 'project-' + i : 'x'.repeat(63), state: states[i % states.length],
    ...(i < 3 && { health: ['starting', 'unhealthy', 'healthy'][i] }),
  }));
  const invalidLists = [
    null, [null], [entry, entry], [...containers, entry], [{...entry, ports:[]}], [{...entry, health:null}],
    [{...entry, state:'stopped'}], [{...entry, health:'unknown'}], [{name:'no-state'}],
    ...['', '.hidden', '/path', 'a b', 'a'.repeat(64)].map(name => [{...entry, name}]),
  ];
  for (const docker of [
    null, [], {}, {status:'unknown'}, {status:'stale', at}, {status:'error', details:'denied'},
    { ...inventory, image:'private' }, { ...inventory, at:at+1 }, { ...inventory, at:at-0.5 },
    { ...inventory, at:at-15*minute-1 }, { ...inventory, truncated:0 }, { ...inventory, truncated:undefined },
    ...invalidLists.map(containers => ({...inventory, containers})),
  ]) await ingest(heartbeat({ at, docker }), 400);
  assert.equal((await api('dashboard')).projects[0].heartbeat, null);

  let tick = at;
  for (const docker of [
    { ...inventory, at:at-15*minute, containers, truncated:true }, { ...inventory, at:at+1 },
    { ...inventory, containers:[] }, { status:'stale' }, { status:'error' }, { status:'unsupported' }, undefined,
  ]) {
    // Advance the isolated receipt window without waiting between reports.
    await db.prepare('UPDATE samples SET received=received-? WHERE projectId=?').bind(minute, id).run();
    await ingest(heartbeat({ at:tick++, docker }), 200);
    const { projects, alerts } = await api('dashboard');
    assert.deepEqual(projects[0].heartbeat.docker, docker);
    assert.deepEqual(alerts, []);
  }
  assert.deepEqual(await api('projects/' + id + '/uptime'), []);
});

test('a count-only inventory replaces previous sizes without inferring missing measurements', async t => {
  const { api, ingest } = await instance(t);
  const at = Date.now() - 5000;
  await ingest(job({at, retainedBytes:900, retainedCount:3}), 200);
  await ingest(job({at:at+1, retainedCount:4}), 200);
  await ingest(job({at:at+2}), 200);
  const {projects} = await api('dashboard');
  assert.equal(projects[0].inventory.retainedCount, 4);
  assert.equal(projects[0].inventory.retainedBytes, undefined);
  const sized = { inventory: { retainedBytes:500 } };
  assert.deepEqual(storageSummary([...projects,sized]), {reporting:1,counted:1,total:500,count:4,largest:sized});
  assert.equal(storageSummary([sized]).count, null);
});

test('the job quota preserves idempotence and late failures cannot replace newer successes', async t => {
  const { api, ingest } = await instance(t);
  const latest = job();
  await ingest(latest, 200);
  for (let i = 1; i < 30; i++) {
    await ingest(job({ at: latest.at - i * 1000, status: 'failure', error: 'source' }), 200);
  }
  await ingest(job(), 429);
  await ingest(latest, 200);
  const { projects, events, alerts } = await api('dashboard');
  assert.equal(events.length, 30);
  assert.equal(projects[0].backup.id, latest.id);
  assert.equal(alerts.length, 0);
});

test('cron detects missed reporting and overdue backups, deduplicates, honors acknowledgments and stops retrying on recovery', async t => {
  const deliveries = [];
  const { api, ingest, id, db, cron } = await instance(t, async request => {
    const payload = await request.json();
    deliveries.push({ key: request.headers.get('idempotency-key'), payload });
    return new Response(null, { status: deliveries.length <= 2 ? 503 : 204 });
  });
  const now = Date.now();
  // Age the fixture in isolated D1 so the callback and subsequent API calls share a clock.
  await db.prepare('UPDATE projects SET created=? WHERE id=?').bind(now - 2 * hour, id).run();
  await cron(now);
  const state = await api('dashboard');
  assert.equal(state.notifications, true);
  assert.deepEqual(state.alerts.map(a => a.reason).sort(), ['overdue', 'stale']);
  assert.equal(deliveries.length, 2);
  for (const { key, payload } of deliveries) {
    assert.equal(key, payload.id);
    assert.equal(payload.project, 'Test project');
    assert.deepEqual(Object.keys(payload).sort(), ['detail', 'id', 'opened', 'project', 'reason', 'title']);
  }
  const stale = state.alerts.find(a => a.reason === 'stale');
  const overdue = state.alerts.find(a => a.reason === 'overdue');
  await api('alerts/' + stale.id + '/acknowledge', {});
  await cron(now + 4 * minute);
  assert.equal(deliveries.length, 2);
  await cron(now + 5 * minute);
  assert.equal(deliveries.length, 3);
  assert.equal(deliveries[2].key, overdue.id);
  await cron(now + hour);
  assert.equal(deliveries.length, 3);
  const open = (await api('dashboard')).alerts;
  assert.equal(open.length, 2);
  assert.ok(open.find(a => a.id === stale.id).acknowledged);
  assert.ok(open.every(a => !a.resolved));
  await ingest(heartbeat(), 200);
  await ingest(job(), 200);
  assert.ok((await api('dashboard')).alerts.every(a => a.resolved));
  await api('alerts/' + stale.id + '/acknowledge', {}, 404);
});

test('an older restore cannot resolve or replace a failed verification of the newest snapshot', async t => {
  const delivered = [];
  const {api, ingest, cron} = await instance(t, async request => {
    delivered.push((await request.json()).id);
    return new Response(null, {status:204});
  });
  const start = Date.now() - minute;
  const state = async () => {
    const {projects:[project], alerts} = await api('dashboard');
    return {project, active:alerts.filter(a => a.reason === 'restore' && !a.resolved)};
  };
  await ingest(job({snapshot:'A', at:start}), 200);
  await ingest(job({snapshot:'B', at:start+1000}), 200);
  const failed = job({type:'restore', snapshot:'B', at:start+3000, status:'failure', error:'integrity'});
  await ingest(failed, 200);
  const {active:[original]} = await state();
  assert.ok(original);

  await ingest(job({type:'restore', snapshot:'A', at:start+4000}), 200);
  await cron(Date.now());
  const {project, active} = await state();
  assert.equal(project.restore.snapshot, 'A');
  assert.equal(recoveryState(project), 'Restore failed');
  assert.deepEqual(active, [original]);
  assert.deepEqual(delivered, [original.id]);

  await api('alerts/' + original.id + '/acknowledge', {});
  await ingest(failed, 200);
  await ingest(job({type:'restore', snapshot:'B', at:start+2000}), 200); // Delivered out of order.
  const afterRetry = (await state()).active;
  assert.deepEqual(afterRetry.map(a => a.id), [original.id]);
  assert.ok(afterRetry[0].acknowledged);

  await ingest(job({type:'restore', snapshot:'B', at:start+5000}), 200);
  await cron(Date.now());
  const recovered = await state();
  assert.equal(recoveryState(recovered.project), 'Restore tested');
  assert.deepEqual(recovered.active, []);
  assert.deepEqual(delivered, [original.id]);
});

test('failed historical restores still alert without implying a test of the newest backup', async t => {
  const {api, ingest} = await instance(t);
  const at = Date.now() - minute;
  await ingest(job({snapshot:'A', at}), 200);
  await ingest(job({snapshot:'B', at:at+1000}), 200);
  await ingest(job({type:'restore', snapshot:'A', at:at+2000, status:'failure', error:'transfer'}), 200);
  const first = await api('dashboard');
  assert.equal(recoveryState(first.projects[0]), 'Untested');
  assert.deepEqual(first.alerts.map(a => a.reason), ['restore']);
  await ingest(job({type:'restore', snapshot:'B', at:at+3000, status:'failure', error:'integrity'}), 200);
  await ingest(job({type:'restore', snapshot:'A', at:at+4000, status:'failure', error:'transfer'}), 200);
  const both = await api('dashboard');
  assert.deepEqual(both.alerts.map(a => a.id), [first.alerts[0].id]);
  assert.match(both.alerts[0].detail, /integrity/i);
});

test('undeliverable webhooks have a finite retry budget and a resolved alert no longer sends', async t => {
  const sent = [];
  const { db, ingest, cron } = await instance(t, async request => {
    sent.push((await request.json()).reason);
    return new Response(null, { status: 503 });
  });
  const start = Date.now() - 2 * hour;
  await ingest(job({ at: start, status: 'failure', error: 'capacity' }), 200);
  const now = Date.now();
  // Hold other alert policies outside this test window.
  await db.prepare('UPDATE projects SET heartbeatSeconds=3600,backupHours=0').run();
  await cron(now);
  await ingest(job({ type: 'restore', status: 'failure', error: 'integrity' }), 200);
  await ingest(job({ type: 'restore', at: Date.now() + 1 }), 200);
  for (const minutes of [5, 15, 35, 75, 155]) await cron(now + minutes * minute);
  assert.deepEqual(sent, Array(5).fill('backup'));
});

test('scheduled retention prunes old heartbeats, jobs and resolved incidents in isolated D1', async t => {
  const { api, ingest, db, cron } = await instance(t);
  await ingest(heartbeat(), 200);
  await ingest(job({ status: 'failure', error: 'transfer' }), 200);
  await ingest(job({ at: Date.now() + 1 }), 200);
  const before = await api('dashboard');
  assert.equal(before.events.length, 2);
  assert.ok(before.alerts[0].resolved);
  const now = Date.now();
  await db.batch([
    db.prepare('UPDATE samples SET received=?').bind(now - 3 * day),
    db.prepare('UPDATE jobs SET at=? WHERE status=?').bind(now - 91 * day, 'failure'),
    db.prepare('UPDATE alerts SET resolved=? WHERE resolved IS NOT NULL').bind(now - 91 * day),
  ]);
  await cron(now);
  const after = await api('dashboard');
  assert.equal(after.projects[0].heartbeat, null);
  assert.equal(after.events.length, 1);
  assert.equal(after.events[0].status, 'success');
  assert.equal(after.alerts.length, 0);
});
