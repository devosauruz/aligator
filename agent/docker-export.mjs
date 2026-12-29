// Run separately from the agent. Only the operator knows if the listing succeeded.
import { randomUUID } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { containers, inventoryDirectory, maxContainers, maxInventoryBytes } from './docker.mjs';

process.umask(0o077);

async function readRows() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxInventoryBytes) throw new Error();
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).trim();
  if (!text) return [];
  const rows = text.split('\n').map(line => {
    const values = JSON.parse(line);
    if (!Array.isArray(values) || values.length !== 3) throw new Error();
    const [name, state, health] = values;
    return health === '' ? { name, state } : { name, state, health };
  });
  // Ask the operator for one extra row to distinguish exactly twelve from a partial list.
  return containers(rows, maxContainers + 1);
}

async function publish(directory, report) {
  const dir = await inventoryDirectory(directory);
  if (dir.uid !== process.getuid()) throw new Error();
  const target = join(directory, 'docker-inventory.json');
  const temporary = target + '.' + randomUUID() + '.tmp';
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(report) + '\n');
      if (dir.mode & 0o050) {
        if ((await file.stat()).gid !== dir.gid) throw new Error();
        await file.chmod(0o640);
      }
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function main() {
  const [mode, directory, ...extra] = process.argv.slice(2);
  if (!['--ok', '--error', '--unsupported'].includes(mode) || !directory || !isAbsolute(directory) || extra.length) {
    throw new Error();
  }
  let report = { status: mode.slice(2), at: Date.now() };
  if (mode === '--ok') {
    try {
      const rows = await readRows();
      report.containers = rows.slice(0, maxContainers);
      report.truncated = rows.length > maxContainers;
    } catch {
      report = { status: 'error', at: report.at };
      process.exitCode = 1;
      console.error('Rejected Docker inventory. Check the listing format, unique names and size limits.');
    }
  }
  await publish(directory, report);
}

main().catch(() => {
  console.error('Cannot export Docker inventory. Check --ok, --error or --unsupported and the private output directory.');
  process.exitCode = 1;
});
