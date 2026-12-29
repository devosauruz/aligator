import { createRequire } from 'node:module';
import { readdir, readFile } from 'node:fs/promises';
import { unstable_splitSqlQuery } from 'wrangler';

// Use the same workerd, D1 emulator and bundler as the locked Wrangler.
const dependency = createRequire(import.meta.resolve('wrangler'));
const { Miniflare, convertV4MiniflareOptions } = dependency('miniflare');
const { build } = dependency('esbuild');
const platform = { compatibilityDate: '2026-09-01', compatibilityFlags: ['nodejs_compat'] };

async function bundle(entry) {
  const result = await build({
    stdin: { contents: entry, resolveDir: process.cwd() }, write: false,
    platform: 'node', conditions: ['workerd', 'worker', 'browser'],
    format: 'esm', bundle: true, target: 'es2022', minify: true, external: ['node:*'],
  });
  return result.outputFiles[0].text;
}

export async function runtime({ d1Persist, ...options } = {}) {
  const [pages, worker] = process.env.ALIGATOR_COMPILED === '1'
    ? await Promise.all(['pages','worker'].map(dir => readFile('.local/'+dir+'/index.js','utf8')))
    : await Promise.all([
    bundle(`import {onRequest} from './functions/api/[[path]].ts';
      export default {fetch(request,env){return onRequest({request,env})}}`),
    bundle("export {default} from './worker/index.ts'"),
  ]);
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', resourcePersistencePath: d1Persist, cf:false,
    workers: [
      { compatibilityDate:platform.compatibilityDate, name:'pages', modules:true, script:pages, serviceBindings:{API:'api'} },
      { ...platform, name:'api', modules:true, script:worker, d1Databases:{DB:'data'},
        outboundService: () => new Response(null, {status:503}), ...options },
    ]
  }));
  try {
    const db = await mf.getD1Database('DB','api');
    await db.exec('CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)');
    for (const file of (await readdir('worker/migrations')).filter(f => f.endsWith('.sql')).sort()) {
      if (await db.prepare('SELECT name FROM migrations WHERE name=?').bind(file).first()) continue;
      const sql = await readFile('worker/migrations/'+file,'utf8');
      await db.batch([...unstable_splitSqlQuery(sql).map(s => db.prepare(s)),
        db.prepare('INSERT INTO migrations VALUES (?)').bind(file)]);
    }
    return mf;
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
