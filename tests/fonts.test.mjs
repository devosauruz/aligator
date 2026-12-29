import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';

test('offline font check accepts an empty checkout and rejects partial or unrecognized pairs', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'aligator-font-check-'));
  t.after(() => rm(cwd, {recursive:true,force:true}));
  const check = () => spawnSync(process.execPath, [resolve('scripts/fonts.mjs'), '--check'], {
    cwd, env:{PATH:''}, stdio:'ignore', timeout:5000,
  }).status;
  assert.equal(check(), 0);
  const directory = join(cwd, 'public/fonts');
  await mkdir(directory, {recursive:true});
  assert.equal(check(), 0);
  await writeFile(join(directory, 'Supreme-Regular.woff2'), 'invalid');
  assert.equal(check(), 1);
  await writeFile(join(directory, 'Chubbo-Bold.woff2'), 'invalid');
  assert.equal(check(), 1);
});
