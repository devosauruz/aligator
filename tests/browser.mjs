// Optional smoke test against the local server. Chrome runs with a throwaway
// profile and a private DevTools pipe, without opening a debugging port.
// PORT=3210 node tests/browser.mjs --keyboard --states --enroll
// Only --enroll creates a project. It requires an empty ALIGATOR_TEST_MODE server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const executable = process.env.CHROME_BIN ?? (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

function failedProject(now) {
  const hour = 3_600_000;
  const id = 'failed-project';
  const backup = {
    id: 'failed-run', type: 'backup', status: 'failure', snapshot: 'attempt', error: 'transfer',
    at: now - 4 * hour, bytes: 0, durationMs: 500,
  };
  const restore = { ...backup, id: 'failed-drill', type: 'restore', snapshot: 'older', at: now - 5 * hour };
  const heartbeat = {
    id: 'old-report', type: 'heartbeat', at: now - 2 * hour, cpu: 91, memory: null, disk: 45,
    uptimeSeconds: 43200, checks: [{ kind: 'container', name: 'App', state: 'up' }],
  };
  return {
    projects: [{
      id, name: 'Failed export', host: 'stale-host', created: now - 7 * 24 * hour,
      heartbeatSeconds: 300, backupHours: 26, heartbeat, backup,
      success: null, restore, verification: null, inventory: null,
    }],
    events: [{ ...backup, projectId: id }, { ...restore, projectId: id }],
    alerts: [{ id:'drill-alert', projectId:id, reason:'restore', title:'Restore failed',
      detail:'Check the vault connection.', opened:restore.at, acknowledged:null, resolved:null }],
    backupWindow: { [id]: Array.from({ length: 28 }, (_, i) => ({ ok: 0, failed: i === 27 ? 1 : 0, bytes: 0 })) },
  };
}

