import {useState} from "react";
import {recoveryState, storageSummary, type History as Job, type Alert} from "../lib/model";
import {ProjectMark} from "./icons";
import {Stat} from "./stats";
import {request} from "../lib/api";
import {Filters, Heading, SelectProject, Badge, Empty, Icon, Button, Card, Time, bytes, useWorkspace} from "./shared";

export function History({project=""}:{project?:string}) {
  const {data,open,sample}=useWorkspace();
  const [view,target]=project.split("/");
  const [filter,setFilter]=useState(view==="restores"?"restores":"backups");
  const [projectId,setProject]=useState(view==="restores"?target??"":view);
  const [limit,setLimit]=useState(15);
  const [older,setOlder]=useState<Job[]>([]);
  const [done,setDone]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const events=data.events.concat(older.filter(old=>!data.events.some(e=>e.id===old.id&&e.projectId===old.projectId)));
  const list=events.filter(e=> (!projectId||e.projectId===projectId)&&
    (filter==="all"||filter==="backups"&&e.type==="backup"||filter==="restores"&&e.type==="restore"||
      filter==="failures"&&e.status==="failure"));

  const recent=data.projects.filter(p=>!projectId||projectId===p.id);
  const latest=recent.filter(p=>p.success).sort((a,b)=>b.success!.at-a.success!.at)[0];
  const tested=recent.filter(p=>recoveryState(p)==="Restore tested").length;
  const failures=recent.filter(p=>p.backup?.status==="failure").length;

  async function more(){
    setBusy(true);
    try{
      const last=events.at(-1)!;
      const cursor=new URLSearchParams({before:String(last.at),beforeProject:last.projectId,beforeId:last.id});
      const rows=await request<Job[]>("v1/history?"+cursor);
      setOlder(older.concat(rows));
      setDone(rows.length<100);
      setLimit(limit+15);
      setError("");
    }catch {setError("Could not load older reports.");}
    finally {setBusy(false);}
  }
  if (projectId&&!recent.length) return <Empty title="Project unavailable" icon="project">
    <Button className="secondary" onPress={()=>setProject("")}>Show all projects</Button>
  </Empty>;
  return <section>
    <dl className="stats history-overview">
      <Stat icon="backup" label="Last successful backup" value={latest?<Time at={latest.success!.at}/>:"None"}
        detail={latest?.name??"No completed uploads"} tone={latest?undefined:"muted"}/>
      <Stat icon="restore" label="Restore tests passed" value={tested+" / "+recent.length}
        detail="For each project’s latest backup"/>
      <Stat icon="failed" label="Last backup failed" value={failures} tone={failures?"failure":"muted"}
        detail={failures===1?"Project affected":"Projects affected"}/>
    </dl>
    <div className="filters">
        <Filters label="Job type" items={["Backups","Restores","Failures","All"]} value={filter[0].toUpperCase()+filter.slice(1)}
          onChange={item=>{setFilter(item.toLowerCase());setLimit(15);}}/>
        <SelectProject id={projectId} onChange={id=>{setProject(id);setLimit(15);}} all/>
      </div>
    {list.length?<Card className="table-card">
      <table aria-label="Backup and restore history">
        <thead><tr><th scope="col">Project<span className="snapshot-column"> / Snapshot</span></th>
          <th scope="col">Job</th><th scope="col">Status</th><th scope="col" className="duration">Duration</th>
          <th scope="col">Size</th><th scope="col" aria-sort="descending">Completed</th></tr></thead>
        <tbody>{list.slice(0,limit).map(j=>{
          const p=data.projects.find(p=>p.id===j.projectId);
          const ok=j.status==="success";
          const job=j.type==="backup"?"Backup":"Restore";
          const details=()=>open({kind:"job",job:j});
          const name=p?.name??"Unknown project";
          return <tr key={j.projectId+"/"+j.id} onClick={event=>{
            // Retain native table semantics and one focus target per row.
            if ((event.target as Element).closest("button") || window.getSelection()?.type==="Range") return;
            event.currentTarget.querySelector("button")?.focus({preventScroll:true});
            details();
          }}>
            <td><Button className="row-button" data-server-color={p?.color} aria-haspopup="dialog" onPress={details}
              aria-label={"Open "+job.toLowerCase()+" details for "+name+", "+(ok?"successful":"failed")+", "+j.snapshot}>
              <Icon name={job==="Backup"?"folder":"restore"} size={22}/><span>{name}
                <small className="snapshot-id">{j.snapshot}</small><small className="mobile-job">{job}</small></span>
            </Button></td>
            <td>{job}</td>
            <td><Badge text={ok?"Successful":"Failed"} tone={ok?"green":"red"}/></td>
            <td className="duration">{j.durationMs<60000?(j.durationMs/1000).toFixed(1)+" s":Math.floor(j.durationMs/60000)+"m "+Math.floor(j.durationMs/1000)%60+"s"}</td>
            <td>{ok?bytes(j.bytes):"—"}</td><td><span className="row-end"><Time at={j.at}/><Icon name="next" size={16}/></span></td>
          </tr>;
        })}</tbody>
      </table>
    </Card>:<Empty title="No matching runs">{!sample&&!done&&data.events.length===100?"No matches in the loaded history. Check earlier runs.":data.events.length?"Try another filter.":"Completed jobs will appear here."}</Empty>}
    {list.length>limit?<div className="load-more"><Button className="secondary" onPress={()=>setLimit(limit+15)}>Show more runs</Button></div>:
      !sample&&!done&&data.events.length===100&&<div className="load-more">
      {error&&<span role="alert">{error}</span>}<Button className="secondary" isDisabled={busy} onPress={more}>{busy?"Loading…":"Load earlier runs"}</Button>
    </div>}
  </section>;
}

