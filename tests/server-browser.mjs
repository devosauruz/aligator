// Synthetic reports stay inside this Chrome profile. No account, server or Docker access.
import assert from 'node:assert/strict';
import { launchBrowser } from './browser.mjs';

const browser = await launchBrowser({port:Number(process.env.PORT??3100)});
const {goto, waitFor, evaluate, click, press, resize, setDashboard} = browser;
const fits = () => evaluate(`[document.documentElement, ...document.querySelectorAll(
  '.project-card,.server-title,.server-page,.server-reports,.docker-report,.docker-report table,.run-legend,.strip-value,.server-backups,.runs,.load-track,.track-axis,.server-timeline'
)].every(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().left>=-1 && el.getBoundingClientRect().right<=innerWidth+1)`);

function inventoryFixture(mode) {
  return now => {
    const id='fixture';
    const at=now-(mode==='old' ? 16*60000 : 60000);
    const containers = [
      {name:'web',state:'running',health:'unhealthy'},
      {name:'batch',state:'exited'},
      {name:'x'.repeat(63),state:'restarting',health:'starting'},
    ];
    const docker = ['ok','empty','old'].includes(mode)
      ? {status:'ok',at,truncated:mode==='ok',containers:mode==='empty'?[]:containers}
      : {status:mode};
    const project = {id, name:'Local test', host:'Test host', created:at, heartbeatSeconds:300,backupHours:0,
      heartbeat:{id,type:'heartbeat',at,cpu:80,memory:null,disk:12,uptimeSeconds:500,checks:[],docker},
      backup:null,success:null,restore:null,verification:null,inventory:null};
    const loads=Array(28).fill(null);
    loads[27]={cpu:80,memory:null,cpuCount:1,memoryCount:0};
    loads[26]={cpu:10,memory:90,cpuCount:1,memoryCount:2};
    if(mode!=='empty')loads[25]={cpu:20,memory:null,cpuCount:1,memoryCount:0};
    loads[23]={cpu:74,memory:89,cpuCount:1,memoryCount:1};
    const backups=Array.from({length:28},(_,i)=>({ok:0,failed:i===27?1:0,bytes:0}));
    return {projects:[project],backupWindow:{[id]:backups},loadWindow:{[id]:loads}};
  };
}

const partialLabel = /partial|one (?:metric|reading) missing/i;
const panelText = () => evaluate('document.querySelector(".server-backups").innerText.replace(/\\s+/g," ")');

async function timeline(width) {
  const panel = await panelText();
  assert.match(panel,/7 days/i);
  assert.match(panel,/6\s*h/i);
  assert.match(panel,/CPU.{0,24}75%|75%\s*CPU/i);
  assert.match(panel,/memory.{0,24}90%|90%\s*memory/i);
  assert.match(panel,/sampl/i);
  assert.match(panel,/spikes|missed|between readings/i);
  assert.match(panel,partialLabel);
  assert.ok(await evaluate(`['Backups','Load'].every(label=>
    [...document.querySelectorAll('.server-backups *')].some(el=>el.getClientRects().length && el.innerText?.trim()===label))`));

  const strip = await evaluate(`(() => {
    const inspector=document.querySelector('.server-backups .run-inspector');
    const inputs=inspector.querySelectorAll('input');
    const tracks=['.runs','.load-track'].map(selector=>Array.from(inspector.querySelectorAll(selector+' > span'),el=>{
      const rect=el.getBoundingClientRect();
      return {center:rect.left+rect.width/2,visible:rect.width>0 && rect.height>0,load:el.dataset.load,partial:el.dataset.partial};
    }));
    return {tracks,controls:inputs.length,label:inputs[0].getAttribute('aria-label'),type:inputs[0].type};
  })()`);
  assert.equal(strip.controls,1);
  assert.equal(strip.type,'range');
  assert.match(strip.label,/backup.*load/i);
  const [runs,load]=strip.tracks;
  assert.equal(runs.length,28);
  assert.equal(load.length,28);
  assert.ok(runs.every((cell,i)=>cell.visible && load[i].visible && Math.abs(cell.center-load[i].center)<1),
    'Each backup and load pair must line up at '+width+'px');
  assert.deepEqual(load.map(cell=>cell.load),runs.map(cell=>cell.load));
  assert.deepEqual(load.slice(-5).map(cell=>[cell.load,cell.partial]),[
    ['below','false'],['unknown','false'],['partial','true'],['high','false'],['high','true'],
  ]);

  const selected = async index => {
    await waitFor(`document.querySelector('.server-backups input[aria-valuetext]').valueAsNumber===${index}
      && document.querySelector('.server-backups .strip-value')`);
    assert.deepEqual(await evaluate(`['.runs','.load-track'].map(selector=>
      [...document.querySelectorAll('.server-backups '+selector+' > span')].flatMap((cell,i)=>
        cell.dataset.active==='true'?[i]:[]))`),[[index],[index]]);
    assert.ok(await fits(),'Selected interval exceeds '+width+'px');
  };
  await evaluate('document.querySelector(".server-backups .run-inspector input").focus()');
  const spoken = () => evaluate('document.activeElement.getAttribute("aria-valuetext")');
  await selected(27);
  assert.match(await spoken(),/1 failed.*Heavy load.*CPU peak 80%.*Memory unavailable/);
  assert.ok(await evaluate('document.querySelector(".runs .failure[data-load=high]")!==null'));
  await press('ArrowLeft');
  await selected(26);
  assert.match(await spoken(),/No backup reports.*Heavy load.*Memory peak 90%/);
  await press('ArrowLeft');
  await selected(25);
  assert.match(await spoken(),/No high readings.*Memory unavailable/);
  await press('ArrowLeft');
  await selected(24);
  assert.match(await spoken(),/Load unavailable/);
  await press('Home');
  await selected(0);
  assert.match(await spoken(),/No backup reports.*Load unavailable/);
  await press('End');
  await selected(27);
  assert.match(await spoken(),/1 failed.*Heavy load/);
  await browser.hover('.server-backups .load-track > span:nth-child(24)',.5);
  await selected(23);
  assert.match(await spoken(),/No high readings.*CPU peak 74%.*Memory peak 89%/);
  await browser.hover('.server-backups .runs > span:last-child',.5);
  await selected(27);
  assert.match(await evaluate('document.querySelector(".server-backups .strip-value").innerText'),/1 failed.*Heavy load.*Memory unavailable/s);
  await press('Escape');
  await waitFor('!document.querySelector(".server-backups .strip-value")');
  if(width<=393){
    // A native range thumb with its default width can snap the second or
    // penultimate column to a neighboring interval on phones.
    for(const index of [1,26,0,27]){
      const track=index%2?".load-track":".runs";
      await browser.tap(".server-timeline "+track+" > span:nth-child("+(index+1)+")");
      await selected(index);
    }
  }
}