export async function launchBrowser({ width = 1440, height = 940, port = 3100 } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Expected a local port');
  const origin = 'http://127.0.0.1:' + port;
  const profile = await mkdtemp(join(tmpdir(), 'aligator-chrome-'));
  const child = spawn(executable, [
    '--headless', '--remote-debugging-pipe', '--user-data-dir=' + profile,
    '--disable-background-networking', '--disable-sync', '--no-first-run',
    '--disable-component-update', '--disable-extensions', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const [,,, input, output] = child.stdio;
  const pending = new Map();
  let serial = 0;
  let buffer = '';
  let sessionId;
  let dashboardMode = 'passthrough';
  const paused = new Set();

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Chrome timed out in ' + method));
      }, 15_000);
      pending.set(id, packet => {
        clearTimeout(timer);
        if (packet.error) reject(new Error(packet.error.message));
        else resolve(packet.result);
      });
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }

  async function dashboardRequest(requestId) {
    if (dashboardMode === 'passthrough') return send('Fetch.continueRequest', { requestId });
    if (dashboardMode === 'loading') {
      paused.add(requestId);
      return;
    }
    const failure = dashboardMode === 'error';
    const now = Date.now();
    const data = failure ? { error: 'Test server unavailable.' } : {
      email: 'operator@example.test', projects: [], pending: [], events: [], alerts: [],
      backupWindow: {}, loadWindow: {}, now, notifications: false, webhook: 'missing',
      settings: {revision: 0, values: {name: 'Test', refreshSeconds: 60, heartbeatSeconds: 300, backupHours: 0,
        diskPercent: 90, loadCpuPercent:75, loadMemoryPercent:90, notifyBackups: true, notifyHealth: true, sampleHours: 48, historyDays: 90,
        policy: {version: 1, keep: 7, schedule: null}}},
      ...(dashboardMode === 'failed-project' && failedProject(now)),
      ...(typeof dashboardMode === 'function' && dashboardMode(now)),
    };
    return send('Fetch.fulfillRequest', {
      requestId, responseCode: failure ? 503 : 200,
      responseHeaders: [
        { name: 'content-type', value: 'application/json' },
        { name: 'cache-control', value: 'no-store' },
        { name: 'x-aligator-local', value: '1' },
      ],
      body: Buffer.from(JSON.stringify(data)).toString('base64'),
    });
  }

  async function setDashboard(mode) {
    assert.ok(typeof mode === 'function' || ['passthrough', 'loading', 'empty', 'error', 'failed-project'].includes(mode));
    dashboardMode = mode;
    const ids = [...paused];
    paused.clear();
    await Promise.allSettled(ids.map(dashboardRequest));
  }

  function intercept({ requestId, request }) {
    if (new URL(request.url).origin !== origin) {
      return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
    if (request.method === 'GET' && [origin + '/api/local/bootstrap', origin + '/api/v1/dashboard'].includes(request.url)) {
      return dashboardRequest(requestId);
    }
    return send('Fetch.continueRequest', { requestId });
  }

  output.setEncoding('utf8').on('data', chunk => {
    const packets = (buffer + chunk).split('\0');
    buffer = packets.pop();
    for (const text of packets) {
      const packet = JSON.parse(text);
      if (packet.method === 'Fetch.requestPaused') {
        intercept(packet.params).catch(() => {}); // Navigation may cancel a pending load.
      }
      pending.get(packet.id)?.(packet);
      pending.delete(packet.id);
    }
  });
  const exited = once(child, 'close').catch(() => {});
  child.on('close', () => {
    for (const finish of pending.values()) finish({ error: { message: 'Chrome closed' } });
    pending.clear();
  });

  async function close() {
    if (child.pid && child.exitCode === null) {
      child.kill('SIGTERM');
      await exited;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error('Browser evaluation failed');
    return result.result.value;
  }
  async function waitFor(expression, timeout = 12_000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      try {
        if (await evaluate('Boolean(' + expression + ')')) return;
      } catch (error) {
        if (!/context|navigated/i.test(error.message)) throw error;
      }
      await delay(80);
    }
    throw new Error('Timed out waiting for ' + expression);
  }
  async function reduceMotion(reduce) {
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }],
    });
  }
  async function resize(width, height) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 760, deviceScaleFactor: 1 });
  }
  async function goto(path = '/') {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error('Expected a local URL');
    const result = await send('Page.navigate', { url: url.href });
    if (result.errorText) throw new Error(result.errorText);
    await waitFor('location.href === ' + JSON.stringify(url.href) + ' && document.readyState === "complete"');
  }
  async function press(key, shift = false) {
    const keyCode = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key];
    assert.ok(Number.isInteger(keyCode), 'Unhandled keyboard shortcut');
    for (const type of [key === 'Enter' ? 'keyDown' : 'rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {
        type, key, code: key, windowsVirtualKeyCode: keyCode, modifiers: shift ? 8 : 0,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      });
    }
  }
  async function accessibility(selector) {
    const {root} = await send('DOM.getDocument');
    const {nodeId} = await send('DOM.querySelector', {nodeId:root.nodeId, selector});
    assert.ok(nodeId, 'Missing ' + selector);
    const {nodes:[node]} = await send('Accessibility.getPartialAXTree', {nodeId,fetchRelatives:false});
    assert.ok(!node.ignored, 'Hidden from assistive technology: ' + selector);
    return { role:node.role.value, name:node.name?.value, description:node.description?.value,
      ...Object.fromEntries(node.properties.map(p=>[p.name,p.value.value])) };
  }
  async function fill(name, value) {
    assert.match(name, /^[a-zA-Z]+$/);
    const input = `document.querySelector('dialog[open] input[name="${name}"]:not([disabled])')`;
    await waitFor(input + '?.getClientRects().length');
    await evaluate(`(() => { const el = ${input}; el.focus(); el.select(); })()`);
    await send('Input.insertText', { text: value });
    assert.ok(await evaluate(`${input}.value === ${JSON.stringify(value)}`), 'Could not fill ' + name);
  }
  async function hover(selector, fraction) {
    const point = await evaluate(`(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = target.getBoundingClientRect();
      return { x: rect.left + rect.width * ${fraction}, y: rect.top + rect.height / 2 };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    return point;
  }
  async function tap(selector) {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    try {
      // Let pointer media queries and overlay positioning settle before hit testing.
      const point = await evaluate(`(async () => {
        const target = document.querySelector(${JSON.stringify(selector)});
        target.scrollIntoView({block:target.closest('[role=listbox]')?'nearest':'center',behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const rect = target.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    }
  }
  async function scroll(selector, deltaY) {
    const point = await hover(selector, 0.5);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY });
  }
  async function click(label, scope) {
    const text = JSON.stringify(label);
    const root = scope ? `document.querySelector(${JSON.stringify(scope)})` : "(document.querySelector('dialog[open]') ?? document)";
    const find = `Array.from(${root}?.querySelectorAll('button, a, [role="button"], [role="option"]') ?? []).find(el =>
      el.getClientRects().length && !el.disabled && !el.closest('[data-entering], [data-exiting]') &&
      (el.innerText.trim() === ${text} || el.getAttribute('aria-label') === ${text}))`;
    await waitFor(find);
    const point = await evaluate(`(() => {
      const el = ${find};
      el.scrollIntoView({block:'nearest',behavior:'instant'});
      const r = el.getBoundingClientRect();
      return { x:r.left+r.width/2,y:r.top+r.height/2 };
    })()`);
    await clickPoint(point);
  }
  async function clickPoint(point) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
    }
  }
  async function screenshot(path, full = false) {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
    await writeFile(path, Buffer.from(data, 'base64'));
  }

  try {
    await once(child, 'spawn');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Fetch.enable');
    await resize(width, height);
    return { origin, goto, waitFor, hover, tap, scroll, click, clickPoint, press, accessibility, fill, resize, reduceMotion, evaluate, setDashboard, screenshot, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function checkFailedProject(browser) {
  await browser.setDashboard('failed-project');
  await browser.click('Refresh reports');
  await browser.waitFor('document.querySelector(".project-head")?.innerText.includes("Failed export")');
  const text = selector => browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`);
  assert.equal(await text('.gauge b'), '0%');
  assert.equal(await text('.score-legend small'), '1 run · 7 days');
  assert.deepEqual(await browser.evaluate('Array.from(document.querySelectorAll(".score-legend b"), el => el.innerText)'), ['0', '1']);
  assert.match(await text('.project-result'), /Backup failed\s*No success yet/i);
  assert.match(await text('.recovery'), /No snapshot/);
  assert.match(await text('.event-list'), /Backup failed for/);
  assert.match(await text('.system-status'), /Stale · No current resource readings/);
  assert.doesNotMatch(await text('.system-status'), /91%/);
  assert.match(await text('.storage-usage'), /No storage inventory reported/);
  assert.match(await text('.storage-usage'), /No successful backups in 7 days/);
  assert.equal(await browser.evaluate('document.querySelectorAll(".system-line, .volume-plot, .runs .success, .event .success").length'), 0);
  assert.equal(await browser.evaluate('document.querySelectorAll(".runs .missing").length'), 27);
  assert.equal(await browser.evaluate('document.querySelectorAll(".runs .failure").length'), 1);
  assert.equal(await browser.evaluate('document.querySelectorAll(".weekly .gap-mark").length'), 6);
  await browser.hover('.weekly input', 0.05);
  await browser.waitFor('document.querySelector(".weekly .strip-value strong")?.innerText === "No reports"');
  await browser.hover('.weekly input', 0.97);
  await browser.waitFor('document.querySelector(".weekly .strip-value strong")?.innerText === "0 passed · 1 failed"');
  await browser.click('View all open alerts');
  await browser.click('Review Failed export', '.incident');
  await browser.waitFor('location.hash === "#Backups/restores/failed-project" && document.querySelector(".table-card tbody")');
  assert.match(await text('.table-card tbody'), /Restore/);
  assert.doesNotMatch(await text('.table-card tbody'), /Backup/);
  await browser.click('Dashboard', '.sidebar');
  await browser.waitFor('document.querySelector(".gauge b")');
}

export async function checkDashboardStates(browser, capture = async () => {}) {
  try {
    await browser.setDashboard('loading');
    await browser.goto('/?smoke=states');
    await browser.waitFor('document.querySelector("[role=status]")');
    await capture('loading');
    await browser.setDashboard('error');
    await browser.waitFor('document.querySelector("h1")?.innerText === "Dashboard unavailable"');
    await capture('error');
    await browser.setDashboard('empty');
    await browser.click('Try again');
    await browser.waitFor('document.body.innerText.includes("No projects yet")');
    await capture('empty');
    await browser.setDashboard('error');
    await browser.click('Refresh reports');
    await browser.waitFor('document.querySelector("[role=alert]")?.innerText.includes("stale")');
    await capture('stale');
    await browser.setDashboard('empty');
    await browser.click('Refresh reports');
    await browser.waitFor('!document.querySelector("[role=alert]")');
    await checkFailedProject(browser);
    await browser.setDashboard('empty');
    await browser.click('Refresh reports');
    await browser.waitFor('document.body.innerText.includes("No projects yet")');
  } finally {
    await browser.setDashboard('passthrough');
  }
}

export async function checkKeyboard(browser) {
  await browser.press('Tab');
  await browser.waitFor('document.activeElement.matches("a.skip:focus-visible")');
  assert.ok(await browser.evaluate('parseFloat(getComputedStyle(document.activeElement).outlineWidth) > 0'));
  await browser.press('Enter');
  await browser.waitFor('document.activeElement.id === "content"');
  const add = 'document.activeElement.getAttribute("aria-label") === "Add project"';
  for (let i = 0; i < 8 && !await browser.evaluate(add); i++) await browser.press('Tab');
  assert.ok(await browser.evaluate(add), 'Add project should be reachable from the skip link');
  await browser.press('Enter');
  const inside = 'document.activeElement.closest("dialog[open]")';
  await browser.waitFor(inside);
  await browser.press('Tab');
  assert.ok(await browser.evaluate('Boolean(' + inside + ')'), 'Tab should move inside the dialog');
  await browser.press('Tab', true);
  await browser.press('Escape');
  await browser.waitFor('!document.querySelector("dialog[open]")');
  await browser.waitFor(add, 1500);

  const range = 'document.activeElement.matches(".project-card input[type=range]")';
  for (let i = 0; i < 48 && !await browser.evaluate(range); i++) await browser.press('Tab');
  assert.ok(await browser.evaluate(range), 'Backup history should be keyboard accessible');
  const label = 'document.activeElement.getAttribute("aria-valuetext")';
  const before = await browser.evaluate(label);
  assert.ok(before);
  await browser.press('ArrowLeft');
  await browser.waitFor('document.querySelector(".strip-value")');
  assert.notEqual(await browser.evaluate(label), before);
  await browser.press('Escape');
  await browser.waitFor('!document.querySelector(".strip-value")');
}

async function checkEnrollment(browser) {
  const empty = 'fetch("/api/v1/dashboard").then(async r => { const d = await r.json(); ' +
    'return r.headers.get("x-aligator-disposable") === "1" && d.projects.length === 0 && d.pending.length === 0 })';
  assert.ok(await browser.evaluate(empty), 'Enrollment needs a fresh disposable workspace');
  await browser.fill('name', 'Browser test');
  await browser.fill('host', 'Disposable host');
  await browser.click('Continue');
  await browser.waitFor('document.activeElement.classList.contains("stage-heading")');
  await browser.fill('fingerprint', 'abcd');
  assert.ok(await browser.evaluate('!document.querySelector("dialog form").checkValidity()'));
  const fingerprint = randomBytes(32).toString('hex');
  await browser.fill('fingerprint', fingerprint);
  await browser.click('Continue');
  await browser.waitFor('document.querySelector("dialog input[name=heartbeatSeconds]")');
  assert.deepEqual(await browser.evaluate(`['heartbeatSeconds','backupHours'].map(name =>
    document.querySelector('dialog input[name='+name+']').value)`), ['300', '0']);
  await browser.click('Weekly');
  await browser.waitFor('document.querySelector("input[name=backupHours]").value === "170"');
  assert.match(await browser.evaluate('document.querySelector("dialog details").textContent'), /"everyHours": 168,/);
  await browser.click('Daily');
  await browser.waitFor('document.querySelector("input[name=backupHours]").value === "26"');
  await browser.click('Back');
  await browser.waitFor('document.querySelector("input[name=fingerprint]")');
  assert.equal(await browser.evaluate('document.querySelector("input[name=fingerprint]").value'), fingerprint);
  await browser.click('Continue');
  await browser.waitFor('document.querySelector("input[name=backupHours]")?.value === "26"');
  await browser.click('Off');
  await browser.click('Enroll project');
  await browser.waitFor('document.querySelector(".server-page")?.innerText.includes("Edit project")');
  assert.equal(await browser.evaluate('document.querySelector(".server-title h1").innerText'), 'Browser test');
  assert.match(await browser.evaluate('document.querySelector(".docker-report").innerText'), /Waiting for a heartbeat/);
  await browser.click('Edit project');
  await browser.click('Remove');
  await browser.click('Remove project');
  await browser.waitFor('!document.querySelector("dialog[open]") && document.body.innerText.includes("No projects yet")');
  assert.ok(await browser.evaluate(empty), 'Disposable enrollment should be removed');
}

// Measure representative solid text and graphics against their rendered surfaces.
export async function checkReadability(browser, textSelectors, bars = []) {
  const pairs = await browser.evaluate(`[${[...textSelectors,...bars].map(s=>JSON.stringify(s))}].map((selector,index) => {
    const target = document.querySelector(selector);
    const isBar = index >= ${textSelectors.length};
    const style = getComputedStyle(target);
    const foreground = style[isBar ? 'backgroundColor' : 'color'];
    let el = isBar ? target.parentElement : target;
    while (el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') el = el.parentElement;
    return [selector,foreground,getComputedStyle(el).backgroundColor,isBar,parseFloat(style.fontSize),target.getClientRects().length];
  })`);
  function luminance(rgb) {
    assert.match(rgb, /^rgb\(/);
    const channels = rgb.match(/\d+/g).map(n => Number(n) / 255)
      .map(n => n <= 0.04045 ? n/12.92 : ((n+0.055)/1.055)**2.4);
    return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
  }
  for (const [selector,fg,bg,bar,size,visible] of pairs) {
    assert.ok(visible, selector + ' must be visible to measure');
    if (!bar) assert.ok(size >= 14, selector + ' is only ' + size + 'px');
    const [dark,light] = [luminance(fg),luminance(bg)].sort((a,b) => a-b);
    const ratio = (light+0.05)/(dark+0.05);
    assert.ok(ratio >= (bar ? 3 : 4.5), selector + ' contrast is ' + ratio.toFixed(2));
  }
}

async function checkNarrowPages(browser) {
  await browser.resize(320, 844);
  const samples = {
    Overview: ['.alert-link .count', '.feed time', '.recovery', '.tabs button'],
    Projects: ['.project-result small', '.project-card .badge', '.filters span'],
    Alerts: ['.incident small', '.tabs button'],
    Storage: ['.inventory time', '.volume small'],
    Settings: ['.settings dt'],
    Monitoring: ['.check small', '.readings th', '.readings .metric', '.readings-pager span', '.readings-pager button'],
    Backups: ['.mobile-job', '.table-card time', '.badge.green', '.badge.red'],
  };
  for (const [page, selectors] of Object.entries(samples)) {
    await browser.goto('/#' + page);
    await browser.waitFor('document.querySelector("h1")?.innerText === ' + JSON.stringify(page === 'Overview' ? 'Dashboard' : page));
    if (page === 'Monitoring') {
      await browser.waitFor('document.querySelector(".readings-panel summary")');
      await browser.evaluate('document.querySelector(".readings-panel summary").click()');
    }
    await browser.evaluate('document.fonts.ready.then(() => true)');
    await checkReadability(browser, selectors);
    assert.ok(await browser.evaluate(`[document.documentElement, ...document.querySelectorAll(
      '.top, .card, .filters, .readings, .readings-pager, .check')].every(el => el.scrollWidth <= el.clientWidth)`),
      page + ' overflows at 320px');
  }
  // On narrow screens the complete snapshot ID is in the row details.
  await browser.evaluate('document.querySelector(".row-button").focus()');
  await browser.press('Enter');
  await browser.waitFor('document.querySelector("dialog[open] dd code")');
  await checkReadability(browser, ['dialog dd code']);
  assert.ok(await browser.evaluate('document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth'));
  await browser.press('Escape');
  await browser.resize(1440, 940);
}

async function checkReadings(browser) {
  const range = 'document.querySelector(".readings-range")?.textContent';
  const stamps = 'Array.from(document.querySelectorAll(".readings time"), time => Date.parse(time.dateTime))';
  const total = await browser.evaluate('Number(document.querySelector(".plot input").max) + 1');
  assert.equal(total, 288, 'Expected 24 hours of five-minute fixture readings');
  assert.equal(await browser.evaluate(range), '1–10 of ' + total);
  await browser.evaluate('document.querySelector(".readings-panel summary").focus()');
  await browser.press('Enter');
  await browser.waitFor('document.querySelector(".readings-panel[open]")');
  assert.ok(await browser.evaluate(`[...document.querySelectorAll(".readings tr")].every(row =>
    row.cells.length === 4 && [...row.cells].every(cell => cell.offsetWidth > 0))`), 'Mobile must show all four columns');

  const pager = 'document.querySelector(".readings-pager .select-trigger")';
  const jump = async page => {
    await browser.click('Page number', '.readings-pager');
    await browser.click(String(page), '.select-popover [role="listbox"]');
    await browser.waitFor('!document.querySelector(".select-popover")');
  };
  await jump(29);
  await browser.waitFor(range + ' === "281–288 of 288"');
  await jump(1);
  await browser.waitFor(range + ' === "1–10 of 288"');
  const times = [];
  for (let start = 0; start < total; start += 10) {
    const end = Math.min(start + 10, total);
    if (start) await browser.click('Next');
    await browser.waitFor(range + ' === ' + JSON.stringify((start + 1) + '–' + end + ' of ' + total));
    const rows = await browser.evaluate(stamps);
    assert.equal(rows.length, end - start);
    assert.equal(await browser.evaluate('document.querySelectorAll(".readings-date").length'), rows.length);
    assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll('.readings-pager > button'),
      b => b.matches(':disabled,[aria-disabled=true]'))`), [start === 0, end === total]);
    times.push(...rows);
  }
  assert.equal(new Set(times).size, total);
  assert.ok(await browser.evaluate('document.activeElement === ' + pager), 'Keep focus in pager on the last page');
  assert.ok(times.every((t, i) => !i || times[i-1] > t), 'Readings should run newest to oldest across every page');
  await browser.click('Previous');
  await browser.waitFor(range + '.startsWith("271–280")');
  assert.deepEqual(await browser.evaluate(stamps), times.slice(270, 280));

  await browser.click('1h');
  await browser.waitFor(range + ' === "1–10 of 12"');
  await browser.evaluate('document.querySelector(".readings-panel summary").click()');
  await browser.click('Next');
  await browser.waitFor(range + ' === "11–12 of 12"');
  await browser.click('Filter by project', '.host-head');
  await browser.click('Orbit Web', '.select-popover [role="listbox"]');
  await browser.waitFor('document.querySelector(".host-head .select-trigger")?.innerText.includes("Orbit Web")');
  await browser.waitFor(range + ' === "1–10 of 72"');
}

