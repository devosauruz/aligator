// Optional browser checks for the locally served static export or dev server.
import assert from 'node:assert/strict';
import {launchBrowser} from './browser.mjs';

const browser = await launchBrowser({port: Number(process.env.PORT ?? 3100)});
const settled = `[...document.querySelectorAll(
  'main h1, main .card, .brand img, .volume-plot svg, #rate-sweep path, .gauge b, .weekly .stack, ' +
  '.nav-marker, .sidebar nav a, main .heading, main .filters, .host-head, main .stats, main tr, main .inventory, main .check, main .incident'
)].every(el => !el.style.filter && !el.style.opacity && !el.style.transform && !el.style.clipPath && !el.style.strokeDashoffset)`;
const fits = 'document.documentElement.scrollWidth <= innerWidth';
const fonts = process.argv.includes('--fonts');

async function checkFonts() {
  const loaded = await browser.evaluate(`(async () => {
    await document.fonts.ready;
    return Array.from(document.fonts).filter(face => face.status === 'loaded').map(face => face.family + ' ' + face.weight);
  })()`);
  assert.ok(loaded.includes('Chubbo 700') && loaded.includes('Supreme 400'), 'Run npm run fonts and rebuild first');
  assert.match(await browser.evaluate('getComputedStyle(document.querySelector(".panel-title")).fontFamily'), /^Chubbo/);
  assert.match(await browser.evaluate('getComputedStyle(document.querySelector(".event")).fontFamily'), /^Supreme/);
  assert.ok(await browser.evaluate(`[...document.querySelectorAll(".day small,.feed time,.scale,.score-legend small")]
    .every(el => parseFloat(getComputedStyle(el).fontSize) >= 14)`));
  assert.equal(await browser.evaluate(`new Set(Array.from(document.querySelectorAll('.gauge .metric>span'),
    digit => digit.getBoundingClientRect().width)).size`), 1);
}

async function checkRapidNavigation() {
  // Change destination while the next page is appearing. Every hash is
  // visited in a separate frame so the browser can dispatch its route event.
  await browser.evaluate(`new Promise(resolve => {
    const routes = ['Projects', 'Alerts', 'Overview', 'Backups', 'Settings', 'Monitoring'];
    function step() {
      location.hash = routes.shift();
      if (routes.length) requestAnimationFrame(step);
      else resolve(true);
    }
    step();
  })`);
  await browser.waitFor('document.querySelector(".top h1")?.innerText === "Monitoring" && document.querySelector(".chart")');
  await browser.waitFor(settled);
  assert.deepEqual(await browser.evaluate(`[location.hash, ...Array.from(document.querySelectorAll('.sidebar a[aria-current="page"]'), a => a.hash)]`),
    ['#Monitoring', '#Monitoring']);
  assert.ok(await browser.evaluate(fits));
}

async function checkMotion(width, reduced) {
  await browser.resize(width, 900);
  await browser.reduceMotion(reduced);
  await browser.setDashboard('loading');
  await browser.goto('/?presentation=' + width + '-' + reduced);
  await browser.waitFor('document.querySelector(".waiting")');
  // Record actual style changes so short animations cannot slip between assertions.
  await browser.evaluate(`(() => {
    window.blurred = false;
    window.moved = false;
    window.swept = false;
    window.contentBlurred = false;
    new MutationObserver(records => {
      for (const {target} of records) {
        if (target.matches('main h1') && target.style.filter.includes('blur')) window.blurred = true;
        if (target.matches('main .card') && target.style.transform) window.moved = true;
        if (target.matches('#rate-sweep path') && target.style.strokeDashoffset) window.swept = true;
        if (target.matches('main,main .card,main .heading,main tr,main .filters') && target.style.filter.includes('blur')) window.contentBlurred = true;
      }
    }).observe(document.body, {attributes:true, attributeFilter:['style'], subtree:true});
  })()`);
  await browser.setDashboard('passthrough');
  await browser.waitFor('document.querySelector(".dashboard .event")');
  await browser.waitFor(settled);
  assert.equal(await browser.evaluate(fits), true);
  if (!reduced && width > 850) {
    const transitions = await browser.evaluate('getComputedStyle(document.querySelector(".sidebar nav a")).transitionProperty');
    assert.doesNotMatch(transitions, /\b(transform|all)\b/, 'CSS transitions must not delay the GSAP rail movement');
  }
  if (fonts) await checkFonts();
  const expected = [!reduced, !reduced, !reduced];
  assert.deepEqual(await browser.evaluate('[blurred,moved,swept]'), expected, 'Intro motion at ' + width);
  assert.equal(await browser.evaluate('contentBlurred'),false,'Intro must keep data legible');
  await browser.evaluate('window.blurred = window.moved = false');
  await browser.click('Refresh reports');
  await browser.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  assert.deepEqual(await browser.evaluate('[blurred,moved]'), [false,false], 'Refresh should stay still');
  if (width <= 850) await browser.click('Open navigation');
  await browser.click('Storage', width <= 850 ? 'dialog[open] nav' : '.sidebar nav');
  await browser.waitFor('document.querySelector(".storage-summary")');
  await browser.waitFor(settled);
  assert.deepEqual(await browser.evaluate('[blurred,moved,contentBlurred]'), [!reduced,!reduced,false], 'Page motion at ' + width);
  assert.equal(await browser.evaluate(fits), true);
  await checkRapidNavigation();
  if (!reduced) {
    // A separate deliberate navigation after the rapid-input suppression window.
    await browser.evaluate('new Promise(resolve => setTimeout(()=>resolve(true), 210))');
    await browser.evaluate('location.hash = "Projects"');
    await browser.waitFor('document.querySelector(".project-head") && document.querySelector(".top h1").style.filter');
    await browser.reduceMotion(true);
    await browser.waitFor(settled, 900);
    await browser.evaluate('location.hash = "Alerts"');
    await browser.waitFor('document.querySelector(".incidents")');
    assert.ok(await browser.evaluate(settled));
  }
}

try {
  for (const width of [1440, 390]) {
    for (const reduced of [false, true]) await checkMotion(width, reduced);
  }
  console.log('Desktop and mobile passed intro, navigation, rapid route changes, refresh and reduced motion' +
    (fonts ? ', including both self-hosted font faces and digit alignment.' : '.'));
} finally {
  await browser.close();
}
