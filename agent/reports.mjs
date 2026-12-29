import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { access, constants, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

const queueLimit = 512;
const eventLifetime = 7 * 86400000;

export function apiOrigin(endpoint, localHttp) {
  let url;
  try { url = new URL(endpoint); } catch {}
  if (!url || url.origin !== endpoint || (url.protocol !== 'https:' &&
      !(localHttp === true && url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new Error('Use an HTTPS origin without a path or trailing slash. Local HTTP needs --local-http and 127.0.0.1.', { cause: 'settings' });
  }
  return url.origin;
}

export async function privatePath(path, directory = false) {
  const stat = await lstat(path);
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error('Check ownership and permissions. Use 0700 for state directories, 0600 for private files and no symlinks.', { cause: 'settings' });
  }
}

export async function storeJson(path, value) {
  const pending = path + '.' + randomUUID() + '.tmp';
  await writeFile(pending, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
  await rename(pending, path);
}

export function fingerprint(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function configPath(path) {
  return typeof path === 'string' && isAbsolute(path) && normalize(path) === path &&
    !path.endsWith('/') && !/[\x00-\x1f\x7f]/.test(path) && /^[a-zA-Z0-9_-]+\.json$/.test(basename(path));
}

export async function checkDestination(config) {
  const dir = dirname(config);
  const parent = dirname(dir);
  const info = await lstat(parent);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o022) {
    throw new Error('Use a trusted parent directory you own without group or public write access.', { cause: 'settings' });
  }
  await access(parent, constants.W_OK | constants.X_OK);
  try {
    await lstat(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw Object.assign(new Error('Choose a new private directory.', { cause: 'settings' }), { code: 'EEXIST' });
}

export async function initialize(config, endpoint, localHttp) {
  apiOrigin(endpoint, localHttp);
  await checkDestination(config);
  const dir = dirname(config);
  // mkdir remains exclusive even if a concurrent preparation passed the checks.
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, '.gitignore'), '*\n', { mode: 0o600, flag: 'wx' });
  await storeJson(config, { endpoint, heartbeatSeconds: 300, diskPath: '/', checks: [] });
  return newIdentity(dir, endpoint, localHttp);
}

export async function newIdentity(dir, endpoint, localHttp) {
  const token = randomBytes(32).toString('base64url');
  await storeJson(join(dir, '.identity.json'), { endpoint: apiOrigin(endpoint, localHttp), localHttp, token });
  return fingerprint(token);
}

export async function readIdentity(dir, config) {
  const path = join(dir, '.identity.json');
  await privatePath(path);
  const identity = JSON.parse(await readFile(path, 'utf8'));
  if (apiOrigin(identity.endpoint, identity.localHttp) !== config.endpoint ||
      typeof identity.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(identity.token)) {
    throw new Error('The configured endpoint does not match the enrolled identity, or the credential is invalid.', { cause: 'settings' });
  }
  return identity;
}

const temporary = { status: 'unavailable' };

export function claimEnrollment(identity) {
  return sendReport(identity, '/api/v1/enrollments/claim', {}, 'paired');
}

// The same UUID is used for every delivery attempt, including after a lost response.
export function post(identity, event) {
  return sendReport(identity, '/api/v1/events', event, 'accepted');
}

async function sendReport(identity, path, event, responseKey) {
  const endpoint = apiOrigin(identity.endpoint, identity.localHttp);
  const send = endpoint.startsWith('https:') ? https : http;
  let body = Buffer.from(JSON.stringify(event));
  if (body.length > 8192 && event.type === 'heartbeat') {
    // Prefer existing checks and Docker data over the optional network inventory.
    const compact = { ...event };
    if (compact.network) {
      compact.network = null;
      body = Buffer.from(JSON.stringify(compact));
    }
    if (body.length > 8192 && compact.docker?.status === 'ok') {
      compact.docker = { status: 'error' };
      body = Buffer.from(JSON.stringify(compact));
    }
  }
  if (body.length > 8192) return { status: 'rejected' };
  return new Promise(resolve => {
    const req = send(endpoint + path, {
      method: 'POST', agent: false, rejectUnauthorized: true,
      signal: AbortSignal.timeout(8000),
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        Authorization: 'Bearer ' + identity.token,
      },
    }, res => {
      res.once('error', () => resolve(temporary));
      if (res.statusCode !== 200) {
        res.destroy();
        const seconds = Number(res.headers['retry-after']);
        if (res.statusCode === 429) return resolve({
          status: 'rate-limited', after: Number.isInteger(seconds) ? Math.min(3600, Math.max(1, seconds)) : 60,
        });
        if ([400, 409, 413, 415, 422].includes(res.statusCode)) return resolve({ status: 'rejected' });
        if ([401, 403].includes(res.statusCode)) return resolve({ status: 'unauthorized' });
        return resolve(temporary);
      }
      if (!/^application\/json\b/i.test(res.headers['content-type'] || '')) {
        res.destroy();
        return resolve(temporary);
      }
      let reply = '';
      res.setEncoding('utf8');
      res.on('data', text => {
        reply += text;
        if (reply.length > 2048) { res.destroy(); resolve(temporary); }
      });
      res.once('end', () => {
        try {
          if (JSON.parse(reply)?.[responseKey] === true) return resolve({ status: 'accepted' });
        } catch {}
        resolve(temporary);
      });
    });
    req.once('error', () => resolve(temporary));
    req.end(body);
  });
}

async function outbox(dir) {
  const path = join(dir, 'outbox');
  await mkdir(path, { recursive: true, mode: 0o700 });
  await privatePath(path, true);
  return path;
}

export async function enqueue(dir, event) {
  const path = await outbox(dir);
  if ((await readdir(path)).length >= queueLimit) {
    throw new Error('The event queue is full. Review rejected records and run flush.', { cause: 'settings' });
  }
  await storeJson(join(path, event.at + '-' + event.id + '.json'), { event, attempts: 0, next: 0 });
}

export async function flush(dir, identity, now = Date.now()) {
  const path = await outbox(dir);
  const files = (await readdir(path)).filter(name => /^\d+-[0-9a-f-]{36}\.json$/.test(name)).sort();
  let pending = files.length;
  let status = 'accepted';
  // FIFO plus a small per-pass quota avoids replay storms after an outage.
  for (const name of files.slice(0, 3)) {
    const file = join(path, name);
    try {
      await privatePath(file);
      const { event, attempts, next } = JSON.parse(await readFile(file, 'utf8'));
      if (next > now) return { pending, status: 'backoff' };
      const reply = now - event.at > eventLifetime ? { status: 'expired' } : await post(identity, event);
      if (reply.status === 'accepted') {
        await unlink(file);
        pending--;
      } else if (['rejected', 'expired'].includes(reply.status)) {
        // Preserve undeliverable evidence for local review without blocking newer events.
        await rename(file, file + '.failed');
        pending--;
        status = reply.status;
      } else {
        const delay = Math.max(reply.after ?? 0, Math.min(3600, 30 * 2 ** Math.min(attempts, 7)));
        await storeJson(file, { event, attempts: attempts + 1, next: now + (delay + randomInt(0, 15)) * 1000 });
        return { pending, status: reply.status };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // Another CLI invocation may have just delivered this record.
      pending--;
    }
  }
  return { pending, status };
}
