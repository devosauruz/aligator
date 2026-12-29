import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { mkdir, open, opendir, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const partSize = 8 * 1024 ** 2
export const overhead = 12 + 16
export const idPattern = /^\d{8}T\d{6}Z-[0-9a-f]{12}$/
export const partName = (id, i) => id + '.' + String(i).padStart(6, '0')
export const sha256 = data => createHash('sha256').update(data).digest('hex')

export class BackupError extends Error {
  constructor(code) {
    super('Backup operation failed (' + code + ')')
    this.code = code
  }
}

export function check(ok, code = 'integrity') {
  if (!ok) throw new BackupError(code)
}

export async function space(path, bytes, reserve) {
  const { bavail, bsize } = await statfs(path)
  check(bavail * bsize >= bytes + reserve, 'capacity')
}

// Allow a short burst without building up credit during network or disk stalls.
export function pace(unitsPerSecond) {
  let deadline = performance.now()
  return async units => {
    const now = performance.now()
    deadline = Math.max(deadline, now - 50) + units * 1000 / unitsPerSecond
    if (deadline - now > 20) await delay(deadline - now)
  }
}

// Every record has its own IV and is bound to its role, position and snapshot.
function seal(key, name, data) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('aligator/v1/' + name))
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()])
}

function unseal(key, name, data) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
    decipher.setAAD(Buffer.from('aligator/v1/' + name))
    decipher.setAuthTag(data.subarray(-16))
    return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()])
  } catch {
    throw new BackupError('integrity')
  }
}

function safeName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' &&
    !/[\/\\\u0000-\u001f\u007f\ufffd]/u.test(name)
}

export function readIndex(key, id, data) {
  let doc
  try {
    doc = JSON.parse(unseal(key, id + '.index', data))
  } catch {
    throw new BackupError('integrity')
  }
  check(doc?.version === 1 && doc.snapshotId === id && idPattern.test(id))
  check(Array.isArray(doc.entries) && doc.entries.length <= 25000 && Array.isArray(doc.hashes))
  let bytes = 0
  let files = 0
  const paths = new Set()
  for (const item of doc.entries) {
    check(typeof item?.path === 'string' && item.path.split('/').every(safeName) && !paths.has(item.path))
    paths.add(item.path)
    if (item.directory === true) continue
    check(Number.isSafeInteger(item.bytes) && item.bytes >= 0 && /^[a-f0-9]{64}$/.test(item.hash))
    bytes += item.bytes
    files++
  }
  check(files > 0 && bytes > 0 && bytes <= 64 * 1024 ** 3 && bytes === doc.bytes && files === doc.files)
  check(doc.hashes.length === Math.ceil(bytes / partSize) && doc.hashes.every(h => /^[a-f0-9]{64}$/.test(h)))
  return doc
}

export async function readRecord(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    check(info.isFile() && info.size <= partSize + overhead)
    const bytes = Buffer.alloc(info.size)
    for (let offset = 0; offset < bytes.length;) {
      const result = await file.read(bytes, offset, bytes.length - offset)
      check(result.bytesRead > 0)
      offset += result.bytesRead
    }
    return bytes
  } finally {
    await file.close()
  }
}

// Pin parent directories on Linux. Never follow links or read from special files.
async function walk(path, relative, device, visit, depth = 0) {
  check(depth <= 48, 'source')
  const directory = !relative || relative.endsWith('/')
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const handle = await open(path, directory ? flags | constants.O_DIRECTORY : flags)
  try {
    const before = await handle.stat({ bigint: true })
    check(device === undefined || before.dev === device, 'source')
    if (directory) {
      check(before.isDirectory(), 'source')
      if (relative) await visit(relative.slice(0, -1), null)
      const parent = process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : path
      for await (const entry of await opendir(parent)) {
        check(safeName(entry.name) && (entry.isDirectory() || entry.isFile()), 'source')
        const next = relative + entry.name + (entry.isDirectory() ? '/' : '')
        await walk(join(parent, entry.name), next, before.dev, visit, depth + 1)
      }
    } else {
      check(before.isFile() && before.nlink === 1n, 'source')
      await visit(relative, handle, Number(before.size))
    }
    const after = await handle.stat({ bigint: true })
    check(before.ctimeNs === after.ctimeNs && before.mtimeNs === after.mtimeNs, 'source')
  } finally {
    await handle.close()
  }
}

