import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { fingerprint } from '../agent/reports.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

const minute = 60_000;
const hour = 60 * minute;

async function instance(t, webhook = false) {
  const google = fakeGoogle();
  const receiver = 'https://alerts.example.test/receive';
  const mf = await runtime({
    bindings: { ...google.bindings, ...(webhook && { ALERT_WEBHOOK: receiver }) },
    async outboundService(request) {
      if (request.url !== receiver) return google.outboundService(request);
      return new Response(null, { status: (await request.json()).reason === 'backup' ? 204 : 503 });
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB', 'api');
  const worker = await mf.getWorker('api');
  const origin = google.bindings.AUTH_ORIGIN;
  const base = origin + '/api/v1/';
  const { cookie } = await localSession(mf, google);

  async function api(path, data) {
    const response = await mf.dispatchFetch(base + path, {
      headers: { origin, cookie, 'content-type': 'application/json' },
      method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    });
    assert.ok(response.ok, path + ' returned ' + response.status);
    return response.json();
  }

  async function enroll() {
    const token = randomBytes(32).toString('base64url');
    const { id } = await api('projects', {
      name: 'Test project', host: 'Test host', fingerprint: fingerprint(token),
      heartbeatSeconds: 3600, backupHours: 0,
    });
    async function send(event, expected = 200) {
      const response = await mf.dispatchFetch(base + 'events', {
        method: 'POST', body: JSON.stringify(event),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      });
      assert.equal(response.status, expected);
      await response.body?.cancel();
    }
    return { id, send };
  }

  return {
    db, api, enroll, status: () => api('status'),
    anonymous: () => mf.dispatchFetch(base + 'status'),
    sweep: scheduledTime => worker.scheduled({ scheduledTime, cron: '*/5 * * * *' }),
  };
}

function job(type, at, error) {
  return { type, id: randomUUID(), at, snapshot: 'example', bytes: 1, durationMs: 50,
    status: error ? 'failure' : 'success', error };
}

test('status is private, empty by default, and tracks successful sweeps monotonically', async t => {
  const { anonymous, status, sweep, db } = await instance(t);
  assert.equal((await anonymous()).status, 401);
  const initial = await status();
  const metadata = await db.prepare('SELECT 1').all();
  assert.deepEqual(initial, {
    now: initial.now, sizeBytes: metadata.meta.size_after, lastSweep: null, samples24h: 0, jobs24h: 0,
    projects: [], webhook: { queued: 0, exhausted: 0, lastSent: null },
  });
  assert.ok(Number.isSafeInteger(initial.now) && initial.sizeBytes > 0);
  await sweep(initial.now);
  await sweep(initial.now - 5 * minute);
  assert.equal((await status()).lastSweep, initial.now);
});

test('usage counts distinct accepted reports by receipt time and separates per-project quotas', async t => {
  const { enroll, status, db } = await instance(t);
  const a = await enroll();
  const b = await enroll();
  const now = Date.now();
  const heartbeat = { type: 'heartbeat', id: randomUUID(), at: now - minute,
    cpu: null, memory: 50, disk: 20, uptimeSeconds: 400, checks: [] };
  await a.send(heartbeat);
  await a.send(heartbeat);
  await a.send({ ...heartbeat, id: randomUUID() }, 429);
  await b.send(heartbeat);
  const delivered = job('backup', now - 48 * hour, 'transfer');
  await a.send(delivered);
  await a.send(delivered);
  await b.send(job('restore', now));
  await b.send(job('backup', now));
  await db.batch([
    db.prepare('UPDATE samples SET received=? WHERE projectId=?').bind(now - 25 * hour, b.id),
    db.prepare("UPDATE jobs SET received=? WHERE projectId=? AND type='backup'").bind(now - 25 * hour, b.id),
    db.prepare("UPDATE jobs SET received=? WHERE projectId=? AND type='restore'").bind(now - 2 * hour, b.id),
  ]);
  const received = await db.prepare('SELECT received FROM samples WHERE projectId=?').bind(a.id).first('received');
  const state = await status();
  assert.equal(state.samples24h, 1);
  assert.equal(state.jobs24h, 2);
  assert.deepEqual(state.projects.find(p => p.id === a.id), { id: a.id, jobs1h: 1, lastSampleReceived: received });
  assert.deepEqual(state.projects.find(p => p.id === b.id), { id: b.id, jobs1h: 0, lastSampleReceived: null });
  assert.deepEqual(state.webhook, { queued: 0, exhausted: 0, lastSent: null });
});

test('webhook status separates pending, successful, exhausted and acknowledged deliveries', async t => {
  const { enroll, status, sweep, api } = await instance(t, true);
  const agent = await enroll();
  await agent.send(job('backup', Date.now(), 'transfer'));
  await agent.send(job('restore', Date.now(), 'integrity'));
  assert.deepEqual((await status()).webhook, { queued: 2, exhausted: 0, lastSent: null });
  const now = Date.now();
  await sweep(now);
  assert.deepEqual((await status()).webhook, { queued: 1, exhausted: 0, lastSent: now });
  for (const delay of [5, 15, 35, 75]) await sweep(now + delay * minute);
  assert.deepEqual((await status()).webhook, { queued: 0, exhausted: 1, lastSent: now });
  const alert = (await api('dashboard')).alerts.find(item => item.reason === 'restore');
  await api('alerts/' + alert.id + '/acknowledge', {});
  await agent.send(job('backup', Date.now(), undefined));
  assert.deepEqual((await status()).webhook, { queued: 0, exhausted: 0, lastSent: now });
});
