import { randomBytes } from 'node:crypto'
import {
  lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  BackupError, check, idPattern, overhead, pace, pack, partName, partSize, readIndex, readRecord, sha256, space, unpack,
} from './archive.mjs'
import { privatePath, storeJson } from './reports.mjs'
import { localVault, rcloneVault, remoteName } from './vault.mjs'

const defaults = {
  minBytes: 1,
  maxBytes: 1024 ** 3,
  reserveMiB: 256,
  bandwidthKiB: 1024,
  readKiB: 8192,
  entriesPerSecond: 256,
  timeoutSeconds: 3600,
  keep: 7,
}
const fields = new Set(['source', 'destination', 'stateDir', 'rcloneConfig', 'reportCapacity', ...Object.keys(defaults)])

function checkConfig(config) {
  check(config && Object.keys(config).every(key => fields.has(key)), 'config')
  check(config.reportCapacity === undefined || typeof config.reportCapacity === 'boolean', 'config')
}

function pathOption(path) {
  check(typeof path === 'string' && isAbsolute(path) && !path.includes('\0') && resolve(path) !== '/', 'config')
  return resolve(path)
}

function separate(a, b) {
  check(a !== b && !a.startsWith(b + '/') && !b.startsWith(a + '/'), 'config')
}

// Resolve existing ancestors even for a new state directory or a lost source.
async function planned(path) {
  try {
    return await realpath(path)
  } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error
    return join(await planned(dirname(path)), basename(path))
  }
}

function limit(value, min, max) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, 'config')
  return value
}

async function optional(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw new BackupError('config')
  }
}

async function statePath(config, create = false) {
  checkConfig(config)
  const directory = pathOption(config?.stateDir)
  if (create) {
    const root = await planned(directory)
    if (config.source !== undefined) separate(root, await planned(pathOption(config.source)))
    if (config.destination && isAbsolute(config.destination)) separate(root, await planned(pathOption(config.destination)))
    await mkdir(directory, { mode: 0o700, recursive: true })
  }
  await privatePath(directory, true)
  return realpath(directory)
}

