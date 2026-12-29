// Loopback development gateway. Neither this entry point nor the fixture
// provider is imported by the Pages build or production API.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { runtime } from '../tests/runtime.mjs';
import { fakeGoogle } from '../tests/auth-fixture.mjs';

const port = Number(process.env.PORT ?? 3100);
const hostname = '127.0.0.1';
const origin = 'http://' + hostname + ':' + port;
const disposable = process.env.ALIGATOR_TEST_MODE === "1";
if (disposable && port === 3100) throw Error("Use a separate port for disposable UI tests.");
const fixture = fakeGoogle();
const internal = fixture.bindings.AUTH_ORIGIN;
const mf = await runtime({
  bindings: fixture.bindings, outboundService:fixture.outboundService,
  d1Persist:disposable ? undefined : resolve('.local/db')
});
const api = await mf.getWorker('api');
const tick = () => api.scheduled({scheduledTime:Date.now(),cron:'*/5 * * * *'}).catch(() => console.error('Local sweep failed.'));
const timer = setInterval(tick, 300000);
const dev = process.argv.includes('--dev');
let frontend;
if (dev) {
  const next = (await import('next')).default;
  const app = next({dev,hostname,port});
  await app.prepare();
  frontend = app.getRequestHandler();
} else {
  const root = resolve('out');
  const types = {'.woff2':'font/woff2','.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.txt':'text/plain'};
  frontend = async (req,res) => {
    const path = new URL(req.url,origin).pathname;
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(root+'/') || !types[extname(file)]) return res.writeHead(404).end();
    const contents = await readFile(file).catch(() => null);
    if (!contents) return res.writeHead(404).end();
    res.writeHead(200, {'content-type': types[extname(file)]}).end(contents);
  };
}

function showDemo(res) {
  res.writeHead(200, {
    'cache-control':'private, no-store', 'content-type':'application/json', 'x-aligator-local':'1',
  }).end(JSON.stringify({ demo:true }));
}

async function gateway(req,res) {
  if (req.headers.host !== hostname+':'+port || !/^\/(?![\/\\])/.test(req.url) ||
      (req.headers.origin && req.headers.origin !== origin)) return res.writeHead(403).end();
  if (!req.url.startsWith('/api/')) return frontend(req,res);
  // Only the loopback UI can request Demo. Cookie presence never grants access.
  const bootstrap = req.method === 'GET' && req.url === '/api/local/bootstrap';
  if (bootstrap && !req.headers.cookie?.split(';').some(c => c.trimStart().startsWith('__Secure-aligator.session_token='))) {
    return showDemo(res);
  }
  const headers = new Headers();
  for (const h of ['authorization','content-type','cookie','user-agent','sec-fetch-site']) {
    if (req.headers[h]) headers.set(h,req.headers[h]);
  }
  if (req.headers.origin) headers.set('origin', internal);
  headers.set('cf-connecting-ip',hostname);
  let body;
  if (!['GET','HEAD'].includes(req.method)) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > 8192) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  }
  const path = bootstrap ? '/api/v1/dashboard' : req.url;
  const result = await mf.dispatchFetch(internal + path, {method:req.method,headers,body,redirect:'manual'});
  if (bootstrap && result.status === 401) {
    // A local restart, revocation or expiry can invalidate a remaining cookie.
    await result.body?.cancel();
    return showDemo(res);
  }
  const responseHeaders = { 'cache-control':'no-store', 'x-aligator-local':'1',
    'set-cookie':result.headers.getSetCookie() };
  if (disposable) responseHeaders['x-aligator-disposable'] = '1';
  for (const h of ['content-type','retry-after','referrer-policy']) {
    if (result.headers.has(h)) responseHeaders[h] = result.headers.get(h);
  }
  const location = result.headers.get('location');
  if (location) {
    if (!location.startsWith(internal+'/')) throw Error();
    responseHeaders.location = origin + location.substring(internal.length);
  }
  let data;
  if (req.url === '/api/auth/sign-in/social' && result.ok) {
    const url = fixture.callbackURL((await result.json()).url);
    data = JSON.stringify({ url: origin + url.substring(internal.length) });
  } else data = Buffer.from(await result.arrayBuffer());
  res.writeHead(result.status,responseHeaders).end(data);
}
const server = createServer((req,res) => gateway(req,res).catch(() => res.writeHead(500).end()));
server.listen(port,hostname,() => console.log('Aligator • local identity simulator • '+origin));
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async () => {
  clearInterval(timer);
  server.close();
  await mf.dispose();
  process.exit(0);
});
