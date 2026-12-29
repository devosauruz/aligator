import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { collect, settings } from './checks.mjs';
import {
  apiOrigin, checkDestination, claimEnrollment, configPath, initialize, post, privatePath, readIdentity,
} from './reports.mjs';

process.umask(0o077);

function output(step, details, exitCode = 0) {
  process.exitCode = exitCode;
  console.log(JSON.stringify({ step, ok: exitCode === 0, ...details }));
}

function argumentsForPairing() {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true, tokens: true,
    options: {
      endpoint: { type: 'string' }, config: { type: 'string' },
      'local-http': { type: 'boolean' }, heartbeat: { type: 'boolean' },
    },
  });
  const [step] = positionals;
  const { config, endpoint, 'local-http': localHttp, heartbeat } = values;
  if (positionals.length !== 1 || !['plan', 'prepare', 'confirm'].includes(step) ||
      tokens.filter(token => token.kind === 'option').length !== Object.keys(values).length ||
      !configPath(config) || heartbeat && step !== 'confirm' || localHttp && !endpoint?.startsWith('http:')) {
    throw new Error();
  }
  apiOrigin(endpoint, localHttp);
  return { step, config, endpoint, localHttp, heartbeat };
}

const scope = {
  permissions: { directory: '0700', files: '0600' },
  heartbeatSeconds: 300, checks: 0, schedule: false, backups: false,
};

async function confirm({ config, endpoint, heartbeat }) {
  const dir = dirname(config);
  await privatePath(dir, true);
  await privatePath(config);
  const input = JSON.parse(await readFile(config, 'utf8'));
  if (input.endpoint !== endpoint) return output('confirm', { error: 'origin_mismatch' }, 1);
  // Keep pairing separate from later configuration of disks, probes and backups.
  if (Object.keys(input).length !== 4 || input.diskPath !== '/' || input.heartbeatSeconds !== 300 ||
      !Array.isArray(input.checks) || input.checks.length !== 0) {
    return output('confirm', { error: 'profile_changed' }, 1);
  }
  const identity = await readIdentity(dir, input);
  const result = await claimEnrollment(identity);
  if (result.status !== 'accepted') {
    const denied = result.status === 'unauthorized';
    return output('confirm', {
      error: denied ? 'not_approved' : result.status,
      next: denied ? 'Ask the owner to check the fingerprint and pending approval.' : 'Check the endpoint and retry confirm.',
    }, denied ? 3 : 2);
  }
  if (!heartbeat) return output('confirm', { paired: true, heartbeat: 'not_requested' });

  const sample = await collect(settings({}));
  const reply = await post(identity, { type: 'heartbeat', id: randomUUID(), at: Date.now(), ...sample });
  return output('confirm', { paired: true, heartbeat: reply.status }, reply.status === 'accepted' ? 0 : 2);
}

async function main() {
  let options;
  try { options = argumentsForPairing(); }
  catch {
    return output(null, {
      error: 'invalid_arguments',
      usage: 'node agent/pair.mjs plan|prepare|confirm --config /absolute/new-dir/config.json --endpoint https://instance.example.org [--local-http] [--heartbeat]',
    }, 1);
  }
  const { step, config, endpoint, localHttp } = options;
  try {
    if (step === 'confirm') return await confirm(options);
    if (step === 'plan') {
      await checkDestination(config);
      return output(step, {
        ...scope, writes: false, network: false,
        proposed: ['Create one private agent directory', 'Save default monitoring settings', 'Generate one agent credential'],
        next: 'Review the destination and origin with the owner before prepare.',
      });
    }
    const fingerprint = await initialize(config, endpoint, localHttp);
    return output(step, {
      ...scope, fingerprint, network: false,
      next: 'Owner opens Add project > Assistant pairing, checks the fingerprint and approves. Run confirm within 10 minutes.',
    });
  } catch (error) {
    // No exception text, paths, HTTP response bodies, command arguments or credentials.
    const reason = error.code === 'EEXIST' ? 'directory_exists' : step === 'confirm' ? 'invalid_state' : 'destination_unavailable';
    return output(step, { error: reason }, 1);
  }
}

await main();