async function checkDashboardGraphics(browser) {
  assert.deepEqual(await browser.evaluate("Array.from(document.querySelectorAll('.weekly-key span'),el=>el.innerText)"),
    ['Passed','Failed','— No reports']);
  assert.equal(await browser.evaluate('getComputedStyle(document.querySelector("#rate stop:last-child")).stopColor'),
    await browser.evaluate('getComputedStyle(document.querySelector(".weekly .stack")).backgroundColor'));
  const offsets = await browser.evaluate(`Array.from(
    document.querySelectorAll('.gauge svg linearGradient#rate stop'), stop => stop.offset.baseVal)`);
  assert.ok(offsets.length >= 2 && offsets.every((value, i) => !i || value > offsets[i-1]),
    'Success gauge needs strictly increasing gradient stops');

  assert.equal(await browser.evaluate('document.querySelectorAll(".feed .event .bullet").length'), 0);
  const events = await browser.evaluate(`Array.from(document.querySelectorAll('.feed .event'), item => ({
    text: item.innerText,
    project: item.querySelector('b')?.textContent,
    label: item.getAttribute('aria-label') ?? '',
    icon: item.querySelector('svg[aria-hidden=true]')?.innerHTML
  }))`);
  const kinds = [
    ['Successfully backed up', 'Success'], ['Restore test passed', 'Success'],
    ['Disk almost full', 'Warning'], ['Backup failed for', 'Failure'],
  ];
  const icons = new Set();
  for (const [title, type] of kinds) {
    const matching = events.filter(event => event.text.includes(title));
    assert.ok(matching.length, 'Missing fixture event for ' + title);
    for (const event of matching) {
      assert.ok(event.icon, title + ' needs a decorative SVG');
      assert.ok(event.project && event.label.includes(event.project), title + ' needs a project name in its label');
      assert.match(event.label, new RegExp('\\b' + type + '\\b'), title + ' needs the correct event type');
    }
    icons.add(matching[0].icon);
  }
  assert.equal(icons.size, kinds.length, 'Backups, restores, warnings and failures need distinct icons');
}

