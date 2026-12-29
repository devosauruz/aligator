import {useRef,useState} from "react";
import {Button,Command,Icon,Modal,Panel,Time,useWorkspace} from "./shared";
import {NumberField,SettingSwitch,type Editor} from "./setting-fields";
import type {BackupPolicy,Schedule} from "../lib/settings";
import {serverState} from "../lib/model";

const startSchedule:Schedule={everyHours:24,hourUtc:3,jitterSeconds:300,verifyEveryDays:7};
function describe({schedule:s,keep}:BackupPolicy) {
  if (!s) return "Keep "+keep+" · Manual backups only";
  return "Keep "+keep+" · Every "+s.everyHours+"h from "+String(s.hourUtc).padStart(2,"0")+
    ":00 UTC · Up to "+s.jitterSeconds+"s jitter · "+(s.verifyEveryDays?"Test every "+s.verifyEveryDays+"d":"No scheduled tests");
}

function ExportPolicy({policy,close}:{policy:BackupPolicy;close:()=>void}) {
  const {sample}=useWorkspace();
  const content=JSON.stringify(policy,null,2)+"\n";
  const command='node agent/cli.mjs policy --config "$HOME/.aligator-agent/config.json" --file "$HOME/aligator-policy.json"';
  return <Modal title="Review backup policy" close={close}>
    <p>{sample?"This is a working policy file built from your demo settings. Review every value before using it on a host.":
      "The file contains only these settings. Paths, keys and credentials stay on the host."}</p>
    <pre className="policy-json"><code>{content}</code></pre>
    <p className="amber">{policy.schedule?"Applying enables automatic backups.":"Applying removes the automatic schedule."} The next successful backup can prune older copies beyond the newest {policy.keep}.</p>
    <p>Put the file in the agent user’s home directory. Preview the change on that host, adjusting the paths as needed.</p>
    <Command value={command}/>
    <small>Check the source, vault and a manual restore first. To accept the preview, repeat with <code>--apply</code>. Restart only the Aligator agent after current jobs finish. Check its next heartbeat here.</small>
    <footer><Button type="button" className="secondary" onPress={close}>Close</Button>
      <a className="primary" download="aligator-policy.json" href={"data:application/json;charset=utf-8,"+encodeURIComponent(content)}>
        <Icon name="folder"/>Download JSON
      </a>
    </footer>
  </Modal>;
}

