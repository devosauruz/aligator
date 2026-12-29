import { defaults, storedPreferences, validPreferences, type InstanceSettings } from "./settings";
import { day, hour, problems, isServerColor, type ServerColor, type VaultCapacity, type NetworkInventory, type Alert, type Dashboard, type History, type Project, type Sample } from "./model";
import { backupWindow, sampleBins, sampleLoadWindow } from "./window";

const fixtures = [
  {name:"Atlas API", host:"prod-eu-01", minutes:12, size:24.6, cpu:34, memory:52, disk:62},
  {name:"Orbit Web", host:"web-us-02", minutes:38, size:15.8, cpu:22, memory:41, disk:38},
  {name:"Relay", host:"jobs-eu-03", minutes:62, size:8.2, cpu:47, memory:71, disk:92},
];

// Documentation addresses only. No connection to an example host or provider.
const exampleNetwork:NetworkInventory = {
  platform:"linux",arch:"x64",addresses:["192.0.2.28","2001:db8::28"],truncated:false,
  listeners:[
    {protocol:"tcp",address:"0.0.0.0",port:443},
    {protocol:"tcp",address:"127.0.0.1",port:8080},
    {protocol:"udp",address:"::",port:5353},
  ],
};
const exampleCapacity:(VaultCapacity|undefined)[] = [
  {scope:"drive",totalBytes:100e9,availableBytes:36.4e9},
  undefined,
  {scope:"filesystem",totalBytes:256e9,availableBytes:87e9},
];

const colorKey=(id:string)=>"aligator.demo.color.v1."+id;
function loadDemoColor(id:string){
  try {
    const color=localStorage.getItem(colorKey(id));
    return isServerColor(color)?color:null;
  } catch {return null;}
}

export function saveDemoColor(id:string,color:ServerColor|null){
  try {
    if(color===null)localStorage.removeItem(colorKey(id));
    else localStorage.setItem(colorKey(id),color);
  } catch {throw new Error("This browser blocked storage. The color could not be saved.");}
}

const preferenceKey = "aligator.demo.settings.v1";

function loadDemoSettings():InstanceSettings {
  try {
    const value=JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
    const values=storedPreferences(value?.values);
    if (Number.isSafeInteger(value?.revision) && values) return {revision:value.revision,values};
  } catch { /* Storage may be disabled. The fixtures work without it. */ }
  return {revision:0,values:defaults};
}

export function saveDemoSettings(edit:InstanceSettings) {
  if (!validPreferences(edit.values)) throw new Error("Check the settings and allowed ranges.");
  if (edit.revision!==loadDemoSettings().revision) throw new Error("Demo settings changed in another tab. Reload before saving.");
  try {
    localStorage.setItem(preferenceKey,JSON.stringify({...edit,revision:edit.revision+1}));
  } catch {
    throw new Error("This browser blocked storage. Demo settings could not be saved.");
  }
}

export function demo(now: number): Dashboard {
  const settings=loadDemoSettings();
  const events: History[] = [];
  const alerts: Alert[] = [];
  const projects = fixtures.map(({name,host,minutes,size,cpu,memory,disk},i): Project => {
    const id = "sample-"+i;
    const last = now-minutes*60_000;
    const backup = (n:number): History => {
      const at = last - n * 6 * hour;
      const failed = (i===2 && n===0) || (i===1 && n===15);
      return {
        id:id+"-"+n,projectId:id,at,snapshot:"run-"+(1000-n)+"-"+id,type:"backup",
        status:failed?"failure":"success", error:failed?"transfer":undefined,
        bytes:failed?0:Math.round((size+n/30)*1e9/14),durationMs:53000+i*14500,
        retainedBytes:failed?undefined:Math.round(size*1e9),retainedCount:failed?undefined:14,
      };
    };
    const runs = Array.from({length:28},(_,n)=>backup(n));
    events.push(...runs);
    const success = runs.find(j=>j.status==="success")!;
    const tested = i!==2 ? success : runs[5];
    const restore = {...tested, id:"drill-"+id, type:"restore" as const, at:tested.at+300000,durationMs:38000};
    events.push(restore);
    success.capacity=exampleCapacity[i];
    const project: Project = {
      id, name, host, color:loadDemoColor(id), created:now-30*day, heartbeatSeconds:300, backupHours:8,
      heartbeat:{id,at:now-18000-i*38000,type:"heartbeat",cpu,memory,disk,uptimeSeconds:1958700-i*532100,
        network:i===2?exampleNetwork:undefined,
        checks:[
          {name:"Public endpoint",kind:"http",state:"up",latencyMs:42+i*23},
          {name:["API","Web","Queue"][i],kind:"container",state:"up"},
          {name:"Reverse proxy",kind:"service",state:"up"},
        ]},
      backup:runs[0],success,inventory:success,restore,verification:i===2?null:restore,
    };
    for (const problem of problems(project,now,settings.values.diskPercent)) alerts.push({...problem,id:id+"/"+problem.reason,projectId:id,
      opened:problem.reason==="disk"?now-148*60000:last,resolved:null,acknowledged:null});
    return project;
  });
  alerts.push({id:"past",projectId:projects[1].id,reason:"backup",title:"Backup failed",
    detail:"Check the storage connection, quota and upload limits.",opened:projects[1].backup!.at-90*hour,
    resolved:projects[1].backup!.at-84*hour,acknowledged:null});
  return {email:"",settings,webhook:"missing",pending:[],now,projects,notifications:false,backupWindow:backupWindow(projects,sampleBins(events,now)),
    loadWindow:sampleLoadWindow(projects,now,settings.values.sampleHours,demoSamples),
    events:events.sort((a,b)=>b.at-a.at),alerts:alerts.sort((a,b)=>b.opened-a.opened)};
}

export function refreshDemo(current:Dashboard,now:number):Dashboard {
  const next=demo(now);
  const acknowledged=new Map(current.alerts.map(a=>[a.id,a.acknowledged]));
  return {...next,alerts:next.alerts.map(a=>({...a,acknowledged:acknowledged.get(a.id)??null}))};
}

export function demoSamples(project: Project): Sample[] {
  const h = project.heartbeat!;
  return Array.from({length:288},(_,i)=>{
    if(i===287)return {at:h.at,cpu:h.cpu,memory:h.memory,disk:h.disk};
    const phase=i+(h.cpu ?? 0);
    return {
      at: h.at - (287-i)*300000,
      cpu:Math.round(h.cpu!+9*Math.sin(phase*.13)+6*Math.cos(phase*.71)+15*Math.pow(Math.cos(phase*.41),8)),
      memory:Math.round(h.memory!+5*Math.sin(phase*.08)+2*Math.sin(phase*.85)),
      disk:h.disk,
    };
  });
}
