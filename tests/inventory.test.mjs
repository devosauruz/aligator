import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { fingerprint } from '../agent/reports.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';
import { runtime } from './runtime.mjs';

async function instance(t) {
  const provider = fakeGoogle();
  const origin = provider.bindings.AUTH_ORIGIN;
  const mf = await runtime({ bindings:provider.bindings, outboundService:provider.outboundService });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB', 'api');
  const {cookie} = await localSession(mf, provider);
  const token = randomBytes(32).toString('base64url');
  const agent = {authorization:'Bearer ' + token};
  const owner = {cookie, origin};

  async function api(path, headers, body, status, method = body ? 'POST' : 'GET') {
    const response = await mf.dispatchFetch(origin + '/api/v1/' + path, {
      method, headers: {...headers, 'content-type':'application/json'},
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, path + ' expected ' + status);
    return response.json();
  }
  const {id} = await api('projects', owner, {
    name:'Test', host:'Local', fingerprint:fingerprint(token), heartbeatSeconds:60, backupHours:0,
  }, 201);
  const report = (body, status = 200) => api('events', agent, body, status);
  const read = (path = 'dashboard') => api(path, owner, undefined, 200);
  // Only the local receipt timestamp moves. Report timestamps retain their actual order.
  const advance = () => db.prepare('UPDATE samples SET received=received-60000 WHERE projectId=?').bind(id).run();
  return {id, api, report, read, advance, owner, agent};
}

function heartbeat(network, at = Date.now()) {
  return {id:randomUUID(), type:'heartbeat', at, cpu:0, memory:null, disk:18, uptimeSeconds:100, checks:[], network};
}

function backup(fields) {
  return {id:randomUUID(), type:'backup', at:Date.now(), snapshot:'example', status:'success',
    bytes:1234, durationMs:500, retainedCount:1, ...fields};
}

const listener = {protocol:'tcp', address:'::1', port:8080};
const network = {platform:'linux', arch:'x64', addresses:['192.0.2.1', '2001:db8::a'], listeners:[listener], truncated:false};
const capacity = {scope:'filesystem', totalBytes:4096, availableBytes:2048};

test('network and capacity require an enrolled writer and an authenticated reader', async t => {
  const {id, api, report, read, owner, agent} = await instance(t);
  const sample = heartbeat(network);
  const job = backup({capacity});
  await api('events', {}, sample, 401);
  await api('events', owner, job, 403);
  await report(sample);
  await report(job);
  await report(sample);
  await report({...sample, network:null}, 409);
  await report({...job, capacity:{...capacity, totalBytes:null}}, 409);
  for (const path of ['dashboard','history','projects/'+id+'/samples']) {
    await api(path, {}, undefined, 401);
    await api(path, agent, undefined, 401);
  }
  const {projects, events, alerts} = await read();
  assert.deepEqual(projects[0].heartbeat.network, network);
  assert.deepEqual(projects[0].inventory.capacity, capacity);
  assert.deepEqual(events[0].capacity, capacity);
  assert.deepEqual(await read('history'), events);
  assert.deepEqual(alerts, []);
  assert.deepEqual(await read('projects/'+id+'/samples'), [{at:sample.at, cpu:0, memory:null, disk:18}]);
  await api('projects/'+id+'/revoke', owner, {}, 200);
  await report(job, 401);
});

test('listener inventory accepts only bounded, distinct literal endpoints with no reachability claims', async t => {
  const {report, read, advance} = await instance(t);
  const addresses = Array.from({length:8}, (_, i) => '192.0.2.' + (i+1));
  const listeners = Array.from({length:24}, (_, i) => ({protocol:'udp', address:'0.0.0.0', port:i+1}));
  const invalidAddresses = [
    '', 'internal.test', '127.1', '0x7f000001', '012.1.2.3', '192.0.2.256', '192.0.2.1/24', '::g',
    '[::1]', 'fe80::1%eth0', '::1/128', '::1\n', ' 127.0.0.1', null, 1234,
  ];
  for (const invalid of [
    {}, [], false, {...network, platform:'windows'}, {...network, arch:'x86'},
    {...network, truncated:0}, {...network, truncated:undefined}, {...network, public:true},
    ...[{}, undefined, [...addresses,'192.0.2.9'], ['::1','0:0:0:0:0:0:0:1'], ['2001:db8::A','2001:db8::a'],
      ...invalidAddresses.map(address => [address])].map(addresses => ({...network, addresses})),
    ...[undefined, true, [null], [...listeners,listener], [listener,listener],
      [listener,{...listener,address:'0:0:0:0:0:0:0:1'}], [{...listener,reachable:true}],
      [{...listener,protocol:'http'}], [{...listener,address:undefined}],
      ...invalidAddresses.map(address => [{...listener,address}]),
      ...[0,-1,65536,1.25,'443',undefined].map(port => [{...listener,port}])].map(listeners => ({...network,listeners})),
  ]) await report(heartbeat(invalid), 400);
  assert.equal((await read()).projects[0].heartbeat, null);

  let at = Date.now()-1000;
  for (const value of [
    {...network, addresses, listeners, truncated:true},
    {...network, addresses:['::ffff:192.0.2.1'], listeners:[listener, {...listener,protocol:'udp'}, {...listener,port:65535}]},
    {...network, platform:'darwin', arch:'arm64', addresses:[], listeners:null},
    {...network, platform:'other', arch:'other', addresses:null, listeners:[]},
    null, undefined,
  ]) {
    await advance();
    await report(heartbeat(value, at++));
    assert.deepEqual((await read()).projects[0].heartbeat.network, value);
  }
});

test('capacity needs retained inventory on successful backups and never carries over to newer inventories', async t => {
  const {report, read} = await instance(t);
  for (const invalid of [
    null, [], {}, {...capacity, scope:'bucket'}, {...capacity, totalBytes:undefined},
    {...capacity, availableBytes:undefined}, {...capacity, availableBytes:4097}, {...capacity, root:'/secret'},
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER+1, '34'].flatMap(n => [
      {...capacity, totalBytes:n, availableBytes:null}, {...capacity, availableBytes:n, totalBytes:null},
    ]),
  ]) await report(backup({capacity:invalid}), 400);
  await report({...heartbeat(null), capacity}, 400);
  await report(backup({capacity, retainedCount:undefined}), 400);
  await report(backup({capacity, type:'restore'}), 400);
  await report(backup({capacity, status:'failure', error:'transfer'}), 400);
  await report(backup({network}), 400);
  assert.equal((await read()).projects[0].inventory, null);

  let at = Date.now()-1000;
  for (const fields of [
    {capacity:{scope:'drive',totalBytes:null,availableBytes:null}},
    {capacity:{...capacity,totalBytes:null}},
    {capacity:{...capacity,totalBytes:Number.MAX_SAFE_INTEGER,availableBytes:null}},
    {capacity:{...capacity,totalBytes:0,availableBytes:0}, retainedBytes:0, retainedCount:undefined},
    {retainedCount:0},
  ]) {
    await report(backup({...fields, at:at++}));
    assert.deepEqual((await read()).projects[0].inventory.capacity, fields.capacity);
  }
});

test('only signed-in operators can assign a named color without editing server settings', async t=>{
  const {id,api,read,owner,agent} = await instance(t);
  const route='projects/'+id+'/color';
  const update=(body,headers=owner,status=200)=>api(route,headers,body,status,'PUT');
  const change={color:'Sky'};
  await update(change,{origin:owner.origin},401);
  await update(change,{...agent,origin:owner.origin},401);
  await update(change,{...owner,origin:'https://other.example.test'},403);
  for(const payload of [{},{color:1},{color:'sky'},{color:'red'},{color:'#abcdef'},{...change,host:'new'}]){
    await update(payload,owner,400);
  }
  const before=(await read()).projects[0];
  assert.equal(before.color,null);
  assert.deepEqual(await update(change),change);
  assert.deepEqual((await read()).projects[0],{...before,...change});
  await api('events',agent,{...heartbeat(null),color:'Rose'},400);
  await update({color:null});
  assert.deepEqual((await read()).projects[0],before);
  await api('projects/'+randomUUID()+'/color',owner,change,404,'PUT');

});
