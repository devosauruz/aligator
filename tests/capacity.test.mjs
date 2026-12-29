import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, statfs, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { backup, configuredKeep, initBackupKey, verify } from '../agent/backup.mjs'
import { localVault, rcloneVault } from '../agent/vault.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'aligator-capacity-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return {
    stateDir: join(root, 'state'), source: join(root, 'source'), destination: join(root, 'vault'), keep: 2,
  }
}

test('capacity reporting is opt-in and uses the destination filesystem after rotation', async t => {
  const config = await fixture(t)
  await mkdir(config.source)
  await writeFile(join(config.source, 'data'), 'local example')
  await initBackupKey(config)
  for (const reportCapacity of ['true', 1, null]) {
    const invalid = { ...config, reportCapacity }
    assert.throws(() => configuredKeep(invalid), { code: 'config' })
    await assert.rejects(backup(invalid), { code: 'config' })
  }
  assert.equal(Object.hasOwn(await backup(config), 'capacity'), false)
  assert.equal(Object.hasOwn(await backup({ ...config, reportCapacity: false }), 'capacity'), false)
  const enabled = { ...config, reportCapacity: true }
  const result = await backup(enabled)
  assert.equal(result.retainedCount, 2)
  const root = join(config.destination, (await readdir(config.destination))[0])
  const { blocks, bsize } = await statfs(root, { bigint: true })
  const { availableBytes } = result.capacity
  assert.deepEqual(result.capacity, { scope: 'filesystem', totalBytes: Number(blocks * bsize), availableBytes })
  assert.ok(Number.isSafeInteger(availableBytes) && availableBytes >= 0 && availableBytes <= result.capacity.totalBytes)
  assert.equal(BigInt(availableBytes) % bsize, 0n)
  assert.equal(Object.hasOwn(await verify(enabled, result.snapshotId), 'capacity'), false)
})

test('absolute rclone destinations use statfs without invoking rclone and unavailable paths return nulls', async t => {
  const config = await fixture(t)
  await mkdir(config.destination)
  const rcloneConfig = config.destination + '.conf'
  await writeFile(rcloneConfig, '', { mode: 0o600 })
  const root = join(config.destination, 'namespace')
  let calls = 0
  const transport = await rcloneVault(root, { ...config, rcloneConfig }, async () => { calls++ })
  const unavailable = { scope: 'filesystem', totalBytes: null, availableBytes: null }
  assert.deepEqual(await transport.capacity(), unavailable)
  assert.deepEqual(await localVault(root, { readKiB: 1024 }).capacity(), unavailable)
  await mkdir(root)
  const { blocks, bsize } = await statfs(root, { bigint: true })
  assert.equal((await transport.capacity()).totalBytes, Number(blocks * bsize))
  assert.equal(calls, 0)
})

test('guarded Drive quota reads accept only explicit safe total and free bytes', async t => {
  const config = await fixture(t)
  const rcloneConfig = config.destination + '.conf'
  const options = { ...config, destination: 'test:exports', rcloneConfig }
  const root = options.destination + '/namespace'
  const calls = []
  let output
  const execute = async (...args) => {
    calls.push(args)
    if (output instanceof Error) throw output
    return { stdout: typeof output === 'string' ? output : JSON.stringify(output) }
  }
  await writeFile(rcloneConfig, '[test]\ntype = drive\nscope = drive\n', { mode: 0o600 })
  await assert.rejects(rcloneVault(root, options, execute), { code: 'config' })
  await writeFile(rcloneConfig, '[test]\ntype = drive\nscope = drive.file\n')
  const vault = await rcloneVault(root, options, execute)
  assert.equal(calls.length, 0)
  const cases = [
    [{ total: 500, free: 100, other: 350 }, 500, 100],
    [{ used: 90, total: 100 }, 100, null],
    [{ used: 10, free: 0 }, null, 0],
    [{ used: 1, trashed: 2, other: 3 }, null, null],
    [{ total: 1, free: 2 }, 1, null],
    [{ total: 2 ** 53, free: 12 }, null, 12],
    [{ total: -1, free: '1' }, null, null],
    [{ total: 1.3, free: -3 }, null, null],
    ['invalid JSON containing private details', null, null],
    [new Error('private path ' + rcloneConfig), null, null],
  ]
  for (const [value, totalBytes, availableBytes] of cases) {
    output = value
    assert.deepEqual(await vault.capacity(), { scope: 'drive', totalBytes, availableBytes })
  }
  assert.equal(calls.length, cases.length)
  const [executable, args, limits] = calls[0]
  assert.equal(executable, 'rclone')
  assert.deepEqual(args.slice(0, 3), ['about', root, '--json'])
  assert.equal(args[args.indexOf('--config') + 1], await realpath(rcloneConfig))
  assert.ok(limits.timeout > 0 && limits.timeout <= 5000 && limits.maxBuffer <= 8192)
})
