import {ListBox} from "@heroui/react/list-box";
import {useState} from "react";
import {day, recoveryState, serverState, storageSummary, type Dashboard} from "../lib/model";
import {binCount, binMs} from "../lib/window";
import {Button, Filters, Hint, Icon, Metric, Panel, SelectProject, Time, Usage, bytes, since, useBinInspector, useWorkspace} from "./shared";
import {StatIcon} from "./stat-icon";
import type {IconName} from "./icons";

type Daily = {end:number; ok:number; failed:number; bytes:number};

function dailyReports({now,backupWindow}:Dashboard):Daily[] {
  const perDay=day/binMs;
  const days=Array.from({length:binCount/perDay},(_,i)=>({
    end:now-binCount*binMs+(i+1)*day, ok:0, failed:0, bytes:0,
  }));
  for(const bins of Object.values(backupWindow)) {
    bins.forEach((bin,i)=>{
      const target=days[Math.floor(i/perDay)];
      target.ok+=bin.ok;
      target.failed+=bin.failed;
      target.bytes+=bin.bytes;
    });
  }
  return days;
}

function SuccessRate({days}:{days:Daily[]}) {
  const {go}=useWorkspace();
  const ok=days.reduce((n,d)=>n+d.ok,0);
  const failed=days.reduce((n,d)=>n+d.failed,0);
  const total=ok+failed;
  const pct=total?100*ok/total:0;
  const share=(n:number)=>!total?"—":n>0&&n/total<.001?"<0.1%":
    n<total&&n/total>.999?">99.9%":Number((100*n/total).toFixed(1))+"%";
  const value=share(ok);
  const arc="M10 80A70 70 0 0 1 150 80";
  return <Panel className="success-rate" title="Success Rate" icon="shield">
    <Hint label={total?<span className="rate-breakdown">
      <span>{ok} of {total} passed · {value}</span>
      <span>{failed} of {total} failed · {share(failed)}</span>
    </span>:"No backup reports in 7 days"}>
    <Button className="score" aria-label="View all backup history" aria-describedby="score-legend" onPress={()=>go("Backups")}>
      <span className="gauge">
        <svg viewBox="0 0 160 81" aria-hidden="true">
          <defs>
            <linearGradient id="rate" gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="158" y2="0">
              <stop offset="0" stopColor="var(--pass-tint)"/>
              <stop offset="1" stopColor="var(--mint)"/>
            </linearGradient>
            <mask id="rate-sweep" maskUnits="userSpaceOnUse" x="0" y="0" width="160" height="81">
              <path d={arc} pathLength="100" stroke="white" strokeWidth="20" strokeDasharray="100"/>
            </mask>
          </defs>
          <path d={arc} stroke="var(--track)"/>
          {total>0&&<g mask="url(#rate-sweep)">
            {ok>0&&<path d={arc} pathLength="100" stroke="url(#rate)" strokeDasharray={pct+" 100"}/>}
            {failed>0&&<path d={arc} pathLength="100" stroke="var(--red)" strokeDasharray={"0 "+pct+" "+(100-pct)+" 100"}/>}
          </g>}
        </svg>
        <b><Metric>{value}</Metric></b>
      </span>
      <span className="score-legend" id="score-legend">
        <span className="sr-only">{value} success rate</span>
        <span><i className="outcome passed"/><b>{ok}</b> passed</span>
        <span><i className="outcome failed"/><b>{failed}</b> failed</span>
        <small>{total ? (total===1?"1 run":total+" runs")+" · 7 days" : "No reports in 7 days"}</small>
      </span>
    </Button>
    </Hint>
  </Panel>;
}

const dateLabel = (at:number)=>new Date(at).toLocaleString("en",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});

// Columns and source volume share the same rolling, 24-hour intervals.
function Timeline({days,volume=false}:{days:Daily[]; volume?:boolean}) {
  const {index,show,inspector}=useBinInspector(days.length,volume);
  const d=days[index];
  const title=volume?"Successful source bytes":"Backup results";
  const range=dateLabel(d.end-day)+" – "+dateLabel(d.end);
  const result=!d.ok&&!d.failed?"No reports":volume?
    (d.ok?bytes(d.bytes)+" backed up":"No successful backups"):d.ok+" passed · "+d.failed+" failed";
  const hasData=days.some(d=>volume?d.ok:d.ok+d.failed);
  if(!hasData)return <p className="no-samples">{volume?"No successful backups in 7 days.":"No backup reports in 7 days."}</p>;
  const peak=Math.max(...days.map(d=>d.bytes),1);
  return <div className={"timeline "+(volume?"volume-plot":"result-plot")} data-tip-above={volume&&d.bytes<peak/2}>
    {!volume&&<div className="scale">{[100,75,50,25,0].map(n=><span key={n}>{n}%</span>)}</div>}
    <div className="days">
      {volume&&<VolumeLine days={days} active={show?index:-1} max={peak}/>}
      {days.map(({end,ok,failed},i)=><div key={i} className="day" data-current={show&&index===i}>
        {!volume&&(ok+failed?
          <span className="stack"><i style={{height:100*failed/(ok+failed)+"%"}}/></span>:
          <span className="gap-mark">—</span>)}
        <small>{new Date(end).toLocaleDateString("en",{weekday:"short"})}</small>
      </div>)}
      {inspector(title+", seven 24-hour intervals ending on the day shown, oldest first",range,result)}
    </div>
  </div>;
}

