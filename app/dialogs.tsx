import {useState} from "react";
import {ProjectForm} from "./setup";
import {failureHints,type Project,type History} from "../lib/model";
import {useWorkspace,Command,Modal,Icon,Button,Time,bytes,type Popup} from "./shared";

function JobDetail({j}:{j:History}) {
  const {data,sample}=useWorkspace();
  const p=data.projects.find(p=>p.id===j.projectId);
  const restore=p?.verification?.snapshot===j.snapshot&&p.verification.at>=j.at
    ? p.verification
    : data.events.find(e=>e.projectId===j.projectId&&e.type==="restore"&&e.snapshot===j.snapshot&&e.at>=j.at);
  return <>
    <dl>
      <dt>Project</dt><dd>{p?.name}</dd>
      <dt>Completed</dt><dd>{new Date(j.at).toLocaleString("en")}</dd>
      <dt>Result</dt><dd>{j.status==="success"?"Successful":"Failed"}</dd>
      <dt>Snapshot reference</dt><dd><code>{j.snapshot}</code></dd>
      <dt>Run ID</dt><dd><code>{j.id}</code></dd>
      <dt>Source size</dt><dd>{j.status==="success"?bytes(j.bytes):"—"}</dd>
      <dt>Duration</dt><dd>{(j.durationMs/1000).toFixed(1)} s</dd>
      {j.type==="backup"&&j.status==="success"&&<>
        <dt>Restore test</dt><dd>{restore?<>{restore.status==="success"?"Passed":"Failed"} · <Time at={restore.at}/></>:"No test in recent reports"}</dd>
      </>}
    </dl>
    {j.error?<p role="alert">{failureHints[j.error]}</p>:<>
      <p>Check that the snapshot is still in the vault. A file restore test cannot verify application consistency.</p>
      {!sample&&<>
        <h3>Test this snapshot</h3>
        <p>On the agent, use the matching config and key. This downloads the snapshot, reconstructs the files in private temporary storage and checks the written bytes.</p>
        <Command value={'node agent/cli.mjs verify --config "$HOME/.aligator-agent/config.json" --snapshot '+j.snapshot}/>
      </>}
    </>}
  </>;
}

function Remove({p,revoke}:{p:Project;revoke:boolean}) {
  const {mutate,open}=useWorkspace();
  const [error,setError]=useState("");
  return <>
    {revoke?<p>Block new reports for <strong>{p.name}</strong> and close its alerts? This preserves history. Reconnecting requires a new fingerprint. The agent keeps running until stopped on the server.</p>:<p>Remove <strong>{p.name}</strong> and permanently delete its reports and alerts? This revokes its credential. Backups in storage and the agent process are unaffected.</p>}
    {error&&<p role="alert">{error}</p>}
    <footer><Button className="secondary" onPress={()=>open(null)}>Cancel</Button>
      <Button className="primary destructive" onPress={()=>mutate("projects/"+p.id+(revoke?"/revoke":""),revoke?"POST":"DELETE").catch(e=>setError(e.message))}>{revoke?"Revoke agent":"Remove project"}</Button></footer>
  </>;
}
export function Dialogs({popup}:{popup:Popup}) {
  const {data,open}=useWorkspace();
  const p=popup.kind==="job"?undefined:data.projects.find(x=>x.id===popup.id);
  const title=popup.kind==="job"?(popup.job.type==="backup"?"Backup details":"Restore details"):
    popup.kind==="edit"?(p?"Edit project":"Add project"):popup.kind==="remove"?"Remove project":"Revoke agent";
  return <Modal title={title||"Project unavailable"} close={()=>open(null)}>
    {popup.kind==="job"?<JobDetail j={popup.job}/>:popup.kind==="edit"?<ProjectForm p={p}/>:
      p&&<Remove p={p} revoke={popup.kind==="revoke"}/>}
  </Modal>;
}