async function checkDemoStartup(browser) {
  const bootstrap = browser.origin + '/api/local/bootstrap';
  const stale = await fetch(bootstrap, { headers: { cookie: '__Secure-aligator.session_token=invalid' }, redirect: 'error' });
  assert.equal(stale.status, 200);
  assert.match(stale.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await stale.json(), {demo:true}, 'An invalid cookie must not expose workspace data');
  const foreign = await fetch(bootstrap, { headers: { origin:'https://foreign.test' }, redirect:'error' });
  assert.equal(foreign.status, 403);
  await foreign.body?.cancel();

  const ready = 'document.querySelector(".demo")?.innerText.trim() === "Demo data" && document.querySelector(".project-card")';
  const apiLoads = () => browser.evaluate(`performance.getEntriesByType('resource')
    .filter(entry => entry.name.startsWith(location.origin + '/api/'))
    .map(entry => [new URL(entry.name).pathname, entry.responseStatus])`);
  // Next's development Strict Mode may run the initial effect twice.
  const onlyDemo = loads => loads.length > 0 && loads.every(([path,status]) => path === '/api/local/bootstrap' && status === 200);
  await browser.goto('/?smoke=demo#Overview');
  await browser.waitFor(ready);
  assert.ok(onlyDemo(await apiLoads()), 'Demo startup must not request the protected dashboard');
  await browser.evaluate('location.reload(); true');
  await browser.waitFor('performance.getEntriesByType("navigation")[0]?.type === "reload" && ' + ready);
  const reloaded = await apiLoads();
  assert.ok(onlyDemo(reloaded), 'Reload must not request the protected dashboard');
  await browser.click('Refresh reports');
  await browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  assert.deepEqual(await apiLoads(), reloaded, 'Manual demo refresh must not fetch any workspace data');
}

