// PORT=3210 node tests/settings-browser.mjs
// Start a separate server with ALIGATOR_TEST_MODE=1 PORT=3210 first.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { launchBrowser } from './browser.mjs';

assert.equal(process.env.PORT, '3210', 'Settings tests require the disposable server on PORT=3210');
const probe = await fetch('http://127.0.0.1:3210/api/v1/dashboard', { redirect: 'error' });
assert.equal(probe.headers.get('x-aligator-local'), '1');
assert.equal(probe.headers.get('x-aligator-disposable'), '1', 'Refusing to edit a persistent workspace');
assert.equal(probe.status, 401);
await probe.body?.cancel();

const browser = await launchBrowser({ port: 3210 });
const { waitFor, click, goto, evaluate } = browser;
const run = (fn, ...args) => evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
const field = name => '.settings input[name=' + name + ']';
const visible = selector => waitFor('document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length');
const sections = {
  instance: field('name'), agents: field('heartbeatSeconds'), backups: field('keep'),
  notifications: field('diskPercent'), worker: '.worker-status .usage-metrics',
};

async function section(name) {
  await goto('/#Settings/' + name);
  await visible(sections[name]);
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), name + ' exceeds viewport');
}

async function edit(name, value) {
  await visible(field(name));
  // Use the native setter so React observes the input event on a controlled field.
  await run((selector, text) => {
    const input = document.querySelector(selector);
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
  }, field(name), String(value));
  await waitFor('document.querySelector(' + JSON.stringify(field(name)) + ')?.value === ' + JSON.stringify(String(value)));
}

async function settings() {
  const result = await run(async () => {
    const response = await fetch('/api/v1/dashboard', { cache: 'no-store', redirect: 'error' });
    if (!response.ok || response.headers.get('x-aligator-disposable') !== '1') return null;
    const data = await response.json();
    return data.projects.length === 0 && data.pending.length === 0 ? data.settings : null;
  });
  assert.ok(result, 'Use an empty disposable workspace');
  return result;
}

async function saved(previous) {
  await waitFor('!document.querySelector("dialog[open]") && [...document.querySelectorAll(".settings [role=status]")].some(el => /saved/i.test(el.innerText))');
  const next = await settings();
  assert.equal(next.revision, previous.revision + 1);
  return next;
}

async function checkEnrollmentDefaults() {
  await click('Add project', '.top');
  await browser.fill('name', 'Test project');
  await browser.fill('host', 'Disposable');
  await click('Continue');
  await browser.fill('fingerprint', randomBytes(32).toString('hex'));
  await click('Continue');
  await visible('dialog[open] input[name=heartbeatSeconds]');
  assert.deepEqual(await run(() => ['heartbeatSeconds', 'backupHours'].map(name =>
    document.querySelector('dialog[open] input[name=' + name + ']').value)), ['600', '26']);
  await click('Close');
  await waitFor('!document.querySelector("dialog[open]")');
}

async function checkBackups(previous) {
  await section('backups');
  await edit('keep', 1);
  assert.equal(await run(() => document.querySelector('.settings input[name=keep]').validity.valid), false);
  const enabled = await run(() => [...document.querySelectorAll('.settings button')].some(button =>
    button.innerText.trim() === 'Save changes' && !button.disabled && button.getAttribute('aria-disabled') !== 'true'));
  if (enabled) await click('Save changes', '.settings');
  assert.deepEqual(await settings(), previous);
  await edit('keep', 10);
  assert.match(await evaluate('document.querySelector(".settings").innerText'), /Automatic backups/);
  await run(() => document.querySelector('.settings [role=switch]').click());
  await edit('everyHours', 12);
  await edit('historyDays', 45);
  await click('Save changes', '.settings');
  await click('Cancel');
  await waitFor('!document.querySelector("dialog[open]")');
  assert.deepEqual(await settings(), previous, 'Cancel must leave retention untouched');
  await click('Save changes', '.settings');
  await click('Shorten history');
  const next = await saved(previous);
  assert.equal(next.values.historyDays, 45);
  assert.equal(next.values.policy.keep, 10);
  assert.equal(next.values.policy.schedule.everyHours, 12);
  await click('Review & export', '.settings');
  await visible('dialog[open] a[download]');
  const exported = await run(() => {
    const link = document.querySelector('dialog[open] a[download]');
    return JSON.parse(decodeURIComponent(link.href.split(',')[1]));
  });
  assert.deepEqual(exported, next.values.policy);
  await click('Close');
  await waitFor('!document.querySelector("dialog[open]")');
  return next;
}

async function checkNotifications(previous) {
  await section('notifications');
  const text = await evaluate('document.querySelector(".settings").innerText');
  assert.match(text, /Not configured/);
  assert.doesNotMatch(text, /Automatic backups/);
  assert.equal(await evaluate('document.querySelectorAll(".settings [role=switch]").length'), 2);
  await run(() => document.querySelector('.settings [role=switch]').click());
  await edit('diskPercent', 82);
  await click('Save changes', '.settings');
  const next = await saved(previous);
  assert.equal(next.values.diskPercent, 82);
  assert.equal(next.values.notifyBackups, false);
  assert.equal(next.values.notifyHealth, true);
}

