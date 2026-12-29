// Local only. No request can leave Miniflare via this provider.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const random = () => randomBytes(32).toString('base64url');
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');

export function fakeGoogle(origin = 'https://instance.test') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture' };
  const profile = { sub: '1000001', email: 'operator@example.test', email_verified: true, hd: 'example.test' };
  const bindings = {
    AUTH_ORIGIN: origin, AUTHORIZED_EMAILS: profile.email,
    BETTER_AUTH_SECRET: random(), GOOGLE_CLIENT_ID: random(), GOOGLE_CLIENT_SECRET: random(),
  };
  const codes = new Map();
  const callback = origin + '/api/auth/callback/google';

  function callbackURL(authorizationURL) {
    const url = new URL(authorizationURL);
    const params = url.searchParams;
    if (url.origin !== 'https://accounts.google.com' ||
        params.get('redirect_uri') !== callback ||
        params.get('code_challenge_method') !== 'S256' ||
        params.get('client_id') !== bindings.GOOGLE_CLIENT_ID ||
        !params.get('state')) throw new Error('Unexpected OAuth request');
    const code = random();
    if (codes.size >= 64) codes.delete(codes.keys().next().value);
    codes.set(code, params.get('code_challenge'));
    return callback + '?' + new URLSearchParams({ code, state: params.get('state') });
  }

  async function outboundService(request) {
    if (request.url === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({ keys: [jwk] });
    }
    if (request.url !== 'https://oauth2.googleapis.com/token') return new Response(null, { status: 403 });
    const form = new URLSearchParams(await request.text());
    const challenge = codes.get(form.get('code'));
    codes.delete(form.get('code'));
    if (!challenge || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== challenge ||
        form.get('client_id') !== bindings.GOOGLE_CLIENT_ID ||
        form.get('client_secret') !== bindings.GOOGLE_CLIENT_SECRET ||
        form.get('redirect_uri') !== callback) return Response.json({ error: 'invalid_grant' }, { status: 400 });

    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'https://accounts.google.com', aud: bindings.GOOGLE_CLIENT_ID,
      exp: now + 600, iat: now, ...profile };
    const message = encode({ alg: jwk.alg, kid: jwk.kid }) + '.' + encode(claims);
    const signature = sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url');
    return Response.json({ token_type: 'Bearer', expires_in: 600,
      access_token: random(), id_token: message + '.' + signature });
  }

  return { bindings, profile, callbackURL, outboundService };
}

export async function localSession(mf, provider, ip = '192.0.2.1') {
  const origin = provider.bindings.AUTH_ORIGIN;
  const response = await mf.dispatchFetch(origin + '/api/auth/sign-in/social', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: '{}',
  });
  if (!response.ok) throw new Error('Could not initiate local Google sign-in');
  const { url } = await response.json();
  const cookie = response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
  const result = await mf.dispatchFetch(provider.callbackURL(url), { headers: { cookie, 'cf-connecting-ip': ip }, redirect: 'manual' });
  const session = result.headers.getSetCookie().find(line => line.startsWith('__Secure-aligator.session_token='));
  return { url, result, session, cookie: session?.split(';')[0] };
}
