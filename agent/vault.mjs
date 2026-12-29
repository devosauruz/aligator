import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, opendir, realpath, rm, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BackupError, check, idPattern, overhead, pace, partSize, readRecord, space } from './archive.mjs'

const run = promisify(execFile)

// Quota is best-effort metadata. A failed measurement must not retry a completed backup.
async function capacity(scope, read) {
  const result = { scope, totalBytes: null, availableBytes: null }
  try {
    const { total, free } = await read()
    if (Number.isSafeInteger(total) && total >= 0) result.totalBytes = total
    if (Number.isSafeInteger(free) && free >= 0 && (result.totalBytes === null || free <= total)) {
      result.availableBytes = free
    }
  } catch {
    // Error messages and command output can contain private details.
  }
  return result
}

function filesystemCapacity(root) {
  return capacity('filesystem', async () => {
    const { blocks, bavail, bsize } = await statfs(root, { bigint: true })
    if (bsize <= 0n) return {}
    return { total: Number(blocks * bsize), free: Number(bavail * bsize) }
  })
}

async function putOnce(file, data) {
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600, flush: true })
    try {
      await link(temporary, file)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    check((await readRecord(file)).equals(data))
  } finally {
    await rm(temporary, { force: true })
  }
}

export function localVault(root, { reserve, readKiB }) {
  const throttle = pace(readKiB * 1024)
  return {
    capacity: () => filesystemCapacity(root),
    async list() {
      const entries = new Map()
      for await (const entry of await opendir(root)) {
        check(entries.size < 32000, 'capacity')
        if (entry.isFile()) entries.set(entry.name, (await lstat(join(root, entry.name))).size)
      }
      return entries
    },
    get: name => readRecord(join(root, name)),
    async put(stage, names) {
      await mkdir(root, { recursive: true, mode: 0o700 })
      check((await lstat(root)).isDirectory(), 'config')
      for (const name of names) {
        const data = await readRecord(join(stage, name))
        await space(root, data.length, reserve)
        await putOnce(join(root, name), data)
        await throttle(data.length)
      }
    },
    async fetch(stage, names) {
      for (const name of names) {
        const data = await this.get(name)
        await putOnce(join(stage, name), data)
        await throttle(data.length)
      }
    },
    async remove(names) {
      for (const name of names) await rm(join(root, name), { force: true })
    },
  }
}

export function remoteName(destination) {
  const [remote, path, extra] = destination.split(':')
  check(extra === undefined && /^[a-zA-Z0-9][\w-]{0,60}$/.test(remote) && path &&
    path.split('/').every(name => /^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,100}$/.test(name)), 'config')
  return remote
}

function checkRemote(config, destination) {
  const remote = remoteName(destination)

  // Guard against accidentally using rclone's broad default. OAuth grants still
  // need independent review in Google. Never pass tokens through the CLI.
  let active = false
  const options = new Map()
  for (const line of config.split(/\r?\n/)) {
    if (line.trim().startsWith('[')) active = line.trim() === '[' + remote + ']'
    if (!active) continue
    const field = line.match(/^\s*(scope|type)\s*=\s*(.*)$/i)
    if (field) {
      const key = field[1].toLowerCase()
      check(!options.has(key), 'config')
      options.set(key, field[2].trim())
    }
  }
  check(options.get('type') === 'drive' && options.get('scope') === 'drive.file', 'config')
}

async function checkAncestors(directory) {
  for (let path = dirname(directory); path !== '/'; path = dirname(path)) {
    const info = await lstat(path)
    // macOS uses root-owned aliases such as /var and /tmp.
    if (info.isSymbolicLink() && info.uid === 0 && dirname(path) === '/') continue
    const trusted = info.uid === 0 || info.uid === process.getuid()
    const sticky = (info.mode & 0o1000) !== 0
    check(info.isDirectory() && trusted && (sticky || !(info.mode & 0o022)), 'config')
  }
}

