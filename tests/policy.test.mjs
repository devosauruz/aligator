import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { reportedPolicy } from '../agent/policy.mjs';
import { accept, cli, directory, loopback } from './agent-fixture.mjs';

const schedule = { hourUtc: 23, everyHours: 12, jitterSeconds: 0, verifyEveryDays: 7 };
const policy = { version: 1, keep: 2, schedule };

async function fixture(t) {
  const root = await directory(t);
  const agent = join(root, 'agent');
  const config = join(agent, 'config.json');
  const file = join(root, 'aligator-policy.json');
  const backup = {
    source: join(root, 'export'), destination: join(root, 'vault'), stateDir: join(root, 'state'),
    bandwidthKiB: 1234, maxBytes: 65536,
  };
  const events = [];
  const endpoint = await loopback(t, async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    events.push(JSON.parse(body));
    accept(res);
  });
  await cli(config, 'init', '--endpoint', endpoint, '--local-http');
  const input = { endpoint, backup, heartbeatSeconds: 600, timeoutMs: 250, diskPath: root, checks: [] };
  await writeFile(config, JSON.stringify(input));
  await writeFile(file, JSON.stringify(policy), { mode: 0o644 });
  const review = (...flags) => cli(config, 'policy', '--file', file, ...flags);
  return { agent, config, file, input, events, review };
}

test('preview is read-only, explicit policy application is private and retention waits for a real backup', async t => {
  const { agent, config, file, input, events, review } = await fixture(t);
  await mkdir(input.backup.source);
  await writeFile(join(input.backup.source, 'sample'), 'private test payload');
  await cli(config, 'init-key');
  const backup = async () => JSON.parse((await cli(config, 'backup', '--offline')).stdout);
  const list = async () => JSON.parse((await cli(config, 'list')).stdout);
  for (let i = 0; i < 3; i++) await backup();
  const before = await list();
  assert.equal(before.length, 3);
  const files = (await readdir(agent)).sort();
  const initial = await stat(config);
  const preview = await review();
  assert.match(preview.stdout, /Preview only/);
  assert.match(preview.stdout, /remove older snapshots/);
  assert.match(preview.stdout, /"keep":7/);
  assert.match(preview.stdout, /"keep":2/);
  assert.equal(await readFile(config, 'utf8'), JSON.stringify(input));
  assert.equal((await stat(config)).ino, initial.ino);
  const applied = await review('--apply');
  assert.match(applied.stdout, /Restart only the Aligator agent/);
  assert.doesNotMatch(preview.stdout + applied.stdout, /aligator-cli-|127\.0\.0\.1|private test payload/);
  const updated = await stat(config);
  assert.notEqual(updated.ino, initial.ino);
  assert.equal(updated.mode & 0o777, 0o600);
  assert.deepEqual((await readdir(agent)).sort(), files);
  const expected = { ...input, backup: { ...input.backup, keep: 2 } };
  assert.deepEqual(JSON.parse(await readFile(config)), { ...expected, schedule });
  assert.deepEqual(await list(), before);
  assert.equal(events.length, 0);
  assert.equal((await backup()).retainedCount, 2);
  await cli(config, 'heartbeat');
  assert.deepEqual(events[0].policy, policy);
  assert.doesNotMatch(JSON.stringify(events), /aligator-cli-|127\.0\.0\.1|private test payload/);
  await writeFile(file, JSON.stringify({ ...policy, schedule: null }));
  assert.match((await review('--apply')).stdout, /disabled/);
  assert.deepEqual(JSON.parse(await readFile(config)), expected);
  await cli(config, 'heartbeat');
  assert.deepEqual(events[1].policy, { ...policy, schedule: null });
  await cli(config, 'backup');
  assert.equal(events[2].type, 'backup');
  assert.ok(!('policy' in events[2]));
});

test('invalid, ambiguous or untrusted policy inputs never change the config or call the endpoint', async t => {
  const { agent, config, file, input, events, review } = await fixture(t);
  const files = (await readdir(agent)).sort();
  const bad = [
    null, [], { version: 1, keep: 3 }, { ...policy, version: 2 }, { ...policy, token: 'private-field' },
    ...[1, 91, 2.5, '7', null].map(keep => ({ ...policy, keep })),
    ...[
      false, [], { hourUtc: 0 }, { ...schedule, jitterSeconds: undefined }, { ...schedule, everyHours: undefined },
      ...[{ hourUtc: 24 }, { everyHours: 0 }, { everyHours: 721 }, { jitterSeconds: 1801 }, { verifyEveryDays: 0 },
        { verifyEveryDays: null }, { verifyEveryDays: 91 }, { command: 'private-field' }].map(fields => ({ ...schedule, ...fields })),
    ].map(schedule => ({ ...policy, schedule })),
  ];
  for (const raw of [...bad.map(value => JSON.stringify(value)), '{invalid', ' '.repeat(4096) + JSON.stringify(policy),
    '{"version":1,"keep":8,"keep":2,"schedule":null}']) {
    await writeFile(file, raw);
    await assert.rejects(review('--apply'), error => {
      assert.equal(error.code, 1);
      assert.doesNotMatch(error.stderr + error.stdout, /private-field|aligator-cli-|127\.0\.0\.1/);
      return true;
    });
  }
  await writeFile(file, JSON.stringify(policy));
  await assert.rejects(cli(join(agent, 'missing.json'), 'policy', '--file', file, '--apply'));
  await symlink(file, file + '.link');
  await assert.rejects(cli(config, 'policy', '--file', file + '.link', '--apply'));
  await assert.rejects(cli(config, 'policy', '--file', 'relative.json', '--apply'));
  await assert.rejects(review('--apply', '--apply'));
  await assert.rejects(review('--apply', '--offline'));
  await assert.rejects(cli(config, 'heartbeat', '--apply'));
  await chmod(file, 0o666);
  await assert.rejects(review('--apply'));
  await chmod(file, 0o644);
  await chmod(config, 0o644);
  await assert.rejects(review('--apply'));
  assert.equal(await readFile(config, 'utf8'), JSON.stringify(input));
  assert.deepEqual((await readdir(agent)).sort(), files);
  assert.deepEqual(events, []);
});

test('monitor-only and incomplete configurations have no policy, complete configurations report numeric defaults', async t => {
  const { config, input, events, review } = await fixture(t);
  const { backup } = input;
  for (const candidate of [undefined, {}, { ...backup, source: undefined }, { ...backup, keep: 0 },
    { ...backup, destination: 'drive:folder' }, { ...backup, destination: backup.source }, { ...backup, script: 'private' }]) {
    const original = JSON.stringify({ ...input, backup: candidate });
    await writeFile(config, original);
    await assert.rejects(review('--apply'));
    assert.equal(await readFile(config, 'utf8'), original);
    assert.equal(reportedPolicy({ backup: candidate }), undefined);
  }
  await cli(config, 'heartbeat');
  assert.ok(!('policy' in events[0]));
  const drive = { ...backup, destination: 'drive:folder', rcloneConfig: '/unused/no-secrets-here' };
  await writeFile(config, JSON.stringify({ ...input, backup: drive, schedule: { hourUtc: 0 } }));
  await cli(config, 'heartbeat');
  assert.deepEqual(events[1].policy, {
    version: 1, keep: 7, schedule: { hourUtc: 0, everyHours: 24, jitterSeconds: 300 },
  });
  assert.doesNotMatch(JSON.stringify(events), /aligator-cli-|drive:folder|no-secrets-here/);
});
