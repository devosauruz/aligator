// Run only against a disposable local Worker. Never enroll a real agent.
import assert from 'node:assert/strict';
import {launchBrowser,checkReadability} from './browser.mjs';

assert.equal(process.env.PORT,'3210');
const probe=await fetch('http://127.0.0.1:3210/api/v1/dashboard',{redirect:'error'});
assert.equal(probe.headers.get('x-aligator-disposable'),'1');
assert.equal(probe.status,401);
await probe.body?.cancel();

const browser=await launchBrowser({port:3210});
const {resize,goto,waitFor,evaluate,press,click}=browser;
const text=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').innerText');
const fits=()=>evaluate(`[document.documentElement,...document.querySelectorAll(
  ".inventory,.network-grid,.network-report,table,.color-palette,dialog[open],.server-head,.project-card"
)].every(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)`);
async function choose(from,to,keys){
  await click('Server color, '+from);
  await waitFor('document.querySelector(".color-palette")');
  assert.ok(await fits());
  await press('Tab');
  await waitFor('document.activeElement.matches(".color-palette input:checked")');
  for(const key of keys)await press(key);
  assert.equal(await evaluate('document.activeElement.value'),to);
  await press('Tab');
  await press('Tab');
  await waitFor('document.activeElement.innerText==="Save color"');
  await press('Enter');
  await waitFor('!document.querySelector("dialog[open]")');
  await waitFor('document.activeElement.matches(".color-trigger")');
  assert.equal(await evaluate('document.querySelector(".server-head .project-mark").dataset.serverColor??"default"'),to);
}

async function demo(width){
  await resize(width,840);
  await goto('/?storage='+width+'#Storage');
  await waitFor('document.querySelector(".inventory")');
  assert.match(await text('.heading'),/Demo fixtures/);
  assert.match(await text('.inventory'),/24.6 GB.*Google Drive.*100 GB.*36.4 GB/s);
  assert.match(await text('.inventory:nth-child(3)'),/15.8 GB.*Unavailable/s);
  assert.match(await text('.inventory:last-child'),/8.2 GB.*Filesystem.*256 GB.*87 GB/s);
  assert.doesNotMatch(await text('.storage-summary'),/356 GB/);
  await checkReadability(browser,['.inventory .volume small','.inventory>span:nth-child(4)','.inventory>span:nth-child(5)']);
  assert.ok(await fits());
  await goto('/#Projects/sample-2');
  await waitFor('document.querySelector(".network-report tbody")');
  assert.match(await text('.network-report'),/Demo fixture.*192\.0\.2\.28.*2001:db8::28/s);
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".network-report tbody tr"), r=>r.cells[2].innerText)'),
    ['Unknown','Unknown','Unknown']);
  await checkReadability(browser,['.network-report th','.network-report td','.network-report small']);
  assert.ok(await fits());
  await choose('Default','Sky',['ArrowRight','ArrowRight']);
  await goto('/?persist='+width+'#Projects');
  await waitFor('document.querySelector(".project-card:last-child [data-server-color=Sky]")');
  assert.equal(await evaluate('document.querySelectorAll(".project-card [data-server-color]").length'),1);
  assert.ok(await fits());
  await goto('/#Monitoring/sample-2');
  await waitFor('document.querySelector(".host-head [data-server-color=Sky]")');
  await goto('/#Projects/sample-2');
  await choose('Sky','default',['ArrowLeft','ArrowLeft']);
  await goto('/#Projects/sample-1');
  await waitFor('document.querySelector(".network-report")?.innerText.includes("unavailable")');
}

async function authorizeFixture(){
  await resize(1440,930);
  await goto('/#Settings/instance');
  await click('Open workspace','.settings');
  await waitFor(`document.querySelector('button[aria-label="Sign out"]')`);
}

async function persisted(){
  await authorizeFixture();
  const id=await evaluate(`(async()=>{
    const res=await fetch('/api/v1/projects',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({host:'local',name:'Fixture',fingerprint:'d'.repeat(64),heartbeatSeconds:300,backupHours:24})});
    if(res.status!==201 || res.headers.get('x-aligator-disposable')!=='1')throw Error('Expected disposable project');
    return (await res.json()).id;
  })()`);
  try{
    await goto('/?workspace#Projects/'+id);
    await waitFor('document.querySelector(".color-trigger")');
    await choose('Default','Iris',['ArrowRight']);
    await goto('/?workspace=reload#Projects/'+id);
    await waitFor('document.querySelector(".server-head [data-server-color=Iris]")');
    assert.equal(await evaluate('localStorage.getItem("aligator.demo.color.v1.'+id+'")'),null);
  }finally{
    assert.equal(await evaluate('fetch("/api/v1/projects/'+id+'",{method:"DELETE"}).then(r=>r.status)'),200);
  }
}

async function partial(){
  await resize(320,844);
  const address='2001:db8:1111:ffff:ffff:ffff:ffff:ffff';
  const fixture=network=>now=>({projects:[{id:'fixture',host:'local',name:'Fixture',created:now,heartbeatSeconds:60,backupHours:0,
    heartbeat:{at:now-600000,checks:[],network},backup:null,success:null,restore:null,verification:null,
    inventory:{at:now,retainedBytes:0,capacity:{scope:'drive',totalBytes:null,availableBytes:0}}}]});
  await browser.setDashboard(fixture({platform:'linux',arch:'arm64',addresses:[address],
    listeners:[{address,port:65535,protocol:'tcp'}],truncated:true}));
  await goto('/?partial#Projects/fixture');
  await waitFor('document.querySelector(".network-report tbody")');
  assert.match(await text('.network-report'),/Stale report.*Partial inventory.*Unknown/s);
  assert.ok(await fits());
  for(const [index,report,pattern] of [
    [1,{platform:'linux',arch:'x64',addresses:[],listeners:[],truncated:false},/None reported.*No TCP listeners/s],
    [2,{platform:'darwin',arch:'arm64',addresses:null,listeners:null,truncated:false},/Unavailable.*requires Linux/s],
    [3,null,/inventory unavailable/],
  ]){
    await browser.setDashboard(fixture(report));
    await goto('/?missing='+index+'#Projects/fixture');
    await waitFor('document.querySelector(".network-report")');
    assert.match(await text('.network-report'),pattern);
    assert.match(await text('.network-report'),/External reachability is unknown/);
  }
  await goto('/#Storage');
  await waitFor('document.querySelector(".inventory")');
  assert.match(await text('.inventory'),/Total capacity\s*Unavailable\s*Available\s*0 B/);
}

try{
  await browser.reduceMotion(true);
  for(const width of [1440,393,320])await demo(width);
  await persisted();
  await partial();
  console.log('Capacity, IP and local port states, external unknown, keyboard color selection and persistence passed.');
}finally{await browser.close()}
