// PORT=3210 node tests/metrics-browser.mjs against a disposable ALIGATOR_TEST_MODE server.
import assert from 'node:assert/strict';
import { checkReadability, launchBrowser } from './browser.mjs';

assert.equal(process.env.PORT, '3210');
const probe = await fetch('http://127.0.0.1:3210/api/v1/dashboard', { redirect: 'error' });
assert.equal(probe.headers.get('x-aligator-disposable'), '1');
assert.equal(probe.status, 401);
await probe.body?.cancel();

const browser = await launchBrowser({ port: 3210 });
const { evaluate, waitFor, goto, resize, setDashboard } = browser;

// Measure rendered lines instead of assuming a particular number of grid columns.
function measure(selector) {
  const overlaps = (a, b) => Math.min(a.right,b.right)-Math.max(a.left,b.left)>2 &&
    Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>2;
  return Array.from(document.querySelectorAll(selector), el => {
    const box = el.getBoundingClientRect();
    const icon = el.querySelector('svg[aria-hidden=true]')?.getBoundingClientRect();
    const rects = icon?.width && icon.height ? [icon] : [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = new Range();
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent.trim()) continue;
      range.selectNodeContents(walker.currentNode);
      rects.push(...range.getClientRects());
    }
    return {
      text: el.innerText.replace(/\s+/g, ' ').trim(),
      decorated: Boolean(icon?.width && icon.height),
      fits: box.left>=-1 && box.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1 &&
        rects.every(r => r.left>=box.left-2 && r.right<=box.right+2 && r.top>=box.top-2 && r.bottom<=box.bottom+2),
      overlap: rects.some((r,i) => rects.slice(i+1).some(other => overlaps(r, other))),
    };
  });
}

async function check(selector, expected) {
  await waitFor('document.querySelector(' + JSON.stringify(selector) + ')');
  await evaluate('document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
  const context = await evaluate('location.hash + " at " + innerWidth + "px"');
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), context + ' page overflow');
  const items = await evaluate('(' + measure + ')(' + JSON.stringify(selector) + ')');
  assert.equal(items.length, expected.length, context + ' ' + selector);
  for (const {text, decorated, fits, overlap} of items) {
    const metric = context + ' ' + text;
    assert.ok(decorated, metric + ' missing a decorative icon');
    assert.ok(fits && !overlap, metric + (overlap ? ' overlaps' : ' overflows'));
  }
  for (const parts of expected) {
    assert.ok(items.some(item => parts.every(part => item.text.includes(part))),
      context + ' expected ' + parts.join(' · ') + ' in ' + items.map(i => i.text).join(', '));
  }
}

const readings = (cpu, memory, disk, uptime) => [
  ['CPU', cpu], ['Memory', memory], ['Disk', disk], ['Host uptime', uptime],
];

async function demo(width) {
  await resize(width, 900);
  await goto('/#Overview');
  await check('.matrix button', [['Projects','3'], ['Servers reporting','3'],
    ['Container checks up','3 / 3'], ['Restore tested','2 / 3']]);
  await goto('/#Monitoring');
  await check('.resources .stat', readings('34%', '52%', '62%', '22d 16h'));
  await goto('/#Projects/sample-2');
  await check('.resources .stat', readings('47%', '71%', '92%', '10d 8h'));
  assert.equal(await evaluate('document.querySelector(".resources [data-tone=warning] small")?.innerText'), 'Alert at 90%');
  await check('.server-backups .stat', [['Last attempt','Failed','1 hr ago'], ['Last success','7 hr ago','588.1 MB'],
    ['Latest snapshot test','Untested'], ['Last restore test','Passed','Different snapshot']]);
  await checkReadability(browser, ['.resources dt','.resources .stat-value','.resources small',
    '.server-backups dt','.server-backups .stat-value','.stat dd small','.track-key span','.track-key small','.track-axis span','.server-timeline figcaption'],
    ['.load-track [data-load=high]', '.load-track [data-load=below]', '.load-track [data-load=unknown]']);
  await goto('/#Backups');
  await check('.history-overview .stat', [['Last successful backup','12 min ago','Atlas API'],
    ['Restore tests passed','2 / 3'], ['Last backup failed','1','Project affected']]);
  await checkReadability(browser, ['.history-overview dt','.history-overview small','.history-overview [data-tone=failure] .stat-value']);
  await goto('/#Storage');
  await check('.storage-summary .stat', [['Reported storage','48.6 GB'], ['Retained snapshots','42'], ['Reporting inventory','3 / 3']]);
}

async function missingData() {
  await setDashboard('failed-project');
  await goto('/?metrics=stale#Projects/failed-project');
  await waitFor('document.querySelector(".server-page [role=alert]")?.innerText.includes("Current health is unknown")');
  await check('.resources .stat', readings('91%', 'No data', '45%', '12h'));
  assert.ok(await evaluate('document.querySelectorAll(".resources [data-tone=muted]").length===4 && !document.querySelector("[data-symbol=memory] .stat-ring")'));
  await check('.server-backups .stat', [['Last attempt','Failed'], ['Last success','None reported'],
    ['Latest snapshot test','No snapshot'], ['Last restore test','Failed']]);
  await setDashboard(now => ({ projects: [0,1].map(i => ({
    id: 'sample-' + i, name: 'Fixture ' + i, host: 'Local', created: now, heartbeatSeconds: 300, backupHours: 0,
    heartbeat: null, backup: null, success: null, restore: null, verification: null,
    inventory: i ? null : {at: now, retainedCount: 0},
  })) }));
  await goto('/?metrics=partial#Storage');
  await check('.storage-summary .stat', [['Reported storage','Unknown'], ['Retained snapshots','1/2 projects','0'], ['Reporting inventory','1 / 2']]);
}

try {
  await browser.reduceMotion(true);
  for (const width of [1440, 768, 393, 320]) await demo(width);
  await missingData();
  console.log('Summary metrics passed labels, values, decorative icons, layout and missing data checks.');
} finally {
  await browser.close();
}
