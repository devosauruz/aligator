import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import test from 'node:test';
import {accept,loopback} from './agent-fixture.mjs';
import {post} from '../agent/reports.mjs';
import { settings } from '../agent/checks.mjs';
import { networkInventory } from '../agent/network.mjs';

const header = '  sl  local_address rem_address   st tx_queue rx_queue uid inode\n';
const paths = ['/proc/net/tcp', '/proc/net/tcp6', '/proc/net/udp', '/proc/net/udp6'];
const empty4 = '00000000';
const empty6 = '0'.repeat(32);
const ip = address => ({ address, internal: false, mac: 'private-hardware-address' });

function row(address, port, state, peer = '0'.repeat(address.length) + ':0000') {
  return '  10: ' + address + ':' + port.toString(16).padStart(4, '0') + ' ' + peer +
    ' ' + state + ' 00000000:00000000 private-owner private-inode\n';
}

// Every source is synthetic, including the file API, platform, byte order and interfaces.
function fixture({ interfaces = {}, tables = {}, chunkSize = Infinity } = {}) {
  const calls = [];
  return {
    calls, platform: 'linux', arch: 'x64', order: 'LE',
    networkInterfaces: () => interfaces,
    async open(path, flags) {
      const call = { path, flags, reads: 0, size: 0, closed: false };
      calls.push(call);
      const name = path.split('/').at(-1);
      const rows = tables[name];
      if (rows === null) throw new Error('private filesystem error');
      const columns = name.endsWith('6') ? header.replace('rem_', 'remote_') : header;
      const data = Buffer.from(columns + (rows ?? ''));
      return {
        stat: async () => ({ isFile: () => true }),
        async read(buffer, offset, length) {
          call.reads++;
          const bytesRead = data.copy(buffer, offset, call.size, call.size + Math.min(length, chunkSize));
          call.size += bytesRead;
          return { bytesRead };
        },
        async close() { call.closed = true; },
      };
    },
  };
}

test('network inventory accepts only a top-level explicit boolean and defaults off', () => {
  assert.equal(settings({}).networkInventory, false);
  for (const value of [true, false]) assert.equal(settings({ networkInventory: value }).networkInventory, value);
  for (const value of ['true', 1, null, [], { path: '/arbitrary' }]) {
    assert.throws(() => settings({ networkInventory: value }), /Invalid networkInventory/);
  }
});

test('only interface IPs and distinct TCP listeners or unconnected UDP bindings leave the agent', async () => {
  const source = fixture({
    interfaces: {
      'private-device': [
        { ...ip('192.0.2.50'), internal: true }, ip('127.0.0.2'), ip('::1'), ip('169.254.10.10'),
        ip('fe80::1%private-device'), ip('febf::12'), ip('::'), ip('0.0.0.0'), ip('::ffff:127.0.0.1'),
        ip('private-host'), ip('192.0.2.1'), ip('2001:0DB8:0:0:0:0:0:1'),
      ],
      second: [ip('192.0.2.1'), ip('2001:db8::1'), ip('10.0.0.1')],
    },
    tables: {
      tcp: row('0100007F', 8080, '0A') + row('0100007f', 8080, '0a') + row(empty4, 443, '0A') +
        row('010200C0', 45000, '01', '026433C6:01BB') + row(empty4, 0, '0A'),
      tcp6: row('B80D0120000000000000000001000000', 8443, '0A') + row(empty6, 443, '0A'),
      udp: row('0100007F', 8080, '07') + row('010200C0', 53, '07') +
        row(empty4, 45678, '01', '026433C6:0035') + row(empty4, 56789, '07', '026433C6:0035'),
      udp6: row('00000000000000000000000001000000', 53, '07'),
    },
    chunkSize: 128,
  });
  const report = await networkInventory(source);
  assert.deepEqual(report, {
    platform: 'linux', arch: 'x64', truncated: false,
    addresses: ['192.0.2.1', '2001:db8::1', '10.0.0.1'],
    listeners: [
      { protocol: 'tcp', address: '127.0.0.1', port: 8080 },
      { protocol: 'tcp', address: '0.0.0.0', port: 443 },
      { protocol: 'tcp', address: '2001:db8::1', port: 8443 },
      { protocol: 'tcp', address: '::', port: 443 },
      { protocol: 'udp', address: '127.0.0.1', port: 8080 },
      { protocol: 'udp', address: '192.0.2.1', port: 53 },
      { protocol: 'udp', address: '::1', port: 53 },
    ],
  });
  assert.deepEqual(source.calls.map(c => c.path), paths);
  assert.ok(source.calls.every(c => c.closed && c.flags === (constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)));
});

