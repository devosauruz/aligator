import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod, copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { backup, initBackupKey, listSnapshots, restore, verify } from '../agent/backup.mjs'
import { partSize } from '../agent/archive.mjs'

async function setup(t) {
  const path = await mkdtemp(join(tmpdir(), 'aligator-vault-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  const config = {
    stateDir: join(path, 'state'), source: join(path, 'source'),
    destination: join(path, 'vault'), readKiB: 65536, keep: 2,
  }
  await mkdir(config.source)
  await initBackupKey(config)
  const file = join(config.source, 'secret name')
  await writeFile(file, 'private data')
  const vault = async () => join(config.destination, (await readdir(config.destination))[0])
  return { path, config, file, vault }
}

test('full backup encrypts names and content, restores multiple parts and checks disk reads', async t => {
  const { path, config, vault } = await setup(t)
  assert.deepEqual(await listSnapshots(config), [])
  await mkdir(join(config.source, 'nested', 'empty'), { recursive: true })
  const body = Buffer.alloc(partSize + 123, 37)
  await writeFile(join(config.source, 'nested', 'binary'), body)
  await writeFile(join(config.source, 'empty file'), '')
  const result = await backup(config)
  const { snapshotId: id } = result
  assert.equal(result.files, 3)
  assert.equal(result.bytes, body.length + 'private data'.length)
  assert.equal(result.retainedCount, 1)
  const root = await vault()
  let stored = 0
  for (const name of await readdir(root)) {
    const record = await readFile(join(root, name))
    stored += record.length
    assert(!record.includes('private data') && !record.includes('secret name'))
  }
  assert.equal(stored, result.retainedBytes)
  assert.deepEqual(await listSnapshots(config), [id])
  assert.equal((await verify(config, id)).files, 3)
  assert.deepEqual((await readdir(config.stateDir)).sort(), ['.gitignore', 'history.json', 'key', 'verified.json'])

  const target = join(path, 'restore')
  const fresh = { ...config, source: undefined }
  await restore(fresh, id, target)
  assert.deepEqual(await readFile(join(target, 'nested', 'binary')), body)
  assert.deepEqual(await readdir(join(target, 'nested', 'empty')), [])
  assert.equal((await stat(join(target, 'empty file'))).size, 0)
  await assert.rejects(restore(fresh, id, target), { code: 'destination' })
  assert.equal(await readFile(join(target, 'secret name'), 'utf8'), 'private data')
})

test('corrupt parts and swapped manifests fail closed and leave no partial restore', async t => {
  const { config, path, vault } = await setup(t)
  const first = (await backup(config)).snapshotId
  const second = (await backup(config)).snapshotId
  const root = await vault()
  const target = join(path, 'restore')
  const part = join(root, first + '.000000')
  const bytes = await readFile(part)
  bytes[12] ^= 1
  await writeFile(part, bytes)
  await assert.rejects(restore(config, first, target), { code: 'integrity' })
  await assert.rejects(stat(target), { code: 'ENOENT' })
  await writeFile(join(root, second + '.index'), await readFile(join(root, first + '.index')))
  await assert.rejects(verify(config, second), { code: 'integrity' })
  await assert.rejects(verify(config, '../key'), { code: 'config' })
  assert.deepEqual((await readdir(config.stateDir)).sort(), ['.gitignore', 'history.json', 'key'])
})

test('refuses key replacement, insecure permissions, unsafe sources and empty dumps', async t => {
  const { path, config, file } = await setup(t)
  const key = join(config.stateDir, 'key')
  assert.equal(await readFile(join(config.stateDir, '.gitignore'), 'utf8'), '*\n')
  const original = await readFile(key)
  await assert.rejects(initBackupKey(config), { code: 'config' })
  assert.deepEqual(await readFile(key), original)
  await chmod(key, 0o644)
  await assert.rejects(backup(config), { code: 'config' })
  await chmod(key, 0o600)
  await assert.rejects(initBackupKey({ ...config, stateDir: join(config.source, 'secret') }), { code: 'config' })
  assert(!existsSync(join(config.source, 'secret')))
  await assert.rejects(backup({ ...config, keepp: 100 }), { code: 'config' })
  await assert.rejects(backup({ ...config, keep: null }), { code: 'config' })
  await assert.rejects(backup({ ...config, minBytes: 1024 }), { code: 'source' })
  await assert.rejects(backup({ ...config, source: path }), { code: 'config' })
  await assert.rejects(backup({ ...config, destination: join(config.source, 'bad') }), { code: 'config' })
  await assert.rejects(backup({ ...config, maxBytes: 1 }), { code: 'capacity' })
  await symlink(key, join(config.source, 'unsafe'))
  await assert.rejects(backup(config), { code: 'source' })
  await rm(join(config.source, 'unsafe'))
  await link(file, join(path, 'shared'))
  await assert.rejects(backup(config), { code: 'source' })
  await rm(file)
  await assert.rejects(backup(config), { code: 'source' })
  assert.deepEqual(await listSnapshots(config), [])
  await mkdir(join(config.stateDir, 'lock'))
  await assert.rejects(backup(config), { code: 'busy' })
})

test('rotation only prunes owned records and preserves one proven drill outside the window', async t => {
  const { config, vault } = await setup(t)
  const pin = (await backup(config)).snapshotId
  await verify(config, pin)
  const root = await vault()
  await writeFile(join(root, 'unrelated'), 'preserve me')
  await backup(config)
  await backup(config)
  const current = await backup(config)
  assert.equal(current.retainedCount, config.keep + 1)
  const ids = await listSnapshots(config)
  assert(ids.includes(pin) && ids.includes(current.snapshotId))
  assert.equal(await readFile(join(root, 'unrelated'), 'utf8'), 'preserve me')
  assert.equal((await verify(config, pin)).files, 1)
})

test('a changed source, forged inventory or missing replacement cannot rotate a good copy away', async t => {
  const { path, config, vault } = await setup(t)
  const first = (await backup(config)).snapshotId
  const root = await vault()
  const alternate = join(path, 'other-source')
  await mkdir(alternate)
  await writeFile(join(alternate, 'other'), 'wrong project')
  await assert.rejects(backup({ ...config, source: alternate }), { code: 'config' })
  const forged = join(root, '20990101T000000Z-000123456789.index')
  await writeFile(forged, 'untrusted')
  const second = (await backup(config)).snapshotId
  assert((await listSnapshots(config)).includes(first))
  await rm(join(root, second + '.000000'))
  await assert.rejects(backup(config), { code: 'integrity' })
  assert.equal((await verify(config, first)).files, 1)
  assert.equal(await readFile(forged, 'utf8'), 'untrusted')
})

test('recover an older full snapshot with only its files and an escrowed key after losing the host', async t => {
  const { config, path, file, vault } = await setup(t)
  const older = await backup(config)
  await writeFile(file, 'new version')
  const newest = await backup(config)
  const root = await vault()
  const recovery = { destination: config.destination, stateDir: join(path, 'recovery') }
  await mkdir(recovery.stateDir, { mode: 0o700 })
  const key = await readFile(join(config.stateDir, 'key'))
  await writeFile(join(recovery.stateDir, 'key'), key, { mode: 0o600 })
  await rm(config.stateDir, { recursive: true })
  await rm(config.source, { recursive: true })
  for (const name of await readdir(root)) {
    if (!name.startsWith(older.snapshotId + '.')) await rm(join(root, name))
  }
  await assert.rejects(verify(recovery, newest.snapshotId))
  assert.deepEqual(await listSnapshots(recovery), [older.snapshotId])
  assert.equal((await verify(recovery, older.snapshotId)).bytes, older.bytes)
  const target = join(path, 'chosen')
  await restore(recovery, older.snapshotId, target)
  assert.equal(await readFile(join(target, 'secret name'), 'utf8'), 'private data')
})

test('a restored SQLite online export opens read-only with the expected transaction and integrity', async t => {
  const { DatabaseSync, backup: exportDatabase } = await import('node:sqlite')
  const { path, config } = await setup(t)
  const live = new DatabaseSync(join(path, 'isolated.sqlite'))
  try {
    live.exec("PRAGMA journal_mode=WAL; CREATE TABLE receipts (id INTEGER); INSERT INTO receipts VALUES (1)")
    await exportDatabase(live, join(config.source, 'export.sqlite'))
    live.exec('INSERT INTO receipts VALUES (2)')
    const { snapshotId } = await backup(config)
    const output = join(path, 'db-check')
    await restore(config, snapshotId, output)
    const recovered = new DatabaseSync(join(output, 'export.sqlite'), { readOnly: true })
    try {
      assert.equal(recovered.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      assert.deepEqual(recovered.prepare('SELECT id FROM receipts').all().map(row => row.id), [1])
      assert.equal(live.prepare('SELECT count(*) AS n FROM receipts').get().n, 2)
    } finally {
      recovered.close()
    }
  } finally {
    live.close()
  }
})

test('a conservative read budget paces a capture and leaves the source untouched', async t => {
  const { config, file } = await setup(t)
  await writeFile(file, Buffer.alloc(65536, 42))
  const source = await stat(file)
  const start = performance.now()
  await backup({ ...config, readKiB: 128 })
  assert(performance.now() - start >= 400)
  assert.equal((await stat(file)).mtimeMs, source.mtimeMs)
})

test('Drive requires an explicit private drive.file configuration and a dedicated subpath', async t => {
  const { path, config } = await setup(t)
  const rcloneConfig = join(path, 'rclone.conf')
  const options = { ...config, destination: 'private:backup', rcloneConfig }
  await writeFile(rcloneConfig, '[private]\ntype = drive\nscope = drive\n', { mode: 0o600 })
  await assert.rejects(backup(options), { code: 'config' })
  await writeFile(rcloneConfig, '[private]\ntype = drive\nscope = drive.file\n')
  for (const destination of ['private:', 'private:../outside', ':drive:backup', 'other:test', 'private:sub:bad']) {
    await assert.rejects(backup({ ...options, destination }), { code: 'config' })
  }
  await chmod(rcloneConfig, 0o644)
  await assert.rejects(backup(options), { code: 'config' })
})

const localBin = resolve('.local/bin')
const rcloneAvailable = [localBin, ...process.env.PATH.split(':')].some(bin => existsSync(join(bin, 'rclone')))

test('offline CLI resumes a failed upload, rotates, lists and restores via real local rclone',
  { skip: !rcloneAvailable && 'rclone executable unavailable' }, async t => {
    const { config, file, path, vault } = await setup(t)
    config.rcloneConfig = join(path, 'rclone.conf')
    config.bandwidthKiB = 65536
    await writeFile(config.rcloneConfig, '', { mode: 0o600 })
    const cliConfig = join(path, 'config.json')
    await writeFile(cliConfig, JSON.stringify({ backup: config }), { mode: 0o600 })
    const invoke = (args, PATH = localBin + ':' + process.env.PATH) =>
      promisify(execFile)(process.execPath, ['agent/cli.mjs', ...args, '--config', cliConfig], { env: { PATH, HOME: path } })
    const previous = JSON.parse((await invoke(['backup', '--offline'])).stdout)
    const binary = join(config.source, 'binary')
    await writeFile(binary, Buffer.alloc(partSize, 23))
    let failed
    await assert.rejects(invoke(['backup', '--offline'], path), error => {
      assert.equal(error.code, 1)
      failed = JSON.parse(error.stdout)
      assert.equal(failed.error, 'transfer')
      assert(!error.stdout.includes(path) && !error.stderr.includes(path))
      return true
    })
    // Simulate losing the connection after exactly one of two immutable parts.
    const partial = failed.snapshot + '.000000'
    const partialPath = join(await vault(), partial)
    await copyFile(join(config.stateDir, 'upload-' + failed.snapshot, partial), partialPath)
    const before = await stat(partialPath)
    assert.deepEqual(JSON.parse((await invoke(['list'])).stdout), [previous.snapshot])
    await writeFile(file, 'changed after staging')
    await rm(binary)
    const completed = JSON.parse((await invoke(['backup', '--offline'])).stdout)
    assert.equal(completed.snapshot, failed.snapshot)
    assert.equal(completed.status, 'success')
    assert.equal((await stat(partialPath)).ino, before.ino)
    assert.equal((await stat(partialPath)).mtimeMs, before.mtimeMs)
    const target = join(path, 'recovered')
    await invoke(['restore', '--offline', '--snapshot', completed.snapshot, '--destination', target])
    assert.equal(await readFile(join(target, 'secret name'), 'utf8'), 'private data')
    assert.deepEqual(await readFile(join(target, 'binary')), Buffer.alloc(partSize, 23))
    for (let i = 0; i < 3; i++) await invoke(['backup', '--offline'])
    const ids = JSON.parse((await invoke(['list'])).stdout)
    assert.equal(ids.length, 3)
    assert(ids.includes(completed.snapshot))
  })