function sameNode(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

async function checkConfig(file, destination, previous) {
  try {
    check(isAbsolute(file) && file === resolve(file), 'config')
    const directory = dirname(file)
    const canonical = await realpath(directory)
    await checkAncestors(directory)
    if (canonical !== directory) await checkAncestors(canonical)
    const uid = BigInt(process.getuid())
    const parent = await lstat(directory, { bigint: true })
    check(parent.isDirectory() && parent.uid === uid && (parent.mode & 0o777n) === 0o700n, 'config')
    const path = join(canonical, basename(file))
    if (previous) check(previous.path === path && sameNode(parent, previous.parent), 'config')
    check(sameNode(parent, await lstat(canonical, { bigint: true })), 'config')

    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat({ bigint: true })
      check(info.isFile() && info.uid === uid && (info.mode & 0o777n) === 0o600n &&
        info.nlink === 1n && info.size < 1024n ** 2n, 'config')
      if (!isAbsolute(destination)) checkRemote(await handle.readFile('utf8'), destination)
      const current = await lstat(path, { bigint: true })
      check(sameNode(info, current) && info.ctimeNs === current.ctimeNs, 'config')
    } finally {
      await handle.close()
    }
    const current = await lstat(canonical, { bigint: true })
    check(sameNode(parent, current) && parent.mode === current.mode && current.uid === uid, 'config')
    return { path, parent }
  } catch {
    throw new BackupError('config')
  }
}

export async function rcloneVault(root, { rcloneConfig, destination, stateDir, bandwidthKiB, timeoutSeconds }, execute = run) {
  const config = await checkConfig(rcloneConfig, destination)
  // rclone can replace its config during token refresh. Recheck the current file
  // before each command while requiring the original private directory.
  async function launch(args, options) {
    await checkConfig(rcloneConfig, destination, config)
    return execute('rclone', args, options)
  }
  const files = join(stateDir, 'lock', 'transfer-list')
  const env = { HOME: process.env.HOME, PATH: process.env.PATH, GOMAXPROCS: '1' }
  const connection = ['--config', config.path, '--ask-password=false', '--quiet', '--drive-skip-shortcuts']
  const flags = [
    ...connection, '--drive-use-trash', '--drive-stop-on-upload-limit', '--drive-stop-on-download-limit',
    '--bwlimit', bandwidthKiB + 'k',
    '--buffer-size', '1M', '--transfers', '1', '--checkers', '1', '--multi-thread-streams', '0',
    '--tpslimit', '2', '--tpslimit-burst', '2', '--contimeout', '10s', '--timeout', '1m',
    '--retries', '3', '--low-level-retries', '3', '--retries-sleep', '3s',
  ]
  const invoke = async (...args) => {
    try {
      const { stdout } = await launch([...args, ...flags], {
        env,
        timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', encoding: 'buffer', maxBuffer: partSize + overhead,
      })
      return stdout
    } catch (error) {
      if (error instanceof BackupError) throw error
      throw new BackupError(error.killed ? 'timeout' : 'transfer')
    }
  }
  async function selected(names, ...args) {
    check(names.length > 0 && names.every(name =>
      idPattern.test(name.split('.')[0]) && /^[^.]+\.(?:index|\d{6})$/.test(name)))
    await writeFile(files, names.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
    try {
      await invoke(...args, '--files-from-raw', files, '--max-depth', '1')
    } finally {
      await rm(files, { force: true })
    }
  }

  return {
    capacity: () => isAbsolute(destination) ? filesystemCapacity(root) : capacity('drive', async () => {
      const { stdout } = await launch([
        'about', root, '--json', ...connection, '--retries', '1', '--low-level-retries', '1',
      ], { env, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192 })
      return JSON.parse(stdout)
    }),
    async list() {
      const data = await invoke('lsjson', root, '--files-only', '--no-modtime', '--no-mimetype', '--max-depth', '1')
      const entries = new Map()
      for (const { Name, Size } of JSON.parse(data)) {
        check(entries.size < 32000, 'capacity')
        check(!entries.has(Name) && Number.isSafeInteger(Size) && Size >= 0)
        entries.set(Name, Size)
      }
      return entries
    },
    get: name => invoke('cat', root + '/' + name, '--count', String(partSize + overhead + 1)),
    async put(stage, names) {
      await selected(names, 'copy', stage, root, '--immutable', '--checksum')
      await selected(names, 'check', stage, root, '--one-way')
    },
    fetch: (stage, names, size) => selected(names, 'copy', root, stage, '--immutable', '--max-transfer', (size + 1) + 'B'),
    remove: names => selected(names, 'delete', root, '--max-delete', String(names.length)),
  }
}
