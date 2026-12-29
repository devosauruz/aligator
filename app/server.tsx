import {useLayoutEffect} from "react";
import {backupState,failureHints,recoveryState,serverState,type Project} from "../lib/model";
import {dockerMaxAgeMs} from "../lib/docker";
import {Badge,Button,Command,Empty,Icon,Panel,Time,bytes,useWorkspace} from "./shared";
import {ResourceSummary} from "./monitoring";
import {ProjectMark} from "./icons";
import {ServerColorPicker} from "./server-color";
import {NetworkReport} from "./network-report";
import {Stat} from "./stats";
import {RunStrip} from "./run-strip";

function DockerReport({p,stale}:{p:Project;stale:boolean}){
  const {data:{now}}=useWorkspace();
  const report=p.heartbeat?.docker;
  if(!p.heartbeat)return <p>Waiting for a heartbeat with Docker inventory.</p>;
  if(!report)return <p>No Docker inventory reported. The agent needs a read-only inventory file. A container check alone cannot list installed containers.</p>;
  if(report.status==="unsupported")return <p>Docker inventory is unsupported on this host.</p>;
  if(report.status==="error")return <p role="alert" className="bad">The agent could not read the Docker inventory. Check the exporter, file format and permissions on the server.</p>;
  if(report.status!=="ok")return <p className="amber">Inventory is stale. Check the exporter’s schedule on the server.</p>;
  const outdated=stale||now-report.at>dockerMaxAgeMs;
  return <>
    <small>Inventory · <Time at={report.at}/>{report.truncated?" · Partial list":""}</small>
    {outdated&&<p className="amber">Stale inventory. These are last reported states.</p>}
    {report.containers.length?<table aria-label="Reported Docker containers">
      <thead><tr><th scope="col">Container</th><th scope="col">State</th><th scope="col">Health</th></tr></thead>
      <tbody>{report.containers.map(({name,state,health})=><tr key={name}>
        <td>{name}</td>
        <td className={!outdated&&state==="running"?"good":""}>{state}</td>
        <td className={!outdated&&health==="unhealthy"?"bad":""}>{health??"Not reported"}</td>
      </tr>)}</tbody>
    </table>:<p>{report.truncated?"The partial report included no container names.":"The inventory reported zero containers."}</p>}
    {report.truncated&&<small>Showing {report.containers.length} reported containers. More were present at collection.</small>}
    <small>Running describes the process. Health comes from Docker health checks when available.</small>
  </>;
}

function Checks({p,stale}:{p:Project;stale:boolean}){
  const checks=p.heartbeat?.checks;
  return <Panel title="Configured checks" icon="pulse" className="server-checks">
    {checks?.length?<><small>Endpoint and service probes · {stale?"Last reported":"Latest heartbeat"}</small>
      <ul>{checks.map(c=><li key={c.name}>
        <Icon name={c.kind==="container"?"box":"pulse"} size={17}/>
        <div><strong>{c.name}</strong><small>{c.kind==="container"?"Container probe":c.kind==="service"?"Service":c.kind.toUpperCase()}{c.latencyMs!=null?" · "+c.latencyMs+" ms":""}</small></div>
        <Badge text={stale?"Stale":c.state==="up"?"Up":c.state==="down"?"Down":"Unknown"}
          tone={stale?"neutral":c.state==="up"?"green":c.state==="down"?"red":"amber"}/>
      </li>)}</ul>
    </>:<p>{p.heartbeat?"No checks reported. Configure probes on the agent.":"Waiting for the first report."}</p>}
  </Panel>;
}