export async function initBackupKey(config) {
  try {
    const root = await statePath(config, true)
    const create = { flag: 'wx', mode: 0o600, flush: true }
    try {
      await writeFile(join(root, '.gitignore'), '*\n', create)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    await writeFile(join(root, 'key'), randomBytes(32), create)
  } catch {
    throw new BackupError('config')
  }
}

function limits(config) {
  const { minBytes, maxBytes, reserveMiB, bandwidthKiB, readKiB, entriesPerSecond, timeoutSeconds, keep } =
    { ...defaults, ...config }
  return {
    maxBytes: limit(maxBytes, 1, 64 * 1024 ** 3),
    minBytes: limit(minBytes, 1, maxBytes),
    reserve: limit(reserveMiB, 16, 1024 ** 2) * 1024 ** 2,
    bandwidthKiB: limit(bandwidthKiB, 64, 1024 ** 2),
    readKiB: limit(readKiB, 64, 1024 ** 2),
    entriesPerSecond: limit(entriesPerSecond, 10, 4096),
    timeoutSeconds: limit(timeoutSeconds, 30, 86400),
    keep: limit(keep, 2, 90),
  }
}

// Policy reporting and review must not open the key, source, vault or rclone config.
export function configuredKeep(config) {
  checkConfig(config)
  const source = pathOption(config.source)
  const state = pathOption(config.stateDir)
  separate(source, state)
  if (config.rcloneConfig !== undefined) separate(source, pathOption(config.rcloneConfig))
  const { destination } = config
  check(typeof destination === 'string', 'config')
  if (isAbsolute(destination)) {
    separate(source, pathOption(destination))
    separate(state, pathOption(destination))
  } else {
    check(config.rcloneConfig !== undefined, 'config')
    remoteName(destination)
  }
  return limits(config).keep
}

async function settings(config) {
  const stateDir = await statePath(config)
  const keyPath = join(stateDir, 'key')
  await privatePath(keyPath)
  const key = await readFile(keyPath)
  check(key.length === 32, 'config')
  const { destination, rcloneConfig } = config
  check(typeof destination === 'string', 'config')
  const options = { stateDir, key, destination, rcloneConfig, ...limits(config) }
  const namespace = 'aligator-' + sha256(key).slice(0, 24)
  let root
  if (isAbsolute(destination)) {
    const path = pathOption(destination)
    // The parent must already exist and be trusted by the operator.
    options.local = join(await realpath(dirname(path)), basename(path))
    separate(stateDir, options.local)
    for (const candidate of [options.local, join(options.local, namespace)]) {
      try {
        check((await lstat(candidate)).isDirectory(), 'config')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    root = join(options.local, namespace)
  } else {
    check(rcloneConfig !== undefined, 'config')
    root = destination + '/' + namespace
  }
  if (rcloneConfig !== undefined) {
    pathOption(rcloneConfig)
    options.vault = await rcloneVault(root, options)
  } else {
    options.vault = localVault(root, options)
  }
  return options
}

async function exclusive(config, action) {
  let phase = 'config'
  let snapshotId
  try {
    const options = await settings(config)
    const lock = join(options.stateDir, 'lock')
    try {
      await mkdir(lock, { mode: 0o700 })
    } catch (error) {
      if (error.code === 'EEXIST') throw new BackupError('busy')
      throw error
    }
    try {
      await writeFile(join(lock, 'pid'), String(process.pid), { mode: 0o600 })
      return await action(options, (name, id) => {
        phase = name
        if (id) snapshotId = id
      })
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
  } catch (cause) {
    const code = ['ENOSPC', 'EDQUOT'].includes(cause.code) ? 'capacity' : phase
    const error = cause instanceof BackupError ? cause : new BackupError(code)
    if (snapshotId) error.snapshotId = snapshotId
    throw error
  }
}

function indexes(entries) {
  return [...entries.keys()].filter(name => name.endsWith('.index'))
    .map(name => name.slice(0, -6)).filter(id => idPattern.test(id)).sort().reverse()
}

export function listSnapshots(config) {
  return exclusive(config, async ({ vault, local }, phase) => {
    phase('transfer')
    try {
      return indexes(await vault.list())
    } catch (error) {
      if (local && error.code === 'ENOENT') return []
      throw error
    }
  })
}

function summary({ snapshotId, bytes, files }) {
  return { snapshotId, bytes, files }
}

function parts(doc) {
  return doc.hashes.map((_, i) => partName(doc.snapshotId, i))
}

async function writer(options, source) {
  const path = join(options.stateDir, 'history.json')
  const binding = sha256(JSON.stringify([source, options.destination, sha256(options.key)]))
  const history = await optional(path)
  if (!history) return { path, binding, records: [] }
  check(history.binding === binding, 'config')
  check(Array.isArray(history.records) && history.records.length <= 91)
  const seen = new Set()
  for (const { id, bytes, indexBytes, hash } of history.records) {
    check(idPattern.test(id) && !seen.has(id) && /^[0-9a-f]{64}$/.test(hash))
    limit(bytes, 1, 64 * 1024 ** 3)
    limit(indexBytes, overhead + 1, partSize + overhead)
    seen.add(id)
  }
  return { path, binding, records: history.records }
}

function checkInventory(entries, { id, bytes, indexBytes }) {
  check(entries.get(id + '.index') === indexBytes)
  for (let i = 0; i < Math.ceil(bytes / partSize); i++) {
    const expected = Math.min(partSize, bytes - i * partSize) + overhead
    check(entries.get(partName(id, i)) === expected)
  }
}

async function rotate({ vault, key, stateDir, keep }, current, history) {
  const pin = await optional(join(stateDir, 'verified.json'))
  if (pin) check(idPattern.test(pin.id))
  const entries = await vault.list()
  // Only this writer's completed uploads count toward retention. Unknown index
  // names in storage cannot displace older copies or authorize their removal.
  const records = [current, ...history.records]
  const preserve = records.filter((record, i) => i < keep || record.id === pin?.id)
  for (const record of preserve) checkInventory(entries, record)
  const expired = records.slice(keep).filter(record => record.id !== pin?.id).slice(-4)
  for (const { id, hash } of expired) {
    const index = id + '.index'
    if (!entries.has(index)) continue
    const data = await vault.get(index)
    check(sha256(data) === hash)
    const doc = readIndex(key, id, data)
    // Keep the index until the parts have been removed so a failed prune can retry.
    await vault.remove(parts(doc))
    await vault.remove([index])
    for (const name of [...parts(doc), index]) entries.delete(name)
  }
  await storeJson(history.path, { binding: history.binding, records: records.filter(r => !expired.includes(r)) })
  let retainedBytes = 0
  for (const [name, size] of entries) {
    if (idPattern.test(name.slice(0, -7)) && /\.[0-9]{6}$/.test(name)) retainedBytes += size
    if (idPattern.test(name.slice(0, -6)) && name.endsWith('.index')) retainedBytes += size
  }
  return { retainedCount: indexes(entries).length, retainedBytes }
}

function newId() {
  const now = new Date()
  const seconds = now.toISOString().slice(0, 19).replace(/[-:]/g, '')
  const ms = now.getUTCMilliseconds().toString(16).padStart(3, '0')
  return seconds + 'Z-' + ms + randomBytes(5).toString('hex').slice(0, 9)
}

async function prepare(options, phase, binding) {
  const { stateDir, key } = options
  const pointer = join(stateDir, 'pending.json')
  const pending = await optional(pointer)
  if (pending) {
    check(idPattern.test(pending.id) && pending.binding === binding, 'config')
    phase('integrity', pending.id)
    const stage = join(stateDir, 'upload-' + pending.id)
    const doc = readIndex(key, pending.id, await readRecord(join(stage, pending.id + '.index')))
    if (Math.abs(Date.now() - doc.created) <= 3600000) {
      check(doc.bytes <= options.maxBytes, 'capacity')
      check(doc.bytes >= options.minBytes, 'source')
      const throttle = pace(options.readKiB * 1024)
      for (const [i, name] of parts(doc).entries()) {
        const data = await readRecord(join(stage, name))
        check(sha256(data) === doc.hashes[i])
        await throttle(data.length)
      }
      return { stage, doc, pointer }
    }
    // An old attempt must not masquerade as a fresh recovery point.
    await rm(pointer)
    await rm(stage, { recursive: true, force: true })
  }
  const id = newId()
  phase('source', id)
  const stage = join(stateDir, 'upload-' + id)
  await mkdir(stage, { mode: 0o700 })
  try {
    const doc = await pack(options, stage, id)
    await storeJson(pointer, { id, binding })
    return { stage, doc, pointer }
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

export function backup(config) {
  return exclusive(config, async (options, phase) => {
    const path = pathOption(config.source)
    phase('source')
    check((await lstat(path)).isDirectory(), 'source')
    const source = await realpath(path)
    separate(source, options.stateDir)
    if (options.local) separate(source, options.local)
    if (options.rcloneConfig) separate(source, await realpath(options.rcloneConfig))
    const history = await writer(options, source)
    const { stage, doc, pointer } = await prepare({ ...options, source }, phase, history.binding)
    phase('transfer', doc.snapshotId)
    const { vault } = options
    const index = doc.snapshotId + '.index'
    await vault.put(stage, parts(doc))
    await vault.put(stage, [index])
    const data = await vault.get(index)
    check(data.equals(await readRecord(join(stage, index))))
    readIndex(options.key, doc.snapshotId, data)
    const record = { id: doc.snapshotId, bytes: doc.bytes, indexBytes: data.length, hash: sha256(data) }
    await rm(pointer)
    await rm(stage, { recursive: true, force: true })
    phase('retention')
    const result = { ...summary(doc), ...await rotate(options, record, history) }
    if (config.reportCapacity === true) result.capacity = await vault.capacity()
    return result
  })
}

function recover(config, id, destination, drill) {
  return exclusive(config, async (options, phase) => {
    check(typeof id === 'string' && idPattern.test(id), 'config')
    phase('transfer', id)
    const { vault, key, stateDir, reserve, local } = options
    const doc = readIndex(key, id, await vault.get(id + '.index'))
    check(doc.bytes <= options.maxBytes, 'capacity')
    const size = doc.bytes + doc.hashes.length * overhead
    await space(stateDir, size + (drill ? doc.bytes : 0), reserve)
    const stage = await mkdtemp(join(stateDir, 'download-'))
    let output
    let complete = false
    try {
      if (drill) {
        output = await mkdtemp(join(stateDir, 'drill-'))
      } else {
        phase('destination')
        const path = pathOption(destination)
        const target = join(await realpath(dirname(path)), basename(path))
        separate(target, stateDir)
        if (local) separate(target, local)
        if (config.source) separate(target, await planned(pathOption(config.source)))
        await mkdir(target, { mode: 0o700 })
        output = target
      }
      phase('transfer')
      await vault.fetch(stage, parts(doc), size)
      await space(output, doc.bytes, reserve)
      phase('integrity')
      await unpack(options, doc, stage, output)
      complete = true
      await storeJson(join(stateDir, 'verified.json'), { id })
      return summary(doc)
    } finally {
      await rm(stage, { recursive: true, force: true })
      if (output && (drill || !complete)) await rm(output, { recursive: true, force: true })
    }
  })
}

export function restore(config, id, destination) {
  return recover(config, id, destination, false)
}

export function verify(config, id) {
  return recover(config, id, undefined, true)
}
