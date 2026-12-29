// Exercise the exported page and its real sign-in POST against a disposable loopback receiver.
import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { launchBrowser } from './browser.mjs';

const types = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.woff2':'font/woff2' };
const writes = new Map([
  ['POST', '/api/auth/sign-in/social'],
  ['PUT', '/api/v1/settings'],
  ['DELETE', '/api/v1/projects/header-check'],
]);

// Only the Pages wildcard and exact static paths used by this export are relevant here.
function staticHeaders(source, path) {
  const headers = {};
  let matches = false;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('/')) {
      matches = line === '/*' || line === path;
    } else if (matches) {
      const colon = line.indexOf(':');
      if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
    }
  }
  return headers;
}

let stage = 'public/_headers and out/index.html';
async function main() {
  const root = await realpath('out');
  const source = await readFile('out/_headers', 'utf8');
  if (source !== await readFile('public/_headers', 'utf8')) throw new Error();
  const routes = JSON.parse(await readFile('out/_routes.json', 'utf8'));
  if (routes.version !== 1 || routes.include.join() !== '/api/*' || routes.exclude.length) throw new Error();
  if (staticHeaders(source, '/')['referrer-policy'] !== 'no-referrer') throw new Error();
  const captures = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host) return res.writeHead(403).end();
      const path = new URL(req.url, origin).pathname;
      if (path.startsWith('/api/')) {
        req.resume();
        const json = { 'content-type':'application/json', 'cache-control':'no-store' };
        if (req.method === 'GET' && ['/api/local/bootstrap', '/api/v1/dashboard'].includes(path)) {
          return res.writeHead(401, json).end('{}');
        }
        if (writes.get(req.method) !== path) return res.writeHead(404).end();
        captures.push({
          method: req.method,
          sameOrigin: req.headers.origin === origin,
          noReferrer: !('referer' in req.headers),
          anonymous: !('cookie' in req.headers || 'authorization' in req.headers),
        });
        // Exercise the sign-in error path. No account, session, redirects or provider calls.
        if (req.method === 'POST') return res.writeHead(503, json).end('{"error":"Local sign-in check"}');
        return res.writeHead(200, json).end('{}');
      }
      const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
      const type = types[extname(file)];
      if (req.method !== 'GET' || !type || !file.startsWith(root + sep) ||
          !(await realpath(file)).startsWith(root + sep)) return res.writeHead(404).end();
      const contents = await readFile(file);
      res.writeHead(200, { ...staticHeaders(source, path), 'content-type': type }).end(contents);
    } catch {
      res.writeHead(404).end();
    }
  });
  stage = 'loopback receiver';
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const origin = 'http://127.0.0.1:' + port;
  let browser;
  try {
    stage = 'Chrome startup';
    browser = await launchBrowser({ port });
    stage = 'exported sign-in page';
    await browser.goto('/');
    await browser.waitFor('document.querySelector(".access button")');
    if (process.argv.includes('--system-fonts')) {
      stage = 'system font fallback';
      const fallback = await browser.evaluate(`(async () => {
        await document.fonts.ready;
        return document.documentElement.dataset.fonts === 'system' &&
          [document.body,document.querySelector('h1')].every(el=>getComputedStyle(el).fontFamily.startsWith('system-ui')) &&
          !document.querySelector('link[as=font]') &&
          !performance.getEntriesByType('resource').some(r=>r.name.includes('/fonts/'));
      })()`);
      if (!fallback) throw new Error();
    }
    stage = 'login action';
    await browser.click('Sign in with Google');
    stage = 'sign-in POST response';
    await browser.waitFor('document.querySelector(".access p")?.innerText === "Local sign-in check"');
    for (const method of ['PUT', 'DELETE']) {
      stage = method + ' browser request';
      const body = method === 'PUT' ? { headers: { 'content-type':'application/json' }, body:'{}' } : {};
      const options = { method, credentials:'same-origin', cache:'no-store', ...body };
      if (!await browser.evaluate(`fetch(${JSON.stringify(writes.get(method))},${JSON.stringify(options)}).then(r=>r.ok)`)) {
        throw new Error();
      }
    }
    for (const method of writes.keys()) {
      stage = method + ' capture';
      const requests = captures.filter(row => row.method === method);
      if (requests.length !== 1) throw new Error();
      for (const check of ['sameOrigin', 'noReferrer', 'anonymous']) {
        stage = method + ' ' + check;
        if (!requests[0][check]) throw new Error();
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await browser?.close();
  }
}

try {
  await main();
  console.log('Page headers passed anonymous Chrome POST, PUT and DELETE checks.');
} catch {
  // Neither browser diagnostics nor request/response values belong in release logs.
  console.error('tests/headers-browser.mjs failed during ' + stage + '.');
  process.exitCode = 1;
}
