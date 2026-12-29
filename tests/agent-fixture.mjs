import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

const execute = promisify(execFile);

export async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), 'aligator-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function loopback(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  return 'http://127.0.0.1:' + port;
}

export function accept(res) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end('{"accepted":true}');
}

export async function cli(config, ...args) {
  return execute(process.execPath, ['agent/cli.mjs', '--config', config, ...args], { timeout: 15000 });
}