function VolumeLine({days,active,max}:{days:Daily[];active:number;max:number}) {
  const coordinates=days.map((d,i)=>({x:i*100,y:98-85*d.bytes/max,known:d.ok>0}));
  return <><svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="area" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100">
        <stop stopColor="#6366ff" stopOpacity=".35"/><stop offset="1" stopColor="#6366ff" stopOpacity="0"/>
      </linearGradient>
    </defs>
    {coordinates.map(({x,y,known},i)=>{
      if(!known)return null;
      const prev=coordinates[i-1];
      if(!prev?.known)return coordinates[i+1]?.known?null:
        <path key={i} d={"M"+x+" "+y+"h.1"} stroke="var(--plot)" strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>;
      // Flatten local extrema and gaps so the curve never exceeds reported values.
      const tangent=(j:number)=>{
        const a=coordinates[j-1], b=coordinates[j], c=coordinates[j+1];
        if(!a?.known||!c?.known)return 0;
        const left=b.y-a.y, right=c.y-b.y;
        return left*right>0?2*left*right/(left+right):0;
      };
      const curve="M"+prev.x+" "+prev.y+"C"+(prev.x+33)+" "+(prev.y+tangent(i-1)/3)
        +" "+(x-33)+" "+(y-tangent(i)/3)+" "+x+" "+y;
      return <g key={i}>
        <path d={curve+"V100H"+prev.x+"Z"} fill="url(#area)" />
        <path d={curve} stroke="var(--plot)" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      </g>;
    })}
  </svg>
    {coordinates[active]?.known&&<span className="sample-dot" aria-hidden="true" style={{
      left:100*active/(days.length-1)+"%",top:"calc(var(--graph-height) * "+coordinates[active].y/100.0+")",
    }}/>}
  </>;
}

function SystemStatus(){
  const {data,go}=useWorkspace();
  const [id,setId]=useState("");
  const p=data.projects.find(p=>p.id===id)??data.projects[0];
  const state=serverState(p,data.now);
  const available=state==="Online"||state==="Degraded";
  return <Panel className="system-status" title="System Status" icon="pulse"
    tools={<SelectProject label="System status project" id={p.id} onChange={setId}/>}>
    {available&&p.heartbeat?(["cpu","memory","disk"] as const).map((metric,i)=>{
      const value=p.heartbeat![metric];
      const label=["CPU","Memory","Disk"][i];
      return <Hint key={metric} label={label+" · "+p.host}>
        <Button className="system-line" data-symbol={metric} onPress={()=>go("Monitoring",p.id)} aria-label={"Monitor "+label+" on "+p.host+", "+(value==null?"no data":Math.round(value)+"%")}>
          <StatIcon name={metric} size={19}/><span>{label}</span>{value==null?<span>No data</span>:<>
            <Usage label={label} value={value}/><span><Metric>{Math.round(value)+"%"}</Metric></span>
          </>}
        </Button>
      </Hint>;
    }):<p className="no-samples">{state} · No current resource readings</p>}
  </Panel>;
}

function Inventory(){
  const {data:{projects,now},go}=useWorkspace();
  const [filter,setFilter]=useState("Sources");
  const reporting=projects.filter(p=>["Online","Degraded"].includes(serverState(p,now)));
  const containers=reporting.flatMap(p=>p.heartbeat!.checks.filter(c=>c.kind==="container"));
  const tested=projects.filter(p=>recoveryState(p)==="Restore tested").length;
  const items=[
    {label:"Projects",icon:"computer",count:projects.length,action:()=>go("Projects")},
    {label:"Servers reporting",icon:"server",count:reporting.length,action:()=>go("Monitoring")},
    {label:"Container checks up",icon:"box",count:containers.length?containers.filter(c=>c.state==="up").length+" / "+containers.length:"—",action:()=>go("Monitoring")},
    {label:"Restore tested",icon:"restore",count:tested+" / "+projects.length,action:()=>go("Backups","restores")},
  ] as const;
  return <Panel title="Inventory" icon="project" className="inventory-panel"
    tools={<Filters label="Inventory" value={filter} items={["Sources","Storage"]} onChange={setFilter}/>}>
    {filter==="Sources"?<div className="matrix">
      {items.map(({icon,label,count,action})=><Button key={label} onPress={action}>
        <span><StatIcon name={icon} size={25}/><Metric>{count}</Metric></span>{label}
      </Button>)}
    </div>:<div className="mini-list">
      {projects.slice(0,4).map(p=><Button key={p.id} onPress={()=>go("Projects",p.id)}>
        <StatIcon name="disk" size={20}/><span>{p.name}</span><b>{bytes(p.inventory?.retainedBytes)}</b>
      </Button>)}
      <Button className="link-button" onPress={()=>go("Storage")}>All storage <Icon name="arrow" size={15}/></Button>
    </div>}
  </Panel>;
}