async function checkWorker() {
  await run(() => {
    const original = window.fetch;
    window.fetch = (input, options) => new URL(input.url ?? input, location.href).pathname === '/api/v1/status'
      ? Promise.resolve(Response.json({ error: 'Local test failure' }, { status: 503 }))
      : original(input, options);
    window.restoreStatus = () => { window.fetch = original; };
  });
  await goto('/#Settings/worker');
  await waitFor('document.querySelector(".worker-status [role=alert]")?.innerText.includes("Local test failure")');
  await evaluate('window.restoreStatus(); delete window.restoreStatus');
  await click('Retry', '.worker-status');
  await visible(sections.worker);
  const text = await evaluate('document.querySelector(".worker-status").innerText');
  assert.match(text, /Local Worker responded/);
  assert.match(text, /Local D1.*Read succeeded/);
  assert.match(text, /Last completed sweep/);
  assert.doesNotMatch(text, /Status unavailable/);
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".usage-metrics .stat dt"),el=>el.innerText.trim())'),
    ['Heartbeats · 24h', 'Job reports · 24h', 'D1 size']);
  for (const width of [1440, 390, 320]) {
    await browser.resize(width, 860);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.ok(await run(() => {
      const panel = document.querySelector('.worker-status');
      return document.documentElement.scrollWidth <= innerWidth && panel.scrollWidth <= panel.clientWidth + 1;
    }), 'Worker status exceeds ' + width + 'px');
    await section('notifications');
    await visible('.delivery-metrics .stat');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".delivery-metrics .stat dd"),el=>el.innerText.trim())'),
      ['None recorded', '0', '0']);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Delivery history exceeds '+width+'px');
    await section('worker');
  }
}

let initial;
try {
  await browser.reduceMotion(true);
  await section('instance');
  assert.match(await evaluate('document.querySelector("#instance-hint").innerText'), /demo/);
  await edit('name','   ');
  await waitFor('document.querySelector(".name-field input[aria-invalid=true]")');
  await click('Discard', '.settings');
  const refresh = 'document.querySelector(".setting-row .select-trigger")?.innerText';
  await click('Every 1 minute', '.settings');
  await click('Every 5 minutes', '.select-list');
  await click('Save changes', '.settings');
  await waitFor('document.querySelector(".settings-save [role=status]")?.innerText.includes("Saved in this browser")');
  await goto('/?reload=demo#Settings/instance');
  await waitFor(refresh + ' === "Every 5 minutes"');
  await section('backups');
  const reports = await evaluate('document.querySelector(".report-row").innerText');
  assert.match(reports, /14 retained snapshots/);
  assert.match(reports, /Agent policy · Not reported/);
  await section('instance');
  await click('Open workspace', '.settings');
  await waitFor(`location.hash === "#Settings/instance" && document.querySelector('button[aria-label="Sign out"]')`);
  await visible(sections.instance);
  initial = await settings();
  assert.equal(initial.values.name, 'Aligator');
  assert.equal(initial.values.refreshSeconds, 60, 'The demo preference must stay out of the workspace');
  await click('Every 1 minute', '.settings');
  await click('Every 10 minutes', '.select-list');
  assert.equal(initial.values.policy.schedule, null);
  const name = 'Recovery lab';
  await edit('name', name);
  await click('Projects', '.sidebar');
  await visible('.empty');
  await click('Settings', '.sidebar');
  await visible(field('name'));
  assert.equal(await evaluate('document.querySelector(".settings input[name=name]").value'), name);
  assert.deepEqual(await settings(), initial, 'Navigating with a draft must not save it');
  await click('Save changes', '.settings');
  const renamed = await saved(initial);
  assert.equal(renamed.values.name, name);
  assert.equal(renamed.values.refreshSeconds, 600);
  await goto('/?reload=settings#Settings/instance');
  await waitFor('document.title === "Settings · Recovery lab" && document.querySelector(".settings input[name=name]")?.value === "Recovery lab"');
  await waitFor(refresh + ' === "Every 10 minutes"');
  await section('agents');
  await edit('loadCpuPercent',0);
  await waitFor('document.querySelector("input[name=loadCpuPercent][aria-invalid=true]")');
  await edit('loadCpuPercent',80);
  await edit('loadMemoryPercent',95);
  await edit('heartbeatSeconds', 600);
  await edit('backupHours', 26);
  await click('Save changes', '.settings');
  const agents = await saved(renamed);
  assert.equal(agents.values.loadCpuPercent,80);
  assert.equal(agents.values.loadMemoryPercent,95);
  await checkEnrollmentDefaults();
  const backups = await checkBackups(agents);
  await checkNotifications(backups);
  await checkWorker();
  for (const name of Object.keys(sections)) await section(name);
  console.log('Settings passed sign-in, persistence, enrollment defaults, policy, retention, notifications and Worker retry on desktop and mobile.');
} finally {
  try {
    if (initial) {
      // Keep the disposable instance reusable without resetting anyone else's data.
      const current = await settings();
      if (current.revision !== initial.revision) {
        assert.ok(await run(async body => (await fetch('/api/v1/settings', {
          method: 'PUT', headers: { 'content-type': 'application/json' }, redirect: 'error',
          body: JSON.stringify(body),
        })).ok, { revision: current.revision, values: initial.values }));
      }
    }
  } finally {
    await browser.close();
  }
}
