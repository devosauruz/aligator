import {useEffect,useRef,useState} from "react";
import {type Availability,type Sample,type Project,hour,serverState} from "../lib/model";
import {request} from "../lib/api";
import {demoSamples} from "../lib/demo";
import {Filters,Icon,Metric,Button,Card,Heading,Time,Empty,SelectProject,ChoiceSelect,Badge,uptime,useWorkspace} from "./shared";
import {Stat} from "./stats";
import {ProjectMark} from "./icons";

const percent=(value?:number|null)=>value==null?"No data":Number(value.toFixed(1))+"%";
const stamp=(at:number)=>new Date(at).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"});
const readingDate=new Intl.DateTimeFormat("en",{month:"short",day:"numeric"});
const readingTime=new Intl.DateTimeFormat("en-GB",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
const timestamp=new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"long"});
const pageSize=10;

function Reading({value}:{value:number|null}){
  return value===null
    ? <td className="missing-reading"><span aria-hidden="true">—</span><span className="sr-only">No data</span></td>
    : <td><Metric>{value.toFixed(1)+"%"}</Metric></td>;
}

function Readings({points}:{points:Sample[]}){
  const [requestedPage,setPage]=useState(0);
  const pageSelect=useRef<HTMLButtonElement>(null);
  const total=points.length;
  const pages=Math.ceil(total/pageSize);
  const page=Math.min(requestedPage,pages-1);
  const first=page*pageSize;
  const end=Math.min(first+pageSize,total);
  // Samples arrive in chart order. Only copy the page being displayed.
  const rows=points.slice(total-end,total-first).reverse();
  function step(next:number){
    // Keep keyboard focus in the pager when the pressed button becomes disabled.
    if(next===0||next===pages-1)pageSelect.current?.focus({preventScroll:true});
    setPage(next);
  }
  return <details className="readings-panel">
    <summary><Icon name="next" size={16}/>Readings table <span className="readings-range" aria-live="polite" aria-atomic="true">{first+1}–{end} of {total}</span></summary>
    <div className="readings">
      <div className="readings-toolbar">
        <small>Newest first</small>
        {pages>1&&<div className="readings-pager" role="group" aria-label="Reading pages" aria-controls="resource-readings">
          <Button className="secondary" aria-label="Previous" aria-controls="resource-readings" isDisabled={page===0}
            onPress={()=>step(page-1)}><Icon name="next" size={16}/><span>Previous</span></Button>
          <div className="page-number">Page
            <ChoiceSelect compact triggerRef={pageSelect} label="Page number" value={String(page)}
              options={Array.from({length:pages},(_,i)=>({id:String(i),name:String(i+1)}))}
              onChange={key=>setPage(Number(key))}/>
            of {pages}
          </div>
          <Button className="secondary" aria-label="Next" aria-controls="resource-readings" isDisabled={page===pages-1}
            onPress={()=>step(page+1)}><span>Next</span><Icon name="next" size={16}/></Button>
        </div>}
      </div>
      <table id="resource-readings" aria-label="Resource readings, newest first">
        <thead><tr>
          <th scope="col" aria-sort="descending">Local time<span aria-hidden="true"> ↓</span></th>
          <th scope="col">CPU</th><th scope="col">Memory</th><th scope="col">Disk</th>
        </tr></thead>
        <tbody>{rows.map((s,i)=><tr key={first+i}>
          <td><time dateTime={new Date(s.at).toISOString()} title={timestamp.format(s.at)}>
            <span className="readings-date">{readingDate.format(s.at)}</span>{" "}<Metric>{readingTime.format(s.at)}</Metric>
          </time></td>
          <Reading value={s.cpu}/><Reading value={s.memory}/><Reading value={s.disk}/>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

function Plot({samples,now,hours,gap}:{samples:Sample[];now:number;hours:number;gap:number}){
  const start=now-hours*hour;
  const points=samples.filter(s=>s.at>=start&&s.at<=now+60000);
  if(!points.length)return <p className="note">No readings for this period.</p>;
  return <>
    {points.every(s=>s.cpu===null&&s.memory===null)
      ? <p className="note">No CPU or memory readings for this period.</p>
      : <Chart points={points} now={now} hours={hours} gap={gap}/>}
    <Readings points={points}/>
  </>;
}

function Chart({points,now,hours,gap}:{points:Sample[];now:number;hours:number;gap:number}){
  const [cursor,setCursor]=useState<number|null>(null);
  const start=now-hours*hour;
  const x=(at:number)=>Math.min(1,(at-start)/(hours*hour));
  const position=Math.min(cursor??points.length-1,points.length-1);
  const current=points[position];
  const date=readingDate.format(current.at)+", "+readingTime.format(current.at);
  const description=date+". CPU "+percent(current.cpu)+", memory "+percent(current.memory);
  const hasGap=now-points.at(-1)!.at>gap||points[0].at-start>gap||
    points.some((s,i)=>s.cpu===null||s.memory===null||(i>0&&s.at-points[i-1].at>gap));
  function line(key:"cpu"|"memory"){
    let previous=0;
    return points.map(s=>{
      if(s[key]===null){previous=0;return "";}
      const operation=s.at-previous>gap?"M":"L";
      previous=s.at;
      return operation+(x(s.at)*900).toFixed(2)+" "+(200-2*s[key]).toFixed(1)+"h0.01";
    }).join(" ");
  }

  return <figure>
    <figcaption><strong>{date}</strong>
      <span>CPU <b><Metric>{percent(current.cpu)}</Metric></b></span>
      <span>Memory <b><Metric>{percent(current.memory)}</Metric></b></span>
    </figcaption>
    <div className="chart-area">
      <div className="axis">{[100,75,50,25,0].map(n=><span key={n}>{n}%</span>)}</div>
      <div className="plot">
        <svg width="100%" height="208" viewBox="0 0 900 200" preserveAspectRatio="none" role="img"
          aria-label={points.length+" samples over "+hours+" hours, CPU solid and memory dashed"}>
          {[0,50,100,150,200].map(y=><path key={y} d={"M0 "+y+"h900"} stroke="var(--line)" strokeWidth="1"/>)}
          <path d={line("cpu")} stroke="var(--plot)" strokeLinecap="round" strokeWidth="2.3" vectorEffect="non-scaling-stroke" fill="none"/>
          <path d={line("memory")} stroke="var(--mint)" strokeDasharray="6 4" strokeLinecap="round" strokeWidth="2.1" vectorEffect="non-scaling-stroke" fill="none"/>
        </svg>
        <div className="cursor" style={{left:x(current.at)*100+"%"}}>
          {current.cpu!=null&&<i style={{bottom:current.cpu+"%"}}/>}
          {current.memory!=null&&<i className="memory" style={{bottom:current.memory+"%"}}/>}
        </div>
        <input type="range" min={0} max={points.length-1} value={position} aria-label="Inspect recorded samples"
          aria-valuetext={description} aria-describedby="plot-help"
          onKeyDown={e=>{if(e.key==="Escape")setCursor(null);}}
          onPointerMove={e=>{
            const box=e.currentTarget.getBoundingClientRect();
            const time=start+hours*hour*(e.clientX-box.left)/box.width;
            setCursor(points.reduce((best,s,i)=>Math.abs(time-s.at)<Math.abs(time-points[best].at)?i:best,0));
          }}
          onChange={e=>setCursor(Number(e.target.value))}/>
      </div>
    </div>
    <div className="ticks">{[0,1,2,3,4].map(i=><span key={i}>{stamp(start+i*hours*hour/4)}</span>)}</div>
    <p className="note" id="plot-help">{points.length} samples · Move across the chart or use the arrow keys to inspect readings.
      {hasGap&&" Gaps indicate missing readings."}</p>
  </figure>;
}

type HistoryResult<T> = T[] | null | "error";

function AvailabilityRate({counts}:{counts?:Availability|null|"error"}) {
  if(counts===null)return <small>Loading uptime…</small>;
  if(counts==="error")return <small>Uptime unavailable</small>;
  if(!counts)return <small>No history</small>;
  const total=counts.up+counts.down;
  if(!total)return <small>{counts.unknown} unknown · No known results</small>;
  const rate=Number((100*counts.up/total).toFixed(2))+"%";
  return <span className="uptime-rate">{rate} up <small>{total} known{counts.unknown>0?" · "+counts.unknown+" unknown":""}</small></span>;
}

export function ResourceSummary({p}:{p:Project}){
  const {data}=useWorkspace();
  const h=p.heartbeat;
  const stale=["Stale","Revoked"].includes(serverState(p,data.now));
  const diskWarning=!stale&&h?.disk!=null&&h.disk>=data.settings.values.diskPercent;
  return <dl className="stats resources">
    {(["cpu","memory","disk"] as const).map((name,i)=>{
      const value=h?.[name];
      const warn=name==="disk"&&diskWarning;
      return <Stat key={name} icon={name} label={["CPU","Memory","Disk"][i]}
        value={<Metric>{percent(value)}</Metric>} percent={value??undefined}
        tone={stale||value==null?"muted":warn?"warning":undefined}
        detail={warn?"Alert at "+data.settings.values.diskPercent+"%":undefined}/>;
    })}
    <Stat icon="clock" label="Host uptime" tone={stale||h?.uptimeSeconds==null?"muted":undefined}
      value={<Metric>{uptime(h?.uptimeSeconds)}</Metric>}/>
  </dl>;
}

function Resources({p}:{p:Project}) {
  const {data,sample,refreshKey}=useWorkspace();
  const [hours,setHours]=useState(6);
  const [series,setSeries]=useState<HistoryResult<Sample>>(null);
  const [checks,setChecks]=useState<HistoryResult<Availability>>(null);
  const [retry,setRetry]=useState(0);
  const h=p.heartbeat;
  const state=serverState(p,data.now);
  const stale=state==="Stale"||state==="Revoked";
  const historyWindow=Math.floor(data.now/300000);
  useEffect(()=>{
    let active=true;
    if(!h){
      setSeries(null);
      setChecks(null);
    } else if (sample) {
      setSeries(demoSamples(p));
      setChecks(h.checks.map(({name,kind})=>({name,kind,up:288,down:0,unknown:0})));
    } else {
      const base="v1/projects/"+p.id+"/";
      setSeries(prev=>prev==="error"?null:prev);
      setChecks(prev=>prev==="error"?null:prev);
      request<Sample[]>(base+"samples")
        .then(rows=>{if(active)setSeries(rows);})
        .catch(()=>{if(active)setSeries("error");});
      request<Availability[]>(base+"uptime")
        .then(rows=>{if(active)setChecks(rows);})
        .catch(()=>{if(active)setChecks("error");});
    }
    return ()=>{active=false;};
  },[sample,p.id,Boolean(h),historyWindow,retry,refreshKey]);

  return <>
    {stale&&<div className="banner" role="alert">{p.revoked?"Agent revoked.":"Heartbeat missing."} {h?"These are the last reported values.":"No reports received."} Current health is unknown.</div>}
    <ResourceSummary p={p}/>
    <section><Heading title="Resource usage"><Filters label="Chart period"
      items={["1h","6h","24h"]} value={hours+"h"} onChange={text=>setHours(parseInt(text,10))}/></Heading>
      <Card className="chart">
        {!h?<p className="note">No readings reported.</p>:
          series==="error"?<div role="alert">Could not load samples. <Button className="link-button" onPress={()=>setRetry(retry+1)}>Retry</Button></div>:
          !series?<span role="status">Loading samples…</span>:
          <Plot key={hours} samples={series} hours={hours} now={data.now} gap={p.heartbeatSeconds*1900}/>}
      </Card>
    </section>
    <section><Heading title="Services and containers"><small>Last 24 hours</small></Heading>
      {!!h?.checks.length&&checks==="error"&&<div role="alert">Could not load uptime history. <Button className="link-button" onPress={()=>setRetry(retry+1)}>Retry</Button></div>}
      {h?.checks.length?<Card className="list-card">{h.checks.map(item=>
        <div key={item.name} className="check">
          <Icon name={item.kind==="container"?"box":"pulse"}/>
          <span className="check-name"><strong>{item.name}</strong><small>{item.kind.toUpperCase()}{item.latencyMs!=null?" · "+item.latencyMs+" ms":""}</small></span>
          <AvailabilityRate counts={Array.isArray(checks)?checks.find(c=>c.name===item.name&&c.kind===item.kind):checks}/>
          <Badge text={stale?state:item.state==="up"?"Up":item.state==="down"?"Down":"Unknown"}
            tone={stale?"neutral":item.state==="up"?"green":item.state==="down"?"red":"amber"}/>
        </div>)}</Card>:<Empty title={h?"No checks reported":stale?"No reports received":"Waiting for a report"} icon="pulse">Checks are configured on the agent.</Empty>}
      {!!h?.checks.length&&<p className="note">Uptime is the share of known checks that passed. Missing and unknown results are excluded.</p>}
    </section>
  </>;
}
export function Monitoring({project}:{project:string}) {
  const {data}=useWorkspace();
  const [id,setId]=useState(project);
  const p=id?data.projects.find(p=>p.id===id):data.projects[0];
  if(!p)return <Empty title="Project unavailable" icon="project">
    <Button className="secondary" onPress={()=>setId("")}>Show first project</Button>
  </Empty>;
  const state=serverState(p,data.now);
  return <>
    <div className="host-head">
      <ProjectMark color={p.color}/>
      <SelectProject id={p.id} onChange={setId}/>
      <a className="link-button" href={"#Projects/"+p.id}>{p.host}<Icon name="next" size={16}/></a>
      <Badge text={state} tone={state==="Online"?"green":"amber"}/>
      {p.heartbeat&&<small>Last report · <Time at={p.heartbeat.at}/></small>}
    </div>
    <Resources key={p.id} p={p}/>
  </>;
}
