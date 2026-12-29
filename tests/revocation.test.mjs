import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fingerprint } from '../agent/reports.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

// Pause only the marked request, after validation but before its D1 transaction.
// The owner uses the ordinary API in the meantime. All SQL still runs in D1.
async function instrumentWorker() {
  const {build} = createRequire(import.meta.resolve('wrangler'))('esbuild');
  const entry = process.env.ALIGATOR_COMPILED === '1' ? './.local/worker/index.js' : './worker/index.ts';
  const contents = `
    import api from "${entry}";
    export default {
      fetch(request, env, ctx) {
        if (!request.headers.has("x-test-pause")) return api.fetch(request,env,ctx);
        const db = env.DB;
        let paused = false;
        const DB = {
          prepare: db.prepare.bind(db),
          async batch(statements) {
            if (!paused) {
              paused = true;
              await env.BARRIER.fetch("https://barrier.test/");
            }
            return db.batch(statements);
          }
        };
        return api.fetch(request,{...env,DB},ctx);
      }
    };
  `;
  const bundle = await build({
    stdin:{contents, resolveDir:process.cwd()}, write:false, bundle:true, format:'esm',
    platform:'node', conditions:['workerd','worker','browser'], external:['node:*'], target:'es2022',
  });
  return bundle.outputFiles[0].text;
}

const identity = () => randomBytes(32).toString('base64url');
const config = token => ({
  name:'Test', host:'Test host', heartbeatSeconds:300, backupHours:0, fingerprint:fingerprint(token),
});
const heartbeat = () => ({
  id:randomUUID(), at:Date.now(), type:'heartbeat', cpu:20, memory:30, disk:95, uptimeSeconds:90, checks:[],
});
const job = () => ({
  id:randomUUID(), at:Date.now(), type:'backup', snapshot:'test', status:'failure',
  error:'source', bytes:0, durationMs:100,
});
const conflict = event => event.type === 'heartbeat' ? {...event,cpu:50} : {...event,bytes:3};

async function instance(t) {
  const provider = fakeGoogle();
  const origin = provider.bindings.AUTH_ORIGIN;
  const base = origin + '/api/v1/';
  let gate;
  const mf = await runtime({
    script:await instrumentWorker(), bindings:provider.bindings, outboundService:provider.outboundService,
    serviceBindings:{ BARRIER:async () => {
      gate.entered.resolve();
      await gate.resume.promise;
      return new Response(null,{status:204});
    }},
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB','api');
  const {cookie} = await localSession(mf, provider);

  async function owner(method, path, body) {
    const response = await mf.dispatchFetch(base + 'projects' + path, {
      method, headers:{origin,cookie,'content-type':'application/json'}, body:JSON.stringify(body),
    });
    assert.equal(response.status, method==='POST' && !path ? 201 : 200);
    return response.json();
  }
  const enroll = token => owner('POST','',config(token));
  async function report(token, event, pause = false) {
    const response = await mf.dispatchFetch(base + 'events', {
      method:'POST', body:JSON.stringify(event),
      headers:{authorization:'Bearer ' + token, 'content-type':'application/json', ...(pause && {'x-test-pause':'1'})},
    });
    if (response.status === 401) assert.ok((await response.json()).error === 'Invalid agent.');
    else await response.body?.cancel();
    return response.status;
  }
  async function race(token, event, change) {
    gate = {entered:Promise.withResolvers(), resume:Promise.withResolvers()};
    const status = report(token,event,true);
    try {
      await Promise.race([gate.entered.promise, status.then(() => assert.fail('Write never reached the barrier'))]);
      await change();
    } finally {
      gate.resume.resolve();
    }
    return status;
  }
  async function counts() {
    return db.prepare(`SELECT (SELECT count(*) FROM samples) samples, (SELECT count(*) FROM jobs) jobs,
      (SELECT count(*) FROM load_hours) hours, (SELECT count(*) FROM alerts) alerts`).first();
  }
  return {enroll, owner, report, race, counts};
}

test('owner changes invalidate in-flight reports before either writes or replay acknowledgments', {timeout:20000}, async t => {
  const {enroll, owner, race, report, counts} = await instance(t);
  for (const action of ['revoke','rotate','delete','reenroll']) {
    for (const make of [heartbeat,job]) {
      for (const mode of ['insert','replay','conflict']) {
        const token = identity();
        const {id} = await enroll(token);
        const event = make();
        if (mode !== 'insert') assert.equal(await report(token,event), 200);
        let afterChange;
        const status = await race(token, mode === 'conflict' ? conflict(event) : event, async () => {
          if (action === 'revoke') await owner('POST','/'+id+'/revoke',{});
          else if (action === 'rotate') await owner('PUT','/'+id,config(identity()));
          else {
            await owner('DELETE','/'+id);
            // Even re-enrolling that fingerprint under a new project cannot
            // redirect the old project's in-flight request.
            if (action === 'reenroll') await enroll(token);
          }
          afterChange = await counts();
        });
        assert.equal(status,401,action+' '+event.type+' '+mode);
        assert.deepEqual(await counts(), afterChange);
      }
    }
  }
});

test('active enrollment accepts metadata edits, preserves quotas and rejects conflicting IDs', {timeout:10000}, async t => {
  const {enroll, owner, race, report, counts} = await instance(t);
  const token = identity();
  const {id} = await enroll(token);
  const edit = () => owner('PUT','/'+id,{...config(token), host:'Edited host'});
  assert.equal(await report(identity(),{}), 401);
  assert.equal(await report(token,{}), 400);
  for (const make of [heartbeat,job]) {
    const event = make();
    assert.equal(await race(token,event,edit), 200);
    const stored = await counts();
    assert.equal(await race(token,event,edit), 200);
    assert.equal(await race(token,conflict(event),edit), 409);
    assert.deepEqual(await counts(), stored);
  }
  assert.equal(await report(token,heartbeat()), 429);
  const rotated = identity();
  await owner('PUT','/'+id,config(rotated));
  assert.equal(await report(token,job()), 401);
  assert.equal(await report(rotated,job()), 200);
});