async function smokeTest() {
  const port = Number(process.env.PORT ?? 3100);
  const enroll = process.argv.includes('--enroll');
  const keyboard = process.argv.includes('--keyboard');
  if (enroll) assert.ok(process.env.PORT && port !== 3100, 'Use an explicit disposable PORT for enrollment checks');
  const browser = await launchBrowser({ port });
  try {
    const status = () => browser.evaluate('fetch("/api/v1/dashboard").then(r => r.status)');
    const layout = async () => assert.ok(await browser.evaluate(
      'document.documentElement.scrollWidth <= document.documentElement.clientWidth'
    ), 'Dashboard should fit its viewport');
    const check = await fetch(browser.origin + '/api/v1/dashboard', { redirect: 'error' });
    assert.equal(check.headers.get('x-aligator-local'), '1', 'Run the local Aligator server first');
    assert.equal(check.status, 401, 'Anonymous dashboard access must stay blocked');
    await check.body?.cancel();
    if (enroll) assert.equal(check.headers.get('x-aligator-disposable'), '1', 'Start an ALIGATOR_TEST_MODE server first');
    await checkDemoStartup(browser);
    if (process.argv.includes('--demo-only')) {
      console.log('Demo startup, reload and refresh passed. Direct anonymous dashboard access remains blocked.');
      return;
    }
    if (process.argv.includes('--states')) await checkDashboardStates(browser);
    await checkNarrowPages(browser);
    await browser.goto();
    await browser.waitFor('document.querySelector(".project-card")');
    assert.ok(await browser.evaluate('document.body.innerText.includes("Demo data")'));
    await layout();
    if (keyboard) await checkKeyboard(browser);
    assert.equal(await browser.evaluate('getComputedStyle(document.documentElement).colorScheme'),'dark');
    await checkReadability(browser, ['.score-legend small','.matrix button','.run-legend','.feed time','.panel-title',
      '.project-head small','.bad','.badge.green','.scale','.day small','.tabs button:is([aria-pressed=true],[data-selected]:not([data-selected=false]))'],
      ['.runs .success','.runs .failure','.stack']);
    await checkDashboardGraphics(browser);
    // Move the pointer back from the keyboard-focused project strip.
    await browser.hover('.top h1', 0.5);
    await browser.hover('.gauge', 0.5);
    await browser.waitFor('document.querySelector(".rate-breakdown")?.getClientRects().length');
    assert.deepEqual(await browser.evaluate('Array.from(document.querySelectorAll(".rate-breakdown > span"), el => el.innerText)'),
      ['82 of 84 passed · 97.6%', '2 of 84 failed · 2.4%']);
    await browser.hover('.weekly input', 0.97);
    await browser.waitFor('document.querySelector(".weekly .strip-value")?.innerText.includes("1 failed")');
    await browser.hover('.storage-usage input', 0.45);
    await browser.waitFor('document.querySelector(".storage-usage .strip-value")?.innerText.includes("backed up")');
    await browser.evaluate('document.querySelector(".event-list").focus()');
    await browser.press('Enter');
    await browser.waitFor('document.querySelector("dialog[open]")?.innerText.includes("Restore details")');
    await browser.press('Escape');
    await browser.waitFor('!document.querySelector("dialog[open]")');
    await browser.click('Warning');
    await browser.waitFor('document.querySelector(".event-list")?.innerText.includes("Disk almost full")');
    await browser.click('Failure');
    await browser.waitFor('document.querySelectorAll(".event").length === 2 && document.querySelector(".event-list").innerText.includes("Relay")');
    await browser.click('All');
    await browser.waitFor('document.querySelectorAll(".event-list .event").length > 10');
    await browser.scroll('.event-list', 1000);
    await browser.waitFor(`(() => {
      const list = document.querySelector('.event-list');
      const bounds = list.getBoundingClientRect();
      return list.scrollTop > 0 && [...list.querySelectorAll('.event')].slice(10).some(item => {
        const rect = item.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      });
    })()`);
    await browser.click('Storage', '.inventory-panel .tabs');
    await browser.waitFor('document.querySelector(".mini-list")?.innerText.includes("Atlas API")');
    await browser.click('Sources');
    await browser.waitFor('document.querySelector(".matrix")');
    assert.match(await browser.evaluate('getComputedStyle(document.querySelector(".gauge b")).fontVariantNumeric'), /tabular-nums/);
    await browser.click('View server for Relay');
    await browser.waitFor('document.querySelector(".server-backups")?.innerText.includes("Different snapshot")');
    assert.ok(await browser.evaluate('document.querySelector(".server-backups").innerText.includes("Untested")'));
    assert.equal(await browser.evaluate('location.hash'), '#Projects/sample-2');
    await browser.evaluate('history.back()');
    await browser.waitFor('document.querySelector(".dashboard")');
    await browser.click('View all open alerts');
    await browser.click('Resolved');
    await browser.waitFor('document.querySelector(".incident small:last-child")?.innerText.includes("Resolved")');
    await browser.click('Open');
    await browser.click('Acknowledge');
    await browser.waitFor('document.querySelector(".incident")?.innerText.includes("Acknowledged")');
    await browser.click('Refresh reports');
    await browser.waitFor('document.querySelector(".incident")?.innerText.includes("Acknowledged")');
    await browser.click('Storage');
    await browser.waitFor('document.querySelectorAll(".inventory").length === 3');
    await browser.click('Dashboard');
    await browser.click('View all backup history');
    await browser.waitFor('document.querySelector(".table-card .badge.green")');
    await checkReadability(browser, ['.snapshot-id','.table-card time','.table-card td.duration','.table-card .badge.green']);
    await layout();
    assert.ok(await browser.evaluate('document.querySelector(".table-card").scrollWidth <= document.querySelector(".table-card").clientWidth'));
    await browser.clickPoint(await browser.hover('.table-card tbody tr:first-child td:nth-child(3)',.92));
    await browser.waitFor('document.querySelector("dialog[open]")?.innerText.includes("Run ID")');
    await browser.press('Escape');
    await browser.waitFor('document.activeElement === document.querySelector(".row-button")');
    await browser.click('Failures');
    await browser.waitFor("document.querySelector('tbody')?.innerText.includes('Failed')");
    assert.ok(await browser.evaluate("[...document.querySelectorAll('tbody tr')].every(row => row.innerText.includes('Failed'))"));
    await checkReadability(browser, ['.badge.red','th','.snapshot-id']);
    await browser.click('Restores');
    await browser.waitFor("document.querySelector('tbody')?.innerText.includes('Restore')");
    await browser.click('Monitoring');
    await browser.waitFor('document.querySelector(".readings-range")?.textContent === "1–10 of 72"');
    assert.ok(await browser.evaluate(`[...document.querySelectorAll("figcaption .metric span")].every(el =>
      getComputedStyle(el, "::before").content === "none" && el.scrollWidth <= el.clientWidth + 1)`),
      'Legend swatches should not overlap the metric digits');
    await browser.evaluate('document.querySelector(".readings-panel summary").click()');
    const sixHours = [];
    for(let i=0;i<8;i++){
      if(i) await browser.click('Next');
      await browser.waitFor('document.querySelector(".readings-range")?.textContent.startsWith("'+(i*10+1)+'–")');
      sixHours.push(...await browser.evaluate('Array.from(document.querySelectorAll(".readings time"), el => el.dateTime)'));
    }
    assert.equal(sixHours.length, 72);
    assert.equal(new Set(sixHours).size,72);
    await browser.click('24h');
    await browser.waitFor("document.querySelector('figure svg')?.getAttribute('aria-label')?.includes('24 hours')");
    await checkReadability(browser, ['.axis','.ticks','#plot-help']);
    await browser.hover('.plot input', 0.25);
    await browser.waitFor('Number(document.querySelector(".plot input").value) < 75');
    await browser.hover('.plot input', 0.9999);
    await browser.waitFor('document.querySelector(".plot input").value === "287"');
    if (keyboard) {
      await browser.evaluate('document.querySelector(".plot input").focus()');
      const label = 'document.activeElement.getAttribute("aria-valuetext")';
      const newest = await browser.evaluate(label);
      await browser.press('ArrowLeft');
      assert.notEqual(await browser.evaluate(label), newest);
      await browser.press('Escape');
      await browser.waitFor(label + ' === ' + JSON.stringify(newest));
    }
    await browser.resize(390, 844);
    await checkReadings(browser);
    await layout();
    if (keyboard) {
      await browser.goto('/?smoke=mobile#Monitoring');
      await browser.waitFor('document.querySelector("figure svg")');
      await browser.press('Tab');
      await browser.press('Tab');
      await browser.waitFor('document.activeElement.getAttribute("aria-label") === "Open navigation"');
      await browser.press('Enter');
      await browser.waitFor('document.activeElement.closest("dialog[open]")');
      await browser.press('Escape');
      await browser.waitFor('document.activeElement.getAttribute("aria-label") === "Open navigation"');
    }
    await browser.click('Open navigation');
    await browser.click('Dashboard');
    await browser.waitFor('document.querySelector(".project-card")');
    await layout();
    await browser.click('Add project');
    await browser.waitFor("document.querySelector('dialog[open]')?.innerText.includes('sample reports')");
    await browser.click('Close');
    await browser.resize(1440, 940);
    await browser.click('Demo data');
    await browser.click('Open workspace', '.workspace-popover');
    await browser.waitFor('document.querySelector(`button[aria-label="Sign out"]`)');
    assert.equal(await status(), 200);
    await browser.click('Add project');
    await browser.waitFor('document.querySelector("dialog[open] input[name=name]")');
    assert.ok(await browser.evaluate('!document.querySelector("dialog form").checkValidity()'));
    if (enroll) await checkEnrollment(browser);
    else await browser.click('Close');
    assert.equal(await browser.evaluate('document.cookie.includes("session_token")'), false);
    await browser.goto();
    await browser.waitFor('document.querySelector(`button[aria-label="Sign out"]`)');
    assert.equal(await status(), 200);
    const foreign = await fetch(browser.origin + '/api/auth/sign-out', {
      method: 'POST', headers: { origin: 'https://foreign.test', 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(foreign.status, 403);
    await browser.click('Sign out');
    await browser.waitFor('document.querySelector(".demo")?.innerText.trim() === "Demo data"');
    assert.equal(await status(), 401);
    const passed = ['responsive navigation', '320px and desktop type, contrast and overflow', 'project details', 'alert filters and acknowledgment',
      'storage', 'history filters', 'gauge and chart hover', 'event scrolling', 'all 72 and 288 readings', 'enrollment form', 'session'];
    if (keyboard) passed.push('keyboard');
    if (enroll) passed.push('disposable enrollment');
    if (process.argv.includes('--states')) passed.push('loading, error, stale and failure-only states');
    console.log('Chrome passed ' + passed.join(', ') + '.');
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await smokeTest();
