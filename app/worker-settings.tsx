import {useEffect,useState,type ReactNode} from "react";
import {Stat} from "./stats";
import {request} from "../lib/api";
import {jobsPerHour,sampleIntervalMs,type InstanceStatus} from "../lib/status";
import {dockerLimit,dockerMaxAgeMs} from "../lib/docker";
import {Button,Icon,Metric,Panel,Spinner,bytes,since,useWorkspace} from "./shared";
import {NumberField,SettingSwitch,type Editor} from "./setting-fields";

function StatusReadout({children}:{children:(status:InstanceStatus)=>ReactNode}){
  const {sample,data}=useWorkspace();
  const [retry,setRetry]=useState(0);
  const [status,setStatus]=useState<InstanceStatus>();
  const [error,setError]=useState("");
  useEffect(()=>{
    if(sample)return;
    let current=true;
    setError("");
    setStatus(undefined);
    request<InstanceStatus>("v1/status").then(result=>{if(current)setStatus(result);})
      .catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[sample,data.now,retry]);
  if(sample)return <p>Worker measurements are unavailable in the demo. Open the local workspace to check this computer’s Worker and D1 database.</p>;
  if(error)return <div className="status-error"><span role="alert">Status unavailable. {error}</span>
    <Button className="secondary" type="button" onPress={()=>setRetry(n=>n+1)}>Retry</Button></div>;
  if(!status)return <div role="status" className="waiting"><Spinner/>Reading Worker status…</div>;
  return <>{children(status)}</>;
}

function stamp(at:number){
  return <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString("en",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit"})}</time>;
}

export function WorkerSettings(){
  const {sample,data,local}=useWorkspace();
  const projectNames=new Map(data.projects.map(p=>[p.id,p.name]));
  return <>
    <Panel className="worker-status" title="Worker status" icon="pulse">
      <StatusReadout>{status=>{
        const delayed=status.lastSweep!==null&&status.now-status.lastSweep>10*60_000;
        return <>
          <div className="runtime-heading">
            <strong className="good"><Icon name="passed"/>{local?"Local Worker":"Worker API"} responded</strong>
            <small>Checked {stamp(status.now)}</small>
          </div>
          <dl>
            <dt>Metadata database</dt><dd>{local?"Local D1":"D1"} · Read succeeded</dd>
            <dt>Last completed sweep</dt>
            <dd className={delayed?"amber":""}>{status.lastSweep===null?"No sweep recorded":
              <>{delayed&&"Delayed · "}{stamp(status.lastSweep)}</>}</dd>
          </dl>
          <small>Expected every 5 minutes. Each sweep expires old reports, checks for missed heartbeats and processes webhook retries. A gap over 10 minutes is flagged.</small>
          <dl className="stats inset usage-metrics">
            <Stat icon="pulse" label="Heartbeats · 24h" value={<Metric>{status.samples24h}</Metric>}/>
            <Stat icon="logs" label="Job reports · 24h" value={<Metric>{status.jobs24h}</Metric>}/>
            <Stat icon="database" label="D1 size" value={status.sizeBytes===null?"Unavailable":bytes(status.sizeBytes)}
              tone={status.sizeBytes===null?"muted":undefined}/>
          </dl>
          <small>Counts include retained, accepted reports by receipt time. Database size includes indexes and sign-in records.</small>
          {status.projects.length>0&&<div className="agent-usage">
            <h3>Job reports in the last hour</h3>
            {status.projects.map(p=><div className="report-row" key={p.id}>
              <div>{projectNames.get(p.id)??"Project unavailable"}
                <small>{p.lastSampleReceived===null?"No heartbeat in 24h":"Heartbeat received "+since(p.lastSampleReceived,status.now)}</small>
              </div>
              <strong className={p.jobs1h>=jobsPerHour?"amber":""}>{p.jobs1h} / {jobsPerHour}</strong>
            </div>)}
          </div>}
        </>;
      }}</StatusReadout>
    </Panel>
    <Panel title="Aligator limits" icon="logs">
      <dl>
        <dt>Heartbeat intake</dt><dd>1 per {sampleIntervalMs/1000} seconds per project</dd>
        <dt>Backup and restore reports</dt><dd>{jobsPerHour} per rolling hour per project</dd>
        <dt>Checks per heartbeat</dt><dd>24 maximum</dd>
        <dt>Network inventory</dt><dd>Up to 8 IPs and 24 local sockets · opt-in</dd>
        <dt>Docker inventory</dt><dd>Up to {dockerLimit} containers · stale after {dockerMaxAgeMs/60000} minutes</dd>
        <dt>Load history</dt><dd>{sample?"24 hours of sample data":"Up to "+data.settings.values.sampleHours+" hours"} · 6h intervals</dd>
        <dt>Report or settings body</dt><dd>8 KiB maximum</dd>
        <dt>Monitoring window</dt><dd>24 hours · 1,920 samples</dd>
        <dt>Backup history</dt><dd>100 runs per page</dd>
        <dt>Dashboard alerts</dt><dd>Up to 100 · open first</dd>
      </dl>
      <small>These are application limits. The API returns HTTP 429 when a project reports too frequently. Backup bytes bypass the Worker.</small>
    </Panel>
    <Panel title="Account usage" icon="storage">
      <p>{sample||local?"This workspace has no Cloudflare account connection. ":""}Cloudflare request counts, CPU time, D1 row billing and remaining quotas are unavailable here. Check the provider’s account dashboard for shared usage.</p>
      <p>Storage shows capacity only when the agent reports it. Check the storage provider for current account usage.</p>
    </Panel>
  </>;
}

export function NotificationSettings({values,patch}:Editor){
  const {data,sample}=useWorkspace();
  return <>
    <Panel title="Dashboard alerts" icon="alert">
      <p>Backup or restore failures, overdue backups, missed heartbeats and failing checks open dashboard incidents even with webhook delivery off. One incident stays open per project and condition.</p>
      <div className="setting-row">
        <NumberField name="diskPercent" min={50} max={100} label="Disk warning" unit="% used"
          value={values.diskPercent} onChange={diskPercent=>patch({diskPercent})}/>
        <small>Alert at or above this level on a fresh heartbeat. Choose 50–100%. Project deadlines are set in Projects & agents.</small>
      </div>
    </Panel>
    <Panel title="Webhook delivery" icon="external">
      <div className="runtime-heading">
        <strong>{sample?"Demo webhook":"HTTPS receiver"}</strong>
        <span className={data.webhook==="invalid"?"bad":""}>
          {data.webhook==="configured"?"Configured":data.webhook==="invalid"?"Invalid configuration":"Not configured"}
        </span>
      </div>
      <p>{data.webhook==="configured"?"Delivery sends incident details and project labels to the operator’s receiver.":
        sample?"Demo changes stay in this browser. No notifications are sent.":
        <>Delivery is inactive. An operator must set <code>ALERT_WEBHOOK</code> to a trusted HTTPS receiver in the Worker’s secrets.</>}</p>
      <SettingSwitch label="Backups and restores" detail="Failed backups, overdue backups and failed restore tests." selected={values.notifyBackups} onChange={notifyBackups=>patch({notifyBackups})}/>
      <SettingSwitch label="Server and service health" detail="Missing heartbeats, disk warnings and failed or unknown probes." selected={values.notifyHealth} onChange={notifyHealth=>patch({notifyHealth})}/>
      <small>Delivery rules apply when a receiver is configured. Switching a category off pauses queued retries. New incidents in that category stay in the dashboard.</small>
    </Panel>
    {!sample&&<Panel title="Delivery history" icon="logs">
      <StatusReadout>{({webhook})=><>
        <dl className="stats inset delivery-metrics">
          <Stat icon="sent" label="Last successful delivery" value={webhook.lastSent?stamp(webhook.lastSent):"None recorded"}
            tone={webhook.lastSent?undefined:"muted"}/>
          <Stat icon="clock" label="Queued or paused" value={webhook.queued}/>
          <Stat icon="failed" label="Retries exhausted" value={webhook.exhausted} tone={webhook.exhausted?"failure":"muted"}/>
        </dl>
        <small>Counts cover open, unacknowledged alerts. Up to five sends per sweep and five attempts per alert. Acknowledgment or resolution stops retries.</small>
      </>}</StatusReadout>
    </Panel>}
  </>;
}
