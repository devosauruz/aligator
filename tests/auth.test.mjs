import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runtime } from './runtime.mjs';
import { fakeGoogle, localSession } from './auth-fixture.mjs';

const origin = 'https://instance.test';
const dashboard = origin + '/api/v1/dashboard';
const signIn = origin + '/api/auth/sign-in/social';
const signOut = origin + '/api/auth/sign-out';
const post = (cookie = '', from = origin, body = {}) => ({
  method: 'POST', headers: { cookie, origin: from, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function instance(t, google) {
  const { bindings, outboundService } = google;
  const mf = await runtime({ bindings, outboundService });
  t.after(() => mf.dispose());
  return mf;
}

test('a missing or wildcard allowlist keeps registration closed', async t => {
  for (const allowlist of ['', '*@example.test']) {
    const google = fakeGoogle(origin);
    google.bindings.AUTHORIZED_EMAILS = allowlist;
    const mf = await instance(t, google);
    assert.equal((await mf.dispatchFetch(dashboard)).status, 503);
    assert.equal((await mf.dispatchFetch(signIn, post())).status, 503);
  }
});

test('Google authorization code flow creates a revocable, host-only Better Auth session in D1', async t => {
  const google = fakeGoogle(origin);
  const mf = await instance(t, google);
  const db = await mf.getD1Database('DB', 'api');
  const { cookie, session, result } = await localSession(mf, google);
  assert.equal(result.headers.get('location'), origin + '/');
  assert.ok(cookie);
  assert.ok(session.includes('HttpOnly') && session.includes('Secure') && session.includes('SameSite=Lax'));
  assert.ok(!session.includes('Domain='));
  assert.ok(result.headers.get('cache-control').includes('no-store'));
  const read = cookie => mf.dispatchFetch(dashboard, { headers: { cookie } });
  assert.equal((await read(cookie + 'x')).status, 401);
  const response = await read(cookie);
  assert.equal(response.status, 200);
  const user = await response.json();
  assert.equal(user.email, google.profile.email);
  assert.ok(!('token' in user) && !('session' in user));
  const record = await db.prepare('SELECT accountId, accessToken, refreshToken, idToken FROM account').first();
  assert.equal(record.accountId, google.profile.sub);
  assert.ok(!record.accessToken && !record.refreshToken && !record.idToken);

  assert.equal((await mf.dispatchFetch(signOut, post(cookie, 'https://foreign.test'))).status, 403);
  assert.equal((await read(cookie)).status, 200);
  assert.equal((await mf.dispatchFetch(signOut, post(cookie))).status, 200);
  assert.equal((await read(cookie)).status, 401);
  assert.equal(await db.prepare('SELECT count(*) FROM session').first('count(*)'), 0);

  const second = await localSession(mf, google);
  assert.equal((await read(second.cookie)).status, 200);
  await db.prepare('UPDATE session SET expiresAt = ?').bind(new Date(0).toISOString()).run();
  assert.equal((await read(second.cookie)).status, 401);
});

test('only configured and verified Google identities can provision or return', async t => {
  const google = fakeGoogle(origin);
  const mf = await instance(t, google);
  const db = await mf.getD1Database('DB', 'api');
  const allowed = { ...google.profile };
  let visitor = 1;
  for (const bad of [
    { email: 'other@example.test' }, { email_verified: false }, { hd: undefined },
    { aud: 'wrong-client' }, { exp: 1 }, { iss: 'https://foreign.test' },
  ]) {
    Object.assign(google.profile, allowed, bad);
    const { result, cookie } = await localSession(mf, google, '192.0.2.' + ++visitor);
    assert.equal(result.headers.get('location'), origin + '/?auth=denied');
    assert.ok(!cookie);
    for (const key of Object.keys(bad)) delete google.profile[key];
  }
  assert.equal(await db.prepare('SELECT count(*) AS n FROM user').first('n'), 0);
  Object.assign(google.profile, allowed);
  assert.ok((await localSession(mf, google)).cookie);
  google.profile.email = 'other@example.test';
  assert.ok(!(await localSession(mf, google)).cookie);
  Object.assign(google.profile, allowed, { sub: 'different-subject' });
  assert.ok(!(await localSession(mf, google)).cookie);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM session').first('n'), 1);
});

test('fixed scopes and redirects, origin enforcement, no public registration or token endpoints', async t => {
  const google = fakeGoogle(origin);
  const mf = await instance(t, google);
  const id = crypto.randomUUID();
  for (const [method, path] of [
    ['GET', 'dashboard'], ['GET', 'history'], ['GET', 'projects/' + id + '/samples'],
    ['POST', 'projects'], ['PUT', 'projects/' + id], ['DELETE', 'projects/' + id],
    ['POST', 'alerts/' + id + '/acknowledge'],
  ]) {
    const response = await mf.dispatchFetch(origin + '/api/v1/' + path, { method, headers: { origin } });
    assert.equal(response.status, 401, method + ' ' + path);
  }
  assert.equal((await mf.dispatchFetch('https://other.test/api/v1/dashboard')).status, 403);
  assert.equal((await mf.dispatchFetch(signIn, post('', 'https://foreign.test'))).status, 403);
  assert.equal((await mf.dispatchFetch(signIn, { method: 'POST' })).status, 403);
  for (const path of ['sign-up/email', 'get-access-token', 'link-social', 'get-session']) {
    assert.equal((await mf.dispatchFetch(origin + '/api/auth/' + path, post())).status, 404);
  }
  const start = await mf.dispatchFetch(signIn, post('', origin, {
    scopes: ['https://www.googleapis.com/auth/drive'], callbackURL: 'https://foreign.test',
  }));
  const { url } = await start.json();
  const params = new URL(url).searchParams;
  assert.deepEqual(params.get('scope').split(' ').sort(), ['email', 'openid']);
  assert.ok(!params.has('include_granted_scopes'));
  assert.equal(params.get('redirect_uri'), origin + '/api/auth/callback/google');
  const missingStateCookie = await mf.dispatchFetch(google.callbackURL(url), { redirect: 'manual' });
  assert.equal(missingStateCookie.headers.get('location'), origin + '/?auth=denied');
  for (const status of [200, 200, 429]) {
    assert.equal((await mf.dispatchFetch(signIn, post())).status, status);
  }
});

test('session rejected across instances and after allowlist removal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aligator-auth-'));
  const google = fakeGoogle(origin);
  let session;
  try {
    const first = await runtime({ bindings: google.bindings, outboundService: google.outboundService, d1Persist: dir });
    try {
      session = await localSession(first, google);
      assert.ok(session.cookie);
    } finally {
      await first.dispose();
    }
    const other = fakeGoogle('https://another.test');
    const separate = await instance(t, other);
    const headers = { cookie: session.cookie };
    assert.equal((await separate.dispatchFetch(other.bindings.AUTH_ORIGIN + '/api/v1/dashboard', { headers })).status, 401);

    const bindings = { ...google.bindings, AUTHORIZED_EMAILS: 'replacement@example.test' };
    const reopened = await runtime({ bindings, outboundService: google.outboundService, d1Persist: dir });
    try {
      const db = await reopened.getD1Database('DB', 'api');
      assert.equal(await db.prepare('SELECT count(*) AS n FROM session').first('n'), 1);
      assert.equal((await reopened.dispatchFetch(dashboard, { headers })).status, 401);
    } finally {
      await reopened.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