function BackupSummary({p}:{p:Project}){
  const {data}=useWorkspace();
  const status=backupState(p,data.now);
  const recovery=recoveryState(p);
  const different=p.restore&&p.success&&p.restore.snapshot!==p.success.snapshot;
  return <Panel className="server-backups" title="Backups & load" icon="backup"
    tools={<a className="link-button" href={"#Backups/"+p.id}>History <Icon name="arrow" size={16}/></a>}>
    <dl className="stats inset">
      <Stat icon={status==="Failed"?"failed":"backup"} label="Last attempt" value={status}
        tone={status==="Failed"||status==="Overdue"?"failure":status==="Successful"?"passed":"muted"}
        detail={p.backup&&<Time at={p.backup.at}/>}/>
      <Stat icon="folder" label="Last success" value={p.success?<Time at={p.success.at}/>:"None reported"}
        tone={p.success?undefined:"muted"} detail={p.success&&bytes(p.success.bytes)}/>
      <Stat icon={recovery==="Restore tested"?"tested":"shield"} label="Latest snapshot test"
        value={p.success?recovery:"No snapshot"}
        tone={recovery==="Restore failed"?"failure":recovery==="Restore tested"?"passed":"muted"}/>
      <Stat icon="restore" label="Last restore test"
        value={p.restore?p.restore.status==="success"?"Passed":"Failed":"None reported"}
        tone={!p.restore?"muted":p.restore.status==="failure"?"failure":different?undefined:"passed"}
        detail={p.restore&&<><Time at={p.restore.at}/>{different&&" · Different snapshot"}</>}/>
    </dl>
    {p.backup?.error?<p>{failureHints[p.backup.error]}</p>:status==="Overdue"&&<p>Check the backup schedule and the agent’s most recent run.</p>}
    <RunStrip p={p} detailed/>
  </Panel>;
}

export function ServerPage({id}:{id:string}){
  const {data,sample,open}=useWorkspace();
  const p=data.projects.find(project=>project.id===id);
  useLayoutEffect(()=>{document.querySelector<HTMLElement>(".server-title h1")?.focus({preventScroll:true});},[id]);
  if(!p)return <Empty title="Server unavailable" icon="server">
    <a className="link-button" href="#Projects">View projects</a>
  </Empty>;
  const state=serverState(p,data.now);
  const stale=state==="Stale"||state==="Revoked";
  return <div className="server-page">
    <div className="server-head">
      <ProjectMark color={p.color}/><strong>{p.host}</strong>
      <Badge text={state} tone={state==="Online"?"green":state==="Waiting"?"neutral":"amber"}/>
      <small>{p.heartbeat?<>Heartbeat · <Time at={p.heartbeat.at}/></>:"No heartbeat"}</small>
      <div>
        <ServerColorPicker p={p}/>
        <a className="secondary" href={"#Monitoring/"+id}><Icon name="pulse"/>Monitoring</a>
        {!sample&&<Button className="secondary" onPress={()=>open({kind:"edit",id})}>Edit project</Button>}
      </div>
    </div>
    {stale&&<div className="banner" role="alert">{p.revoked?"Agent revoked.":"Heartbeat missing."} Current health is unknown. Values below are historical.</div>}
    {p.heartbeat?<ResourceSummary p={p}/>:!p.revoked&&!sample&&<Panel title="Waiting for the first heartbeat" icon="clock">
      <p>On the agent host, use this project’s config path to send one report.</p>
      <Command value={'node agent/cli.mjs heartbeat --config "$HOME/.aligator-agent/config.json"'}/>
    </Panel>}
    <BackupSummary p={p}/>
    <NetworkReport p={p} stale={stale}/>
    <div className="server-reports">
      <Panel className="docker-report" icon="box" title="Docker containers">
        <DockerReport p={p} stale={stale}/>
      </Panel>
      <Checks p={p} stale={stale}/>
    </div>
    <div className="server-meta">
      <small>Heartbeat every {p.heartbeatSeconds}s</small>
      <small>Backup deadline · {p.backupHours?p.backupHours+" hours":"Disabled"}</small>
      {p.approvedBy&&<small>Last configured by {p.approvedBy}</small>}
    </div>
  </div>;
}