function StorageUsage({days}:{days:Daily[]}){
  const {data:{projects},go}=useWorkspace();
  const {total,count,largest,reporting,counted}=storageSummary(projects);
  const coverage=(n:number)=>n===projects.length?"":" · "+n+"/"+projects.length;
  return <Panel title="Storage Usage" icon="disk" className="storage-usage"
    tools={<Button className="icon-only" aria-label="View storage by project" onPress={()=>go("Storage")}><Icon name="external" size={17}/></Button>}>
    {!largest&&!counted?<p className="no-samples">No storage inventory reported.</p>:<div className="usage-list">
      <p><span><StatIcon name="disk" size={18}/>Reported size{coverage(reporting)}</span> <b>{reporting?bytes(total):"Unknown"}</b></p>
      <p><span><StatIcon name="folder" size={18}/>Retained snapshots{coverage(counted)}</span> <b>{count??"Unknown"}</b></p>
      {largest&&<p><span><StatIcon name="computer" size={18}/>Largest project</span> <Button onPress={()=>go("Backups",largest.id)}>{largest.name} · {bytes(largest.inventory?.retainedBytes)}</Button></p>}
    </div>}
    <div className="volume-title"><span>Daily backup volume</span>
      <Hint label="Successful source bytes over the last 7 days, before encryption and retention">
        <Button onPress={()=>go("Backups")}>{days.some(d=>d.ok)?bytes(days.reduce((n,d)=>n+d.bytes,0))+" · 7 days":"No data"}</Button>
      </Hint>
    </div>
    <Timeline days={days} volume/>
  </Panel>;
}

type FeedEvent = {
  key:string; at:number; name:string; title:string;
  type:"Success"|"Failure"|"Warning";
  icon:IconName;
  action:()=>void;
};

function Events(){
  const {data,open,go}=useWorkspace();
  const [filter,setFilter]=useState("All");
  const projectNames=new Map(data.projects.map(p=>[p.id,p.name]));
  const jobs=data.events.map<FeedEvent>(job=>({
    key:"job/"+job.projectId+"/"+job.id, at:job.at, name:projectNames.get(job.projectId)??"Unknown project",
    icon:job.status==="failure"?"failed":job.type,
    type:job.status==="failure"?"Failure":"Success",
    title:job.type==="backup"?(job.status==="failure"?"Backup failed for":"Successfully backed up"):
      job.status==="failure"?"Restore test failed for":"Restore test passed for",
    action:()=>open({kind:"job",job}),
  }));
  const incidents=data.alerts.filter(a=>!["backup","restore"].includes(a.reason)).map<FeedEvent>(a=>{
    const warning=a.reason==="disk"||a.reason==="overdue";
    return {
      key:"alert/"+a.id, at:a.opened, name:projectNames.get(a.projectId)??"Unknown project",
      title:a.title+(a.resolved?" (resolved)":"")+" ·", type:warning?"Warning":"Failure",
      icon:warning?"warning":"failed",
      action:()=>go("Alerts",a.resolved?"resolved":undefined),
    };
  });
  const events=jobs.concat(incidents).sort((a,b)=>b.at-a.at).filter(e=>filter==="All"||e.type===filter);
  return <Panel title="Backup Events" icon="logs" className="feed">
    <Filters label="Event type" items={["All","Success","Warning","Failure"]} value={filter} onChange={setFilter}/>
    <ListBox className="event-list" aria-label="Recent reports and alerts" key={filter} items={events}
      selectionMode="none" renderEmptyState={()=><p className="no-samples">No matching events in recent reports.</p>}>
      {e=><ListBox.Item className="event" id={e.key} textValue={e.title+" "+e.name} onAction={e.action}
        aria-label={e.type+", "+e.title+" "+e.name+", "+since(e.at,data.now)}>
        <span className={"event-icon "+e.type.toLowerCase()}><Icon name={e.icon} size={e.icon==="backup"?21:19}/></span>
        <span>{e.title} <b>{e.name}</b>{" "}<Time at={e.at}/></span>
      </ListBox.Item>}
    </ListBox>
  </Panel>;
}

export function DashboardView() {
  const {data}=useWorkspace();
  const days=dailyReports(data);
  return <div className="dashboard">
    <div className="dashboard-column">
      <SuccessRate days={days}/>
      <Panel title="Weekly Backup Stats" icon="trend" className="weekly">
        {days.some(d=>d.ok+d.failed>0)&&<div className="weekly-key">
          <span><i className="outcome passed"/>Passed</span>
          <span><i className="outcome failed"/>Failed</span>
          <span>— No reports</span>
        </div>}
        <Timeline days={days}/>
      </Panel>
      <SystemStatus/>
    </div>
    <div className="dashboard-column">
      <Inventory/>
      <StorageUsage days={days}/>
    </div>
    <Events/>
  </div>;
}