test('empty, unsupported, unavailable and partially readable tables stay distinct', async () => {
  assert.deepEqual(await networkInventory(fixture()), {
    platform: 'linux', arch: 'x64', addresses: [], listeners: [], truncated: false,
  });
  const unsupported = fixture({ interfaces: { mock: [ip('192.0.2.1')] } });
  Object.assign(unsupported, { platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(await networkInventory(unsupported), {
    platform: 'darwin', arch: 'arm64', addresses: ['192.0.2.1'], listeners: null, truncated: false,
  });
  Object.assign(unsupported, { platform: 'private-platform', arch: 'private-arch' });
  assert.deepEqual(await networkInventory(unsupported), {
    platform: 'other', arch: 'other', addresses: ['192.0.2.1'], listeners: null, truncated: false,
  });
  assert.equal(unsupported.calls.length, 0);
  const denied = fixture({ tables: { tcp: null, tcp6: null, udp: null, udp6: null } });
  denied.networkInterfaces = () => { throw new Error('private device name'); };
  assert.deepEqual(await networkInventory(denied), {
    platform: 'linux', arch: 'x64', addresses: null, listeners: null, truncated: true,
  });
  const partial = fixture({ tables: { tcp: null, udp: 'bad row\n' + row('C0000201', 65535, '07') } });
  partial.order = 'BE';
  const result = await networkInventory(partial);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.listeners, [{ protocol: 'udp', address: '192.0.2.1', port: 65535 }]);
  assert.equal((await networkInventory(fixture({ tables: { tcp6: null } }))).listeners, null);
});

test('caps distinct entries, raw bytes and read calls even on busy or short-read tables', async () => {
  for (const extra of [0, 1]) {
    const source = fixture({
      interfaces: { mock: Array.from({ length: 8 + extra }, (_, i) => ip('192.0.2.' + (i + 1))) },
      tables: { tcp: Array.from({ length: 24 + extra }, (_, i) => row(empty4, i + 1, '0A')).join('') },
    });
    const result = await networkInventory(source);
    assert.equal(result.addresses.length, 8);
    assert.equal(result.listeners.length, 24);
    assert.equal(result.truncated, Boolean(extra));
  }
  const busy = fixture({ tables: { tcp: row(empty4, 80, '0A') + row(empty4, 1234, '01').repeat(1000) } });
  const bounded = await networkInventory(busy);
  assert.deepEqual(bounded.listeners, [{ protocol: 'tcp', address: '0.0.0.0', port: 80 }]);
  assert.equal(bounded.truncated, true);
  assert.equal(busy.calls[0].size, 16 * 1024 + 1);
  const slow = fixture({ chunkSize: 1 });
  assert.equal((await networkInventory(slow)).listeners, null);
  assert.ok(slow.calls.every(c => c.reads === 6 && c.closed));
});

test('a full heartbeat keeps checks and Docker if network metadata hits the transport limit', async t=>{
  const bodies=[];
  const endpoint=await loopback(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    assert.ok(Buffer.byteLength(body)<=8192);
    bodies.push(JSON.parse(body));
    accept(res);
  });
  const identity={endpoint,localHttp:true,token:'t'.repeat(43)};
  const addresses=Array.from({length:8},(_,i)=>'2001:db8:1111:2222:3333:4444:5555:123'+i);
  const network={platform:'linux',arch:'arm64',addresses,truncated:false,
    listeners:Array.from({length:24},(_,i)=>({protocol:'tcp',address:addresses[i%8],port:65000+i}))};
  const base={type:'heartbeat',id:'dddddddd-1111-2222-3333-444444444444',at:Date.now(),
    cpu:0,memory:0,disk:5,uptimeSeconds:1,checks:[],network};
  assert.equal((await post(identity,base)).status,'accepted');
  assert.deepEqual(bodies[0].network,network);
  const checks=Array.from({length:24},(_,i)=>({name:String(i).padStart(48,'"'),kind:'container',state:'unknown',latencyMs:1234.123456789123}));
  const containers=Array.from({length:12},(_,i)=>({name:String(i).padStart(63,'x'),state:'restarting',health:'unhealthy'}));
  const docker={status:'ok',at:base.at,containers,truncated:false};
  const policy={version:1,keep:30,schedule:{hourUtc:12,everyHours:48,jitterSeconds:3600,verifyEveryDays:60}};
  const combined={...base,checks,docker,policy};
  assert.ok(Buffer.byteLength(JSON.stringify(combined))>8192);
  assert.equal((await post(identity,combined)).status,'accepted');
  assert.deepEqual(bodies[1],{...combined,network:null});
});