export function BackupSettings({values,patch,dirty}:Editor&{dirty:boolean}){
  const {data,sample,go}=useWorkspace();
  const [review,setReview]=useState(false);
  const {policy}=values;
  const {schedule}=policy;
  const lastSchedule=useRef<Schedule>(data.settings.values.policy.schedule??startSchedule);
  const lastInterval=useRef(lastSchedule.current.verifyEveryDays??7);
  const update=(change:Partial<BackupPolicy>)=>patch({policy:{...policy,...change}});
  const timing=(change:Partial<Schedule>)=>update({schedule:{...schedule!,...change}});
  return <>
    <Panel title="Backup policy" icon="backup">
      <p>{sample?"Build an example policy file in this browser. Sample reports stay unchanged.":
        "Save a reusable template for agents with an existing vault."} To change a host’s schedule or retention, export the file and apply it on that host.</p>
      <div className="setting-row">
        <NumberField name="keep" label="Keep latest snapshots" min={2} max={90} value={policy.keep} unit="copies" onChange={keep=>update({keep})}/>
        <small>Keep 2–90 independent, encrypted full backups. The agent also protects the last snapshot it restored successfully. Lowering this limit can delete older copies after the next successful run.</small>
      </div>
      <SettingSwitch label="Automatic backups" detail="With this switch off, applying the file removes the agent’s schedule."
        selected={!!schedule} onChange={enabled=>{
          if(schedule)lastSchedule.current=schedule;
          update({schedule:enabled?lastSchedule.current:null});
        }}/>
      {schedule&&<>
        <div className="schedule-fields">
          <NumberField name="everyHours" label="Run every" min={1} max={720} unit="hours" value={schedule.everyHours} onChange={everyHours=>timing({everyHours})}/>
          <NumberField name="hourUtc" label="Anchor hour" min={0} max={23} unit="UTC" value={schedule.hourUtc} onChange={hourUtc=>timing({hourUtc})}/>
          <NumberField name="jitterSeconds" label="Start jitter" min={0} max={1800} unit="seconds" value={schedule.jitterSeconds} onChange={jitterSeconds=>timing({jitterSeconds})}/>
          <small>Intervals start from the UTC anchor. A delay of up to 1,800 seconds spreads load across agents. Allow extra time in the project’s backup deadline.</small>
        </div>
        <SettingSwitch label="Scheduled restore tests" detail="Reconstruct files in scratch space after a successful backup. Allow for download traffic and free disk space."
          selected={schedule.verifyEveryDays!==undefined} onChange={enabled=>{
            const {verifyEveryDays,...rest}=schedule;
            if(verifyEveryDays!==undefined)lastInterval.current=verifyEveryDays;
            update({schedule:enabled?{...rest,verifyEveryDays:lastInterval.current}:rest});
          }}/>
        {schedule.verifyEveryDays!==undefined&&<NumberField name="verifyEveryDays" label="Test every" min={1} max={90} unit="days" value={schedule.verifyEveryDays}
          onChange={verifyEveryDays=>timing({verifyEveryDays})}/>}
      </>}
      <div className="export-line">
        <small>{dirty?"Save changes before exporting.":"Vault, encryption key and transfer limits stay on the host."}</small>
        <Button className="secondary" type="button" isDisabled={dirty} onPress={()=>setReview(true)}>
          <Icon name="folder"/>{sample?"Review demo file":"Review & export"}
        </Button>
      </div>
    </Panel>
    {review&&<ExportPolicy policy={policy} close={()=>setReview(false)}/>}
    <Panel title={sample?"Sample agent reports":"Agent reports"} icon="server" tools={<Button className="link-button" type="button" isDisabled={dirty} onPress={()=>go("Storage")}>Storage <Icon name="arrow"/></Button>}>
      {!data.projects.length&&<p>No projects enrolled. A compatible agent can report its policy with each heartbeat.</p>}
      {data.projects.map(p=>{
        const report=p.heartbeat?.policy;
        const count=p.inventory?.retainedCount;
        return <div className="report-row backup-report" key={p.id}>
          <div>
            <strong>{p.name}</strong> · {serverState(p,data.now)}
            <small>{p.heartbeat?<>Heartbeat · <Time at={p.heartbeat.at}/></>:"No heartbeat yet"}</small>
            <small>Agent policy · {report?describe(report):"Not reported"}</small>
          </div>
          <div className="snapshot-count">
            <strong>{count==null?"Snapshot count unknown":count+(count===1?" retained snapshot":" retained snapshots")}</strong>
            <small>{p.inventory?<>Inventory · <Time at={p.inventory.at}/></>:"No inventory report"}</small>
          </div>
        </div>;
      })}
      {!!data.projects.length&&<small>Heartbeats can include the agent’s policy. Backup reports count snapshot indexes. Only a restore test checks that files can be reconstructed.</small>}
    </Panel>
    <Panel title="Report retention" icon="logs">
      <p>{sample?"Demo settings only preview these limits. The sample history stays intact.":
        "The Worker clears expired reports on each sweep. Vault files stay untouched."}</p>
      <div className="schedule-fields">
        <NumberField name="historyDays" label="Jobs and resolved alerts" min={31} max={90} unit="days" value={values.historyDays} onChange={historyDays=>patch({historyDays})}/>
        <NumberField name="sampleHours" label="Monitoring samples" min={24} max={48} unit="hours" value={values.sampleHours} onChange={sampleHours=>patch({sampleHours})}/>
      </div>
      <small>Keep 31–90 days of job and resolution history and 24–48 hours of samples. Older restore evidence and inventory can disappear when reports expire.</small>
    </Panel>
  </>;
}