function Incident({alert:a}:{alert:Alert}) {
  const {data,acknowledge,go}=useWorkspace();
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const project=data.projects.find(p=>p.id===a.projectId);
  const warning=a.reason==="disk"||a.reason==="overdue";
  return <div className="incident">
    <span className={"marker "+(a.resolved?"green":warning?"amber":"red")}><Icon name={a.resolved?"check":warning?"warning":"failed"} size={18}/></span>
    <div><h3>{a.title}</h3>
      <small>{project?.name} <span>·</span> <Time at={a.opened}/></small>
        <p>{a.detail}</p>
        {project&&<Button className="link-button" onPress={()=>go(["backup","restore","overdue"].includes(a.reason)?"Backups":"Monitoring",
          a.reason==="restore"?"restores/"+project.id:project.id)}>
          Review {project.name}<Icon name="arrow" size={16}/>
        </Button>}
      {a.resolved?<small>Resolved <Time at={a.resolved}/></small>:a.acknowledged?<small>Acknowledged <Time at={a.acknowledged}/></small>:null}
      {error&&<p role="alert">{error}</p>}
    </div>
    {!a.resolved&&!a.acknowledged&&<Button className="secondary" isDisabled={busy} onPress={async()=>{
        setBusy(true);
        try{await acknowledge(a.id);}catch{setError("Could not acknowledge. Refresh and try again.");}
        finally {setBusy(false);}
      }}>Acknowledge</Button>}
  </div>;
}
export function Alerts({resolved=false}:{resolved?:boolean}) {
  const {data,sample}=useWorkspace();
  const {notifyBackups,notifyHealth}=data.settings.values;
  const delivery=data.webhook==="invalid"?"Invalid webhook":!data.notifications?"Dashboard only":
    !notifyBackups&&!notifyHealth?"Webhook paused":notifyBackups&&notifyHealth?"Webhook configured":"Webhook filtered";
  const [filter,setFilter]=useState(resolved?"Resolved":"Open");
  const list=data.alerts.filter(a=>filter==="All" || (filter==="Open"?!a.resolved:!!a.resolved));
  return <section>
    <div className="filters">
        <Filters label="Alert status" items={["Open","Resolved","All"]} value={filter} onChange={setFilter}/>
        <small>{sample?"Demo acknowledgments reset on reload":delivery}</small>
    </div>
    {list.length?<Card className="incidents">{list.map(a=><Incident key={a.id} alert={a}/>)}</Card>:
      <Empty title={filter==="Open"?"No open alerts":"No alerts here"} icon="alert">Reports are checked for failures and missed deadlines.</Empty>}
  </section>;
}

function amount(n?:number|null){
  return n==null?"Unavailable":bytes(n);
}

export function Storage() {
  const {data,go,sample}=useWorkspace();
  const {total,count,reporting,counted}=storageSummary(data.projects);
  const coverage=(n:number)=>n<data.projects.length?" ("+n+"/"+data.projects.length+" projects)":"";
  return <section>
    {(reporting>0||counted>0)&&<dl className="stats storage-summary">
      <Stat icon="disk" label={"Reported storage"+coverage(reporting)} value={reporting?bytes(total):"Unknown"} tone={reporting?undefined:"muted"}/>
      <Stat icon="folder" label={"Retained snapshots"+coverage(counted)} value={count??"Unknown"} tone={counted?undefined:"muted"}/>
      <Stat icon="server" label="Reporting inventory" value={data.projects.filter(p=>p.inventory).length+" / "+data.projects.length}/>
    </dl>}
    <Heading title="Storage by project">{sample&&<small>Demo fixtures</small>}</Heading>
    <Card className="list-card vault-list">
      <div className="vault-header" aria-hidden="true">
        <span>Project</span><span>Backup files</span><span>Capacity scope</span><span>Total capacity</span><span>Available</span>
      </div>
      {data.projects.map(p=>{
        const inv=p.inventory;
        const quota=inv?.capacity;
        const scope=quota?.scope==="drive"?"Google Drive":quota?.scope==="filesystem"?"Filesystem":"Unavailable";
        return <Button key={p.id} className="inventory" onPress={()=>go("Projects",p.id)}>
          <span className="vault-project"><ProjectMark color={p.color}/><span><strong>{p.name}</strong>
            <small>{inv?<>Reported <Time at={inv.at}/></>:"No inventory reported"}</small></span>
          </span>
          <span className="volume">
            <span className="vault-label">Backup files</span><strong>{amount(inv?.retainedBytes)}</strong>
            <small>{inv?.retainedCount!=null?inv.retainedCount+(inv.retainedCount===1?" snapshot":" snapshots"):"Count unknown"}
              {total>0&&inv?.retainedBytes!=null&&<span className="vault-share">{(100*inv.retainedBytes/total).toFixed(1)}% share</span>}</small>
          </span>
          <span className="vault-scope"><span className="vault-label">Capacity scope</span>{scope}</span>
          <span><span className="vault-label">Total capacity</span>{amount(quota?.totalBytes)}</span>
          <span><span className="vault-label">Available</span>{amount(quota?.availableBytes)}</span>
          <Icon name="next"/>
        </Button>;
      })}
    </Card>
    <p className="note">Shares compare backup files across projects. Total capacity and available space cover the whole Drive quota or filesystem at report time. Shared destinations can appear more than once.</p>
  </section>;
}
