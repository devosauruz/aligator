import assert from 'node:assert/strict'
import { chmod, link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rcloneVault } from '../agent/vault.mjs'

// An inert INI and injected runner exercise guards without credentials or network access.
const ini = '[fixture]\ntype = drive\nscope = drive.file\n'
const denied = { code: 'config', message: 'Backup operation failed (config)' }

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'aligator-rclone-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const parent = join(base, 'private')
  const file = join(parent, 'rclone.conf')
  await mkdir(parent, { mode: 0o700 })
  await writeFile(file, ini, { mode: 0o600 })
  const execute = t.mock.fn(async () => ({ stdout: '[]' }))
  const vault = (rcloneConfig = file, destination = 'fixture:exports') =>
    rcloneVault(destination + '/namespace', { rcloneConfig, destination, stateDir: base }, execute)
  return { base, parent, file, vault, execute }
}

test('rclone rejects exposed directories and config files for both local and Drive transports', async t => {
  const { base, parent, file, vault, execute } = await fixture(t)
  for (const mode of [0o750, 0o711, 0o770, 0o500]) {
    await chmod(parent, mode)
    try {
      await assert.rejects(vault(), denied)
      await assert.rejects(vault(file, join(base, 'local')), denied)
    } finally {
      await chmod(parent, 0o700)
    }
  }
  await chmod(base, 0o770)
  await assert.rejects(vault(), denied)
  await chmod(base, 0o700)
  await chmod(file, 0o640)
  await assert.rejects(vault(), denied)
  assert.equal(execute.mock.callCount(), 0)
})

test('rclone refuses symlinked directories, path traversal, linked files and non-files', async t => {
  const { base, parent, file, vault, execute } = await fixture(t)
  const alias = join(base, 'alias')
  await symlink(parent, alias)
  await symlink(base, join(base, 'ancestor'))
  await symlink(file, file + '.link')
  for (const path of [
    join(alias, 'rclone.conf'), join(base, 'ancestor', 'private', 'rclone.conf'),
    alias + '/./rclone.conf', parent + '/../private/rclone.conf', file + '.link', parent,
  ]) await assert.rejects(vault(path), denied)
  await link(file, file + '.hardlink')
  await assert.rejects(vault(), denied)
  assert.equal(execute.mock.callCount(), 0)
})

test('rclone fails closed for a different agent owner', async t => {
  const { vault, execute } = await fixture(t)
  const otherUid = process.getuid() + 1
  t.mock.method(process, 'getuid', () => otherUid)
  await assert.rejects(vault(), denied)
  assert.equal(execute.mock.callCount(), 0)
})

test('rclone rechecks permissions, identity and declared scope between commands, allowing private refresh', async t => {
  const { parent, file, vault, execute } = await fixture(t)
  const transport = await vault()
  await transport.list()
  await writeFile(file + '.new', ini, { mode: 0o600 })
  await rename(file + '.new', file)
  await transport.list()
  assert.equal(execute.mock.callCount(), 2)

  await chmod(parent, 0o755)
  await assert.rejects(transport.list(), denied)
  assert.deepEqual(await transport.capacity(), { scope: 'drive', totalBytes: null, availableBytes: null })
  await chmod(parent, 0o700)
  await writeFile(file, ini.replace('drive.file', 'drive'))
  await assert.rejects(transport.list(), denied)
  await rename(file, file + '.saved')
  await symlink(file + '.saved', file)
  await assert.rejects(transport.list(), denied)
  await rename(parent, parent + '.old')
  await mkdir(parent, { mode: 0o700 })
  await writeFile(file, ini, { mode: 0o600 })
  await assert.rejects(transport.list(), denied)
  assert.equal(execute.mock.callCount(), 2)
})
