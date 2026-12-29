import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fingerprint } from '../agent/reports.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

const hour = 3600000;
const day = 24 * hour;
const webhook = 'https://webhook.example.test/private';
const defaults = {
  name: 'Aligator', refreshSeconds: 60, heartbeatSeconds: 300, backupHours: 0, diskPercent: 90,
  loadCpuPercent: 75, loadMemoryPercent: 90,
  sampleHours: 48, historyDays: 90, notifyBackups: true, notifyHealth: true,
  policy: { version: 1, keep: 7, schedule: null },
};
const schedule = { hourUtc: 23, everyHours: 720, jitterSeconds: 1800, verifyEveryDays: 90 };

async function instance(t, { origin = 'https://instance.test', persist = false } = {}) {
  const provider = fakeGoogle(origin);
  const delivered = [];
  const d1Persist = persist ? await mkdtemp(join(tmpdir(), 'aligator-settings-')) : undefined;
  const start = () => runtime({
    d1Persist, bindings: { ...provider.bindings, ALERT_WEBHOOK: webhook },
    async outboundService(request) {
      if (request.url !== webhook) return provider.outboundService(request);
      delivered.push((await request.json()).reason);
      return new Response(null, { status: 204 });
    },
  });
  let mf;
  t.after(async () => {
    await mf?.dispose();
    if (d1Persist) await rm(d1Persist, { recursive: true, force: true });
  });
  mf = await start();
  const { cookie } = await localSession(mf, provider);
  assert.ok(cookie);

  async function api(path, { method = 'GET', headers = { cookie, origin }, body, expected = 200 } = {}) {
    const result = await mf.dispatchFetch(origin + '/api/v1/' + path, {
      method, headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.equal(result.status, expected, method + ' ' + path);
    assert.match(result.headers.get('cache-control'), /no-store/);
    return result.json();
  }
  const save = (body, expected = 200) => api('settings', { method: 'PUT', body, expected });
  async function enroll(backupHours = 0) {
    const token = randomBytes(32).toString('base64url');
    const { id } = await api('projects', { method: 'POST', expected: 201, body: {
      name: 'Local project', host: 'local', heartbeatSeconds: 300, backupHours, fingerprint: fingerprint(token),
    } });
    const report = (body, expected = 200) => api('events', {
      headers: { authorization: 'Bearer ' + token }, method: 'POST', body, expected,
    });
    return { id, report };
  }
  return {
    api, save, cookie, origin, enroll, delivered,
    db: () => mf.getD1Database('DB', 'api'),
    async sweep() {
      const worker = await mf.getWorker('api');
      await worker.scheduled({ scheduledTime: Date.now() + 1000, cron: '*/5 * * * *' });
    },
    async restart() {
      await mf.dispose();
      mf = await start();
    },
  };
}

function heartbeat(extra = {}) {
  return { id: randomUUID(), type: 'heartbeat', at: Date.now(), cpu: 5, memory: 50, disk: 85,
    uptimeSeconds: 100, checks: [], ...extra };
}

function failure(type) {
  return { id: randomUUID(), type, snapshot: 'test', at: Date.now() - 5000, status: 'failure',
    error: 'integrity', bytes: 0, durationMs: 10 };
}

test('settings require an operator session and same-origin writes, persist in D1 and stay instance-local', async t => {
  const a = await instance(t, { persist: true });
  const b = await instance(t, { origin: 'https://separate.test' });
  const initial = await a.api('settings');
  assert.ok(Number.isSafeInteger(initial.revision));
  assert.deepEqual(initial, { revision: initial.revision, values: defaults });
  assert.deepEqual((await a.api('dashboard')).settings, initial);
  const values = { ...defaults, name: 'Operations', refreshSeconds: 300, heartbeatSeconds: 3600,
    backupHours: 720, diskPercent: 100, loadCpuPercent: 80, loadMemoryPercent: 88, policy: { version: 1, keep: 90, schedule } };
  const body = { revision: initial.revision, values };
  await a.api('settings', { headers: {}, expected: 401 });
  for (const [headers, expected] of [
    [{ origin: a.origin }, 401],
    [{ origin: a.origin, cookie: b.cookie }, 401],
    [{ cookie: a.cookie }, 403],
    [{ origin: b.origin, cookie: a.cookie }, 403],
  ]) await a.api('settings', { method: 'PUT', body, headers, expected });

  const saved = await a.save(body);
  assert.deepEqual(saved, { revision: initial.revision + 1, values });
  await a.save(initial, 409);
  await a.restart();
  assert.deepEqual(await a.api('settings'), saved);
  assert.deepEqual((await a.api('dashboard')).settings, saved);
  assert.deepEqual(await b.api('settings'), initial);
});

test('saved settings from before load markers keep their values and acquire the default thresholds', async t => {
  const app = await instance(t);
  const {loadCpuPercent,loadMemoryPercent,...old} = defaults;
  old.name = 'Existing instance';
  const db = await app.db();
  await db.prepare('UPDATE instance_settings SET preferences=? WHERE id=1').bind(JSON.stringify(old)).run();
  const settings = await app.api('settings');
  assert.deepEqual(settings.values, {...defaults,name:old.name});
  await app.save({...settings,values:old},400);
});

test('invalid preferences, malformed payloads and unrecognized fields never advance the revision', async t => {
  const { api, save } = await instance(t);
  const initial = await api('settings');
  for (const body of ['{', [], null, {}, { ...initial, revision: -1 }, { ...initial, revision: '0' },
    { ...initial, values: null }, { ...initial, confirmPrune: 'true' }, { ...initial, origin: 'foreign' }]) {
    await save(body, 400);
  }
  const invalid = [
    { name: '' }, { name: ' untrimmed' }, { name: 'x'.repeat(49) }, { name: 'x\ny' },
    { refreshSeconds: 61 }, { heartbeatSeconds: 59 }, { heartbeatSeconds: 3601 },
    { backupHours: -1 }, { backupHours: 721 }, { diskPercent: 49 }, { diskPercent: 101 },
    { loadCpuPercent: 0 }, { loadCpuPercent: 100.5 }, { loadMemoryPercent: 101 }, { loadMemoryPercent: null },
    { sampleHours: 23 }, { sampleHours: 49 }, { historyDays: 30 }, { historyDays: 91 },
    { notifyBackups: 1 }, { notifyHealth: undefined }, { webhook: 'unexpected' }, { policy: null },
    ...[{ version: 2 }, { keep: 1 }, { keep: 91 }, { keep: 2.5 }, { source: '/unexpected' },
      { schedule: [] }, { schedule: {} }].map(fields => ({ policy: { ...defaults.policy, ...fields } })),
    ...[{ hourUtc: 24 }, { everyHours: 0 }, { everyHours: 721 }, { jitterSeconds: -1 },
      { jitterSeconds: 1801 }, { verifyEveryDays: 0 }, { verifyEveryDays: 91 }, { command: 'unexpected' }]
      .map(fields => ({ policy: { ...defaults.policy, schedule: { ...schedule, ...fields } } })),
  ];
  for (const fields of invalid) {
    await save({ ...initial, values: { ...defaults, ...fields }, confirmPrune: true }, 400);
  }
  assert.deepEqual(await api('settings'), initial);
  let current = initial;
  for (const refreshSeconds of [120, 300, 600, 900, 3600, 60]) {
    const values = { ...defaults, name: 'A', refreshSeconds, diskPercent: 50, heartbeatSeconds: 60,
      policy: { version: 1, keep: 2, schedule: { hourUtc: 0, everyHours: 1, jitterSeconds: 0 } } };
    current = await save({ revision: current.revision, values });
    assert.deepEqual(current.values, values);
  }
});

test('shorter retention requires confirmation, then the sweep removes only expired records', async t => {
  const app = await instance(t);
  const { id, report } = await app.enroll();
  const db = await app.db();
  const now = Date.now();
  await report(heartbeat({ disk: 93 }));
  await report(failure('backup'));
  await report({ id: randomUUID(), at: now, type: 'backup', status: 'success', snapshot: 'new', durationMs: 10, bytes: 1 });
  // Exercise both sides of each retention boundary without waiting for the data to age.
  const old = heartbeat({ at: now - 25 * hour });
  await db.batch([
    db.prepare('INSERT INTO samples VALUES (?,?,?,?,?)').bind(id, old.id, old.at, old.at, JSON.stringify(old)),
    db.prepare("UPDATE jobs SET at=? WHERE status='failure'").bind(now - 32 * day),
    db.prepare("UPDATE alerts SET resolved=? WHERE reason='backup'").bind(now - 32 * day),
    db.prepare("UPDATE alerts SET opened=? WHERE reason='disk'").bind(now - 32 * day),
  ]);
  const initial = await app.api('settings');
  const update = fields => ({ ...initial, values: { ...initial.values, ...fields } });
  await app.save(update({ sampleHours: 24 }), 400);
  await app.save({ ...update({ historyDays: 31 }), confirmPrune: false }, 400);
  await app.sweep();
  const count = () => db.prepare('SELECT count(*) AS n FROM samples').first('n');
  const before = await app.api('dashboard');
  assert.deepEqual(before.settings, initial);
  assert.equal(await count(), 2);
  assert.equal(before.events.length, 2);
  assert.equal(before.alerts.length, 2);
  const saved = await app.save({ ...update({ sampleHours: 24, historyDays: 31 }), confirmPrune: true });
  await app.sweep();
  const after = await app.api('dashboard');
  assert.equal(await count(), 1);
  assert.deepEqual(after.events.map(e => e.status), ['success']);
  assert.deepEqual(after.alerts.map(a => [a.reason, a.resolved]), [['disk', null]]);
  await app.save({ revision: saved.revision, values: defaults });
});

test('a disk threshold change reevaluates the latest heartbeat without rewriting the reported agent policy', async t => {
  const app = await instance(t);
  const { report } = await app.enroll();
  const policy = { version: 1, keep: 10, schedule };
  await report(heartbeat({ policy: { ...policy, key: 'unexpected' } }), 400);
  await report(heartbeat({ policy: { ...policy, keep: 1 } }), 400);
  assert.deepEqual(await report(heartbeat({ policy })), { accepted: true });
  const initial = await app.api('settings');
  assert.deepEqual(initial.values.policy, defaults.policy);
  assert.equal((await app.api('dashboard')).alerts.length, 0);
  const saved = await app.save({ ...initial, values: {
    ...defaults, diskPercent: 85, heartbeatSeconds: 600, backupHours: 72,
    policy: { ...defaults.policy, keep: 15 },
  } });
  const state = await app.api('dashboard');
  assert.equal(state.projects[0].heartbeatSeconds, 300);
  assert.equal(state.projects[0].backupHours, 0);
  assert.deepEqual(state.projects[0].heartbeat.policy, policy);
  assert.deepEqual(state.alerts.map(a => [a.reason, a.resolved]), [['disk', null]]);
  await app.save({ ...saved, values: { ...saved.values, diskPercent: 86 } });
  const updated = await app.api('dashboard');
  assert.equal(updated.alerts.length, 1);
  assert.ok(updated.alerts[0].resolved);
});

for (const notifyBackups of [true, false]) {
  test('webhooks send only ' + (notifyBackups ? 'backup' : 'health') + ' incidents while all alerts remain visible', async t => {
    const app = await instance(t);
    const initial = await app.api('settings');
    await app.save({ ...initial, values: { ...defaults, notifyBackups, notifyHealth: !notifyBackups } });
    const { id, report } = await app.enroll(1);
    const db = await app.db();
    await db.prepare('UPDATE projects SET created=? WHERE id=?').bind(Date.now() - 2 * hour, id).run();
    await report(heartbeat({ disk: 94, checks: [{ kind: 'service', name: 'API', state: 'down' }] }));
    // The next explicit backup failure supersedes the overdue incident.
    await app.sweep();
    assert.equal(app.delivered.includes('overdue'), notifyBackups);
    await report(failure('backup'));
    await report(failure('restore'));
    await app.sweep();
    const backups = ['backup', 'overdue', 'restore'];
    const health = ['check:API', 'disk'];
    const state = await app.api('dashboard');
    assert.deepEqual(state.alerts.map(a => a.reason).sort(), [...backups, ...health].sort());
    assert.deepEqual(app.delivered.sort(), notifyBackups ? backups : health);
    await app.sweep();
    assert.equal(app.delivered.length, notifyBackups ? backups.length : health.length);
  });
}

test('disabling a category pauses queued deliveries without scheduling new ones', async t => {
  const app = await instance(t);
  const { report } = await app.enroll();
  await report(failure('backup'));
  const initial = await app.api('settings');
  const paused = await app.save({ ...initial, values: { ...defaults, notifyBackups: false } });
  await report(failure('restore'));
  await app.sweep();
  assert.deepEqual(app.delivered, []);
  await app.save({ revision: paused.revision, values: defaults });
  await app.sweep();
  assert.deepEqual(app.delivered, ['backup']);
});