async function containers(width) {
  await resize(width,900);
  await setDashboard(inventoryFixture('ok'));
  await goto('/?server='+width+'#Projects/fixture');
  await waitFor('document.querySelector(".docker-report tbody")');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.docker-report tbody tr'),r=>
    Array.from(r.cells,cell=>cell.textContent)).slice(0,2)`), [['web','running','unhealthy'],['batch','exited','Not reported']]);
  assert.match(await evaluate('document.querySelector(".docker-report").innerText'),/Partial list/);
  assert.ok(await fits());
  if(process.env.ALIGATOR_SCREENSHOTS==='1')await browser.screenshot('.local/docker-'+width+'.png',true);
  await timeline(width);
  for(const [mode,text] of [['old','Stale inventory'],['empty','zero containers'],['unsupported','unsupported'],['stale','Inventory is stale'],['error','could not read']]){
    await setDashboard(inventoryFixture(mode));
    await click('Refresh reports');
    await waitFor('document.querySelector(".docker-report")?.innerText.includes('+JSON.stringify(text)+')');
    if(mode!=='old')assert.equal(await evaluate('document.querySelectorAll(".docker-report tr").length'),0);
    if(mode==='empty')assert.match(await panelText(),partialLabel,'A high CPU peak with missing memory still needs a partial legend');
    assert.ok(await fits(),mode+' exceeds '+width);
  }
}

async function navigation(width){
  await resize(width,890);
  await setDashboard('passthrough');
  await goto('/?navigation='+width+'#Projects');
  await waitFor('document.querySelector(".project-head")');
  assert.equal(await evaluate('document.querySelectorAll(".runs .success[data-load=high]").length'),1);
  assert.equal(await evaluate('document.querySelectorAll(".runs [data-load=unknown]").length'),72);
  await evaluate('document.querySelector(".project-card:last-child .project-head").focus()');
  await press('Enter');
  await waitFor('location.hash === "#Projects/sample-2" && document.activeElement.matches(".server-title h1")');
  assert.ok(await fits());
  assert.match(await evaluate('document.querySelector(".docker-report").innerText'),/No Docker inventory reported/);
  assert.match(await evaluate('document.querySelector(".server-checks").innerText'),/Container probe/);
  assert.match(await panelText(),/demo.{0,35}24\s*h/i);
  await evaluate('history.back()');
  await waitFor('location.hash === "#Projects" && document.activeElement.matches(".project-head")');
  await evaluate('history.forward()');
  await waitFor('document.querySelector(".server-title h1")?.innerText==="Relay"');
  await click('Projects','.server-title');
  await waitFor('document.querySelector(".project-head")');
  await browser.clickPoint(await browser.hover('.project-card .project-result',.5));
  await waitFor('location.hash==="#Projects/sample-0" && document.querySelector(".server-page")');
  await click('Monitoring','.server-head');
  await waitFor('location.hash==="#Monitoring/sample-0" && document.querySelector(".host-head")');
  await click('prod-eu-01','.host-head');
  await waitFor('document.querySelector(".server-page")');
  await click('History','.server-page');
  await waitFor('location.hash==="#Backups/sample-0" && document.querySelector("tbody")');
  await goto('/#Projects/unknown');
  await waitFor('document.querySelector(".empty")?.innerText.includes("Server unavailable")');
}

try {
  for(const width of [1440,393,320]){
    await browser.reduceMotion(width===320);
    await navigation(width);
    await containers(width);
  }
  console.log('Server pages passed keyboard and history navigation, load and backup combinations, missing readings and Docker states at 1440, 393 and 320 px.');
} finally {
  await browser.close();
}