export async function pack({ source, key, minBytes, maxBytes, reserve, readKiB, entriesPerSecond }, stage, id) {
  const doc = { version: 1, snapshotId: id, created: Date.now(), entries: [], files: 0, bytes: 0, hashes: [] }
  const buffer = Buffer.alloc(partSize)
  let offset = 0
  let nameBytes = 0
  const throttle = pace(readKiB * 1024)
  const throttleEntries = pace(entriesPerSecond)

  async function flush() {
    const name = partName(id, doc.hashes.length)
    const record = seal(key, name, buffer.subarray(0, offset))
    await space(stage, record.length, reserve)
    await writeFile(join(stage, name), record, { flag: 'wx', mode: 0o600, flush: true })
    doc.hashes.push(sha256(record))
    offset = 0
  }

  await walk(source, '', undefined, async (path, file, bytes) => {
    await throttleEntries(1)
    nameBytes += Buffer.byteLength(path)
    check(doc.entries.length < 25000 && nameBytes <= 3 * 1024 ** 2, 'capacity')
    if (!file) {
      doc.entries.push({ path, directory: true })
      return
    }
    check(bytes <= maxBytes - doc.bytes, 'capacity')
    const hash = createHash('sha256')
    for (let left = bytes; left > 0;) {
      const { bytesRead } = await file.read(buffer, offset, Math.min(left, partSize - offset, 256 * 1024))
      check(bytesRead > 0, 'source')
      hash.update(buffer.subarray(offset, offset + bytesRead))
      offset += bytesRead
      left -= bytesRead
      if (offset === partSize) await flush()
      await throttle(bytesRead)
    }
    doc.entries.push({ path, bytes, hash: hash.digest('hex') })
    doc.files++
    doc.bytes += bytes
  })
  // A missing mount can present as an empty directory. Never rotate good copies away for it.
  check(doc.bytes >= minBytes, 'source')
  if (offset > 0) await flush()
  const index = Buffer.from(JSON.stringify(doc))
  check(index.length <= partSize, 'capacity')
  await space(stage, index.length + overhead, reserve)
  const name = id + '.index'
  await writeFile(join(stage, name), seal(key, name, index), { flag: 'wx', mode: 0o600, flush: true })
  return doc
}

export async function unpack({ key, reserve, readKiB, entriesPerSecond }, doc, stage, dest) {
  const throttle = pace(readKiB * 1024)
  const throttleEntries = pace(entriesPerSecond)
  let chunk = Buffer.alloc(0)
  let offset = 0
  let position = 0
  for (const entry of doc.entries) {
    await throttleEntries(1)
    const path = join(dest, entry.path)
    if (entry.directory) {
      await mkdir(path, { mode: 0o700 })
      continue
    }
    const file = await open(path, 'wx', 0o600)
    try {
      for (let left = entry.bytes; left > 0;) {
        if (offset === chunk.length) {
          const name = partName(doc.snapshotId, position)
          const data = await readRecord(join(stage, name))
          check(sha256(data) === doc.hashes[position++])
          chunk = unseal(key, name, data)
          check(chunk.length > 0)
          await space(dest, chunk.length, reserve)
          offset = 0
        }
        const length = Math.min(left, chunk.length - offset, 256 * 1024)
        await file.writeFile(chunk.subarray(offset, offset + length))
        await throttle(length)
        left -= length
        offset += length
      }
      await file.sync()
    } finally {
      await file.close()
    }
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path)) {
      hash.update(bytes)
      await throttle(bytes.length)
    }
    check(hash.digest('hex') === entry.hash)
  }
  check(offset === chunk.length && position === doc.hashes.length)
}
