import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { backupWindow, sampleBins, sampleLoadWindow } from '../lib/window.ts';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

const step = 6 * 3600000;

test('rolling backup bins include the start, exact boundaries and accepted skew, with no fabricated observations', () => {
  const now = Date.now();
  const start = now - 28 * step;
  const jobs = [start - 1, start, start + step - 1, start + step, now, now + 60000, now + 60001]
    .map((at,i) => ({ at, projectId:'one', type:'backup', status:'success', bytes:i, retainedBytes:5000 }));
  jobs.push({ at:now, projectId:'one', type:'restore', status:'success', bytes:999 });
  const bins = backupWindow([{id:'one'}, {id:'two'}], sampleBins(jobs, now));
  assert.equal(bins.one.length, 28);
  assert.deepEqual(bins.one[0], {ok:2, failed:0, bytes:3});
  assert.deepEqual(bins.one[1], {ok:1, failed:0, bytes:3});
  assert.deepEqual(bins.one[27], {ok:2, failed:0, bytes:9});
  assert.ok(bins.one.slice(2,27).every(bin => !bin.ok && !bin.failed && bin.bytes === 0));
  assert.ok(bins.two.every(bin => !bin.ok && !bin.failed && bin.bytes === 0));
});

test('D1 dashboard aggregates all seven days independently of the 100-event history cap', async t => {
  const provider = fakeGoogle();
  const mf = await runtime({ bindings:provider.bindings, outboundService:provider.outboundService });
  t.after(() => mf.dispose());
  const origin = provider.bindings.AUTH_ORIGIN;
  const db = await mf.getD1Database('DB', 'api');
  const { cookie } = await localSession(mf, provider);
  const dashboard = async () => {
    const response = await mf.dispatchFetch(origin + '/api/v1/dashboard', { headers:{ origin, cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await dashboard()).backupWindow, {});
  const now = Date.now();
  const [a, b, empty] = [randomUUID(), randomUUID(), randomUUID()];
  await db.batch([a,b,empty].map(id => db.prepare(`INSERT INTO projects
    (id,name,host,fingerprint,created,heartbeatSeconds,backupHours) VALUES (?,?,?,?,?,300,24)`)
    .bind(id, id, 'test', randomUUID(), now)));
  // Seed historical rows directly in isolated D1 to avoid the live ingestion rate limit.
  const jobs = Array.from({length:120}, (_,i) => ({
    projectId:a, at:now - 3600000 - i * 60000, type:'backup', status:i % 3 ? 'success' : 'failure',
  }));
  jobs.push(
    { projectId:a, at:now - 27.5 * step, type:'backup', status:'failure' },
    { projectId:b, at:now - 13.5 * step, type:'backup', status:'success' },
    { projectId:b, at:now + 30000, type:'backup', status:'failure' },
    { projectId:b, at:now + 120000, type:'backup', status:'failure' },
    { projectId:b, at:now - 29 * step, type:'backup', status:'failure' },
    { projectId:empty, at:now, type:'restore', status:'success' },
  );
  for (const job of jobs) {
    job.bytes = job.status === 'success' ? 37 : 99;
    job.retainedBytes = 100000;
  }
  await db.prepare(`INSERT INTO jobs (projectId,id,at,received,type,status,snapshot,payload)
    SELECT value->>'projectId',value->>'id',value->>'at',?,value->>'type',value->>'status',value->>'snapshot',value
    FROM json_each(?)`).bind(now, JSON.stringify(jobs.map(job => ({
      ...job, id:randomUUID(), snapshot:randomUUID(), durationMs:1,
    })))).run();
  const state = await dashboard();
  assert.equal(state.events.length, 100);
  assert.deepEqual(state.backupWindow, backupWindow(state.projects, sampleBins(jobs, state.now)));
  assert.deepEqual(state.backupWindow[a][27], {ok:80, failed:40, bytes:80 * 37});
  assert.deepEqual(state.backupWindow[a][0], {ok:0, failed:1, bytes:0});
  assert.deepEqual(state.backupWindow[b][14], {ok:1, failed:0, bytes:37});
  assert.deepEqual(state.backupWindow[b][27], {ok:0, failed:1, bytes:0});
  assert.ok(state.backupWindow[empty].every(bin => bin.ok === 0 && bin.failed === 0 && bin.bytes === 0));
});

test('history advances across timestamp ties within and between projects without skipping or repeating jobs', async t => {
  const provider = fakeGoogle();
  const mf = await runtime({ bindings:provider.bindings, outboundService:provider.outboundService });
  t.after(() => mf.dispose());
  const origin = provider.bindings.AUTH_ORIGIN;
  const db = await mf.getD1Database('DB', 'api');
  const { cookie } = await localSession(mf, provider);
  async function get(path, status = 200) {
    const response = await mf.dispatchFetch(origin + '/api/v1/' + path, { headers:{ origin, cookie } });
    assert.equal(response.status, status, path);
    return response.json();
  }
  const at = Date.now() - 10000;
  const [a,b] = [randomUUID(), randomUUID()].sort();
  const ids = Array.from({length:110}, () => randomUUID()).sort().reverse();
  for (const projectId of [a,b]) {
    await db.prepare(`INSERT INTO projects
      (id,name,host,fingerprint,created,heartbeatSeconds,backupHours) VALUES (?,?,?,?,?,300,24)`)
      .bind(projectId, projectId, 'test', randomUUID(), at).run();
    // Both agents may supply the same job ID. The pair (projectId, id) is unique.
    const jobs = ids.slice(0, projectId === a ? 110 : 100).map(id => ({
      id, at, snapshot:id, type:'backup', status:'success', bytes:100, durationMs:1,
    }));
    if (projectId === a) jobs.push({ ...jobs[0], id:randomUUID(), at:at - 1 });
    await db.prepare(`INSERT INTO jobs (projectId,id,at,received,type,status,snapshot,payload)
      SELECT ?,value->>'id',value->>'at',?,value->>'type',value->>'status',value->>'snapshot',value
      FROM json_each(?)`).bind(projectId, at, JSON.stringify(jobs)).run();
  }
  const after = ({at, projectId, id}) => new URLSearchParams({before:at,beforeProject:projectId,beforeId:id});
  const first = (await get('dashboard')).events;
  assert.deepEqual(first, await get('history'));
  assert.deepEqual(first.map(j => [j.projectId,j.id]), ids.slice(0,100).map(id => [b,id]));
  const second = await get('history?' + after(first.at(-1)));
  assert.deepEqual(second.map(j => [j.projectId,j.id]), ids.slice(0,100).map(id => [a,id]));
  const last = await get('history?' + after(second.at(-1)));
  assert.deepEqual(last.slice(0,10).map(j => j.id), ids.slice(100));
  assert.equal(last.length, 11);
  assert.equal(last.at(-1).at, at - 1);
  assert.deepEqual(await get('history?before=' + at), last.slice(-1));
  assert.deepEqual(await get('history?' + after(last.at(-1))), []);
  assert.deepEqual(await get('history?project=' + a + '&' + after(second.at(-1))), last);
  for (const invalid of [
    'before=' + at + '&beforeProject=' + a,
    'before=' + at + '&beforeId=' + ids[0],
    'beforeProject=' + a + '&beforeId=' + ids[0],
    'before=' + at + '&beforeProject=' + a + '&beforeId=invalid',
    'before=' + at + '&beforeProject=invalid&beforeId=' + ids[0],
    'project=' + a + '&' + after(first.at(-1)),
    'before=' + at + '&' + after(first.at(-1)),
  ]) await get('history?' + invalid, 400);
});

test('load peaks use separate counts, exact six-hour edges, retention and the accepted skew', () => {
  const now = Date.parse('2026-10-04T00:41:00Z');
  const readings = [
    [now - 4 * step - 1, 99, 99],
    [now - 4 * step, 0, null],
    [now - step - 1, null, 41.3],
    [now - step, 5, 4],
    [now, 15.2, null],
    [now + 60000, null, 62],
    [now + 60001, 100, 100],
  ].map(([at,cpu,memory]) => ({at,cpu,memory}));
  const {a} = sampleLoadWindow([{id:'a'}], now, 24, () => readings);
  assert.equal(a.length, 28);
  assert.ok(a.slice(0,24).every(bin => bin === null));
  assert.deepEqual(a[24], {cpu:0, memory:null, cpuCount:1, memoryCount:0});
  assert.equal(a[25], null);
  assert.deepEqual(a[26], {cpu:null, memory:41.3, cpuCount:0, memoryCount:1});
  assert.deepEqual(a[27], {cpu:15.2, memory:62, cpuCount:2, memoryCount:2});
});

test('D1 dashboard merges hourly load with split hours and invalidates peaks on pruning', async t => {
  const provider = fakeGoogle();
  const mf = await runtime({ bindings:provider.bindings, outboundService:provider.outboundService });
  t.after(() => mf.dispose());
  const origin = provider.bindings.AUTH_ORIGIN;
  const db = await mf.getD1Database('DB', 'api');
  const { cookie } = await localSession(mf, provider);
  const [a, b, empty] = [randomUUID(), randomUUID(), randomUUID()];
  const now = Date.now();
  await db.batch([a,b,empty].map(id => db.prepare(`INSERT INTO projects
    (id,name,host,fingerprint,created,heartbeatSeconds,backupHours) VALUES (?,?,?,?,?,300,24)`)
    .bind(id, id, 'test', randomUUID(), now)));
  const readings = [];
  async function add(projectId, rows) {
    const values = rows.map(([at,cpu,memory]) => ({projectId,id:randomUUID(),at,cpu,memory}));
    readings.push(...values);
    const insert = db.prepare(`INSERT OR IGNORE INTO samples (projectId,id,at,received,payload)
      SELECT value->>'projectId',value->>'id',value->>'at',value->>'at',value FROM json_each(?)`)
      .bind(JSON.stringify(values));
    await db.batch([insert, insert]); // A retry cannot inflate non-null counts.
    return values;
  }
  async function dashboard() {
    const response = await mf.dispatchFetch(origin + '/api/v1/dashboard', { headers:{ origin, cookie } });
    assert.equal(response.status, 200);
    const state = await response.json();
    const expected = sampleLoadWindow(state.projects, state.now, state.settings.values.sampleHours,
      project => readings.filter(s => s.projectId === project.id));
    assert.deepEqual(state.loadWindow, expected);
    return state;
  }
  const hour = step / 6;
  const whole = Math.floor(now/hour)*hour - 3*hour;
  const [peak] = await add(a, [
    [whole, 98.25, null], [whole+300000, 37, 48], [whole+600000, null, 62.1],
    [now-step-30000, 33, null], [now-step+30000, null, 71],
    [now-25*hour, 76, 72], [now-49*hour, 100, 100],
    [now+30000, 54, 47], [now+120000, 100, 100],
  ]);
  await add(b, [[whole, null, 0], [now-step-120000, null, null]]);
  const initial = await dashboard();
  assert.deepEqual(initial.loadWindow[a][27], {cpu:98.25, memory:71, cpuCount:3, memoryCount:4});
  assert.deepEqual(initial.loadWindow[b][27], {cpu:null, memory:0, cpuCount:0, memoryCount:1});
  assert.ok(initial.loadWindow[empty].every(bin => bin === null));

  // A shortened retention window applies even before cron removes the old rows.
  await db.prepare('UPDATE instance_settings SET preferences=?').bind(
    JSON.stringify({...initial.settings.values, sampleHours:24})).run();
  assert.ok((await dashboard()).loadWindow[a].slice(0,24).every(bin => bin === null));
  await db.prepare('DELETE FROM samples WHERE projectId=? AND id=?').bind(a,peak.id).run();
  readings.splice(readings.indexOf(peak), 1);
  await add(a, [[whole + 900000, 59, null]]);
  assert.deepEqual((await dashboard()).loadWindow[a][27], {cpu:59, memory:71, cpuCount:3, memoryCount:4});
  await db.prepare('DELETE FROM samples WHERE projectId=?').bind(a).run();
  assert.equal(await db.prepare('SELECT * FROM load_hours WHERE projectId=?').bind(a).first(), null);
  await db.prepare('DELETE FROM projects WHERE id=?').bind(b).run();
  assert.equal(await db.prepare('SELECT * FROM load_hours').first(), null);
});
