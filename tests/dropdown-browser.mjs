// Exercise the visible HeroUI controls in a fresh, signed-out Chrome profile.
import assert from 'node:assert/strict';
import {checkReadability, launchBrowser} from './browser.mjs';

const browser = await launchBrowser({port:Number(process.env.PORT ?? 3100)});
const {accessibility, click, evaluate, goto, press, resize, tap, waitFor} = browser;
const refresh = '.setting-row .select-trigger';
const pager = '.readings-pager .select-trigger';
const choices = '.select-list [role=option]';
const open = async () => {
  await waitFor('document.querySelector(".select-popover:not([data-entering]) [role=option]")');
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
};
const closed = () => waitFor('!document.querySelector(".select-popover")');
const focused = selector => waitFor(`document.activeElement.matches("${selector}")`);
const text = selector => evaluate(`document.querySelector("${selector}").innerText.trim()`);

async function checkMenu(label, selected) {
  await open();
  const list = await accessibility('.select-list');
  assert.equal(list.role, 'listbox');
  assert.equal(list.name, label);
  assert.equal((await accessibility('.select-popover')).name, label);
  const option = await accessibility(choices + '[aria-selected=true]');
  assert.equal(option.role, 'option');
  assert.equal(option.name, selected);
  assert.equal(option.selected, true);
  assert.ok(await evaluate(`(() => {
    const button = document.querySelector('.select-trigger[aria-expanded=true]');
    const popup = document.querySelector('.select-popover');
    const r = popup.getBoundingClientRect();
    return button.getAttribute('aria-controls') === document.querySelector('.select-list').id &&
      r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
      popup.scrollWidth <= popup.clientWidth && document.documentElement.scrollWidth <= innerWidth;
  })()`), 'Menu association or viewport bounds: ' + label);
  await checkReadability(browser, [choices+'[aria-selected=true]',choices+'[aria-selected=false]']);
}

async function settings() {
  await goto('/?review=dropdowns#Settings/instance');
  await waitFor('document.querySelector(".setting-row .select-trigger")');
  await evaluate('document.fonts.ready.then(()=>true)');
  const trigger = await accessibility(refresh);
  assert.equal(trigger.role, 'button');
  assert.equal(trigger.hasPopup, 'listbox');
  assert.equal(trigger.expanded, false);
  assert.match(trigger.name, /Dashboard refresh/);
  assert.match(trigger.name, /Every 1 minute/);
  assert.match(trigger.description, /demo uses fixed examples/i);
  await checkReadability(browser, [refresh, '#refresh-hint']);
  await evaluate('document.querySelector(".name-field input").focus()');
  await press('Tab');
  await focused(refresh);
  assert.ok(await evaluate('document.activeElement.matches(":focus-visible, [data-focus-visible]")'));
  await press('Enter');
  await checkMenu('Dashboard refresh', 'Every 1 minute');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll("${choices}"), el=>el.innerText.trim())`),
    ['Every 1 minute','Every 2 minutes','Every 5 minutes','Every 10 minutes','Every 15 minutes','Every 60 minutes']);
  await press('ArrowDown');
  await focused(choices + "[data-key='120']");
  await press('Escape');
  await closed();
  await focused(refresh);
  assert.equal(await text(refresh), 'Every 1 minute');
  assert.equal(await evaluate('!!document.querySelector(".settings-save")'), false);
  await press('Enter');
  await open();
  await press('End');
  await press('ArrowUp');
  await press('Enter');
  await closed();
  await focused(refresh);
  assert.equal(await text(refresh), 'Every 15 minutes');
  assert.equal(await evaluate('new FormData(document.querySelector(".settings form")).get("refreshSeconds")'), '900');
  await click('Discard', '.settings');
  assert.equal(await text(refresh), 'Every 1 minute');
  await click('Every 1 minute');
  await open();
  await browser.clickPoint({x:8,y:8});
  await closed();
  assert.equal(await text(refresh), 'Every 1 minute');

  for (const width of [768,393,320]) {
    await resize(width, 720);
    await tap(refresh);
    await checkMenu('Dashboard refresh', 'Every 1 minute');
    await tap(choices + '[data-key="3600"]');
    await closed();
    assert.equal(await text(refresh), 'Every 60 minutes');
    await click('Discard', '.settings');
  }
}

async function pages() {
  await goto('/?review=dropdowns#Monitoring');
  await click('24h');
  await waitFor('document.querySelector(".readings-range")?.innerText.includes("288")');
  await tap('.readings-panel summary');
  await tap(pager);
  await checkMenu('Page number', '1');
  await press('End');
  await waitFor(`(() => {
    const row = document.activeElement.getBoundingClientRect();
    const list = document.querySelector('.select-list').getBoundingClientRect();
    return document.activeElement.innerText === '29' && row.bottom <= list.bottom && row.top >= list.top;
  })()`);
  await press('Enter');
  await closed();
  await focused(pager);
  assert.equal(await text(pager), '29');
  assert.equal(await text('.readings-range'), '281–288 of 288');
  await checkReadability(browser, [pager]);
  await tap(pager);
  await checkMenu('Page number', '29');
  await press('Home');
  await press('Enter');
  await closed();
  assert.equal(await text('.readings-range'), '1–10 of 288');
}

async function projects() {
  for (const [page,scope,label,selected] of [
    ['Overview','.system-status','System status project','Atlas API'],
    ['Monitoring','.host-head','Filter by project','Atlas API'],
    ['Backups','.filters','Filter by project','All projects'],
  ]) {
    await goto('/?review=dropdowns#' + page);
    await click(label, scope);
    await checkMenu(label, selected);
    await click('Relay', '.select-list');
    await closed();
    assert.equal(await text(scope + ' .select-trigger'), 'Relay');
    if (page === 'Backups') {
      await click(label, scope);
      await checkMenu(label, 'Relay');
      await click('All projects', '.select-list');
      await closed();
      assert.equal(await text(scope + ' .select-trigger'), selected);
    }
  }
}

try {
  await browser.reduceMotion(true);
  await settings();
  await pages();
  await projects();
  await resize(1440, 940);
  await browser.reduceMotion(false);
  await projects();
  console.log('HeroUI menus passed keyboard, focus, accessibility tree, contrast, touch and selection checks.');
} finally {
  await browser.close();
}
