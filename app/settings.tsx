import {useLayoutEffect,useRef,useState} from "react";
import {gsap} from "gsap";
import {Link} from "@heroui/react/link";
import {defaults,refreshOptions,reducesHistory,validPreferences,type InstanceSettings,type Preferences} from "../lib/settings";
import {serverState} from "../lib/model";
import {Button,ChoiceSelect,Icon,Input,Modal,Panel,useWorkspace} from "./shared";
import {NumberField,type Editor} from "./setting-fields";
import {BackupSettings} from "./backup-settings";
import {NotificationSettings,WorkerSettings} from "./worker-settings";

const sections=[
  ["instance","Instance","settings"],
  ["agents","Projects & agents","project"],
  ["backups","Backups & retention","backup"],
  ["notifications","Notifications","alert"],
  ["worker","Worker & limits","pulse"],
] as const;

function invalidSection(values:Preferences) {
  const {name,refreshSeconds,heartbeatSeconds,backupHours,policy,historyDays,sampleHours,loadCpuPercent,loadMemoryPercent}=values;
  if(!validPreferences({...defaults,name,refreshSeconds}))return "Instance";
  if(!validPreferences({...defaults,heartbeatSeconds,backupHours,loadCpuPercent,loadMemoryPercent}))return "Projects & agents";
  if(!validPreferences({...defaults,policy,historyDays,sampleHours}))return "Backups & retention";
  return "Notifications";
}

const refreshChoices=refreshOptions.map(seconds=>({
  id:String(seconds),name:`Every ${seconds/60} ${seconds===60?"minute":"minutes"}`,
}));

function Instance({values,patch,dirty,saving}:Editor&{dirty:boolean;saving:boolean}){
  const {data,sample,local,logout}=useWorkspace();
  const invalid=!validPreferences({...defaults,name:values.name.trim()});
  return <>
    <Panel title="Workspace" icon="overview">
      <label className="name-field">Instance name
        <Input name="name" value={values.name} required maxLength={48} aria-invalid={invalid}
          aria-describedby="instance-hint" onChange={e=>patch({name:e.target.value})}/>
      </label>
      <small id="instance-hint" className={invalid?"bad":""}>{invalid?"Enter a name with 1–48 visible characters.":
        sample?"This name appears in the demo’s browser tab.":"Shown in the browser tab for all operators."}</small>
      <div className="setting-row">
        <ChoiceSelect label="Dashboard refresh" showLabel name="refreshSeconds" hintId="refresh-hint" disabled={saving}
          options={refreshChoices} value={String(values.refreshSeconds)} onChange={key=>patch({refreshSeconds:Number(key)})}/>
        <small id="refresh-hint">{sample?"The demo uses fixed examples. Only signed-in workspaces poll for reports.":
          "Only visible tabs refresh automatically. Agent check-ins follow their own schedules."}</small>
      </div>
    </Panel>
    <Panel title="Access & identity" icon="key" tools={!sample&&<Button type="button" className="link-button" isDisabled={dirty} onPress={logout}>Sign out <Icon name="logout"/></Button>}>
      <dl>
        <dt>Data source</dt><dd>{sample?"Sample data":local?"Local D1":"Cloudflare D1"}</dd>
        <dt>API origin</dt><dd>{location.origin}</dd>
        <dt>Sign-in</dt><dd>{local?"Simulated Google identity":"Google · allowlist only"}</dd>
        <dt>Current operator</dt><dd>{sample?"Signed out":data.email}</dd>
      </dl>
      <p>{local?"This computer uses a local identity simulator. No Google account is connected.":
        "Only verified, allowlisted identities can sign in. Every allowed operator manages this instance."}</p>
      {!local&&<small>Manage your allowlist and OAuth client in Worker secrets. Sign-in grants no access to Google Drive.</small>}
    </Panel>
  </>;
}

function Agents({values,patch,dirty}:Editor&{dirty:boolean}){
  const {data,open,sample,go}=useWorkspace();
  return <>
    <Panel title="New project defaults" icon="clock">
      <p>{sample?"These example defaults stay in the demo. Set project defaults separately in your workspace.":
        "Saved defaults fill the timing step for new projects. Existing projects keep their alert thresholds. Set the agent’s schedule on its host."}</p>
      <div className="schedule-fields">
        <NumberField name="heartbeatSeconds" label="Expected heartbeat" unit="seconds" min={60} max={3600} value={values.heartbeatSeconds} onChange={heartbeatSeconds=>patch({heartbeatSeconds})}/>
        <NumberField name="backupHours" label="Backup deadline" unit="hours" min={0} max={720} value={values.backupHours} onChange={backupHours=>patch({backupHours})}/>
      </div>
      <small>Match the agent’s 60–3,600 second interval. Three misses trigger an alert. The deadline is the maximum age of a successful backup, up to 720 hours. Use 0 to turn overdue alerts off.</small>
    </Panel>
    <Panel title="Heavy load markers" icon="cpu">
      <p>Yellow marks a six-hour interval when at least one CPU or memory reading reached its threshold.</p>
      <div className="schedule-fields">
        <NumberField name="loadCpuPercent" label="CPU usage" unit="%" min={1} max={100} value={values.loadCpuPercent} onChange={loadCpuPercent=>patch({loadCpuPercent})}/>
        <NumberField name="loadMemoryPercent" label="Memory usage" unit="%" min={1} max={100} value={values.loadMemoryPercent} onChange={loadMemoryPercent=>patch({loadMemoryPercent})}/>
      </div>
      <small>Changes apply to retained readings for all projects. These markers do not send alerts or change the agent.</small>
    </Panel>
    <Panel title="Agent access" icon="server">
      {data.projects.length?data.projects.map(p=><div key={p.id} className="report-row">
        <div>
          <strong>{p.name}</strong> · {p.host}
          <small>{serverState(p,data.now)} · Heartbeat {p.heartbeatSeconds}s · {p.backupHours?"Deadline "+p.backupHours+"h":"No deadline"}</small>
        </div>
        <Button type="button" className="link-button" isDisabled={dirty} onPress={()=>sample?go("Projects",p.id):open({kind:"edit",id:p.id})}>
          {sample?"Inspect":"Edit"} <Icon name="next" size={16}/>
        </Button>
      </div>):<p>No projects enrolled. Pair your first agent to receive reports.</p>}
      {!sample&&<div className="export-line">
        <small>Edit a project to change alert timing, replace its fingerprint or revoke reporting access.</small>
        <Button type="button" className="secondary" isDisabled={dirty} onPress={()=>open({kind:"edit"})}><Icon name="plus"/>Add project</Button>
      </div>}
    </Panel>
  </>;
}

export function Settings({section,draft,setDraft}:{
  section:string; draft:InstanceSettings|null; setDraft:(value:InstanceSettings|null)=>void;
}){
  const {data,sample,login,saveSettings}=useWorkspace();
  const current=sections.find(([id])=>id===section)?.[0]??"instance";
  const [error,setError]=useState("");
  const [saved,setSaved]=useState(false);
  const [saving,setSaving]=useState(false);
  const [confirm,setConfirm]=useState(false);
  const form=useRef<HTMLFormElement>(null);
  const previous=useRef(current);
  const changed=!!draft&&JSON.stringify(draft.values)!==JSON.stringify(data.settings.values);
  const edit=changed?draft:data.settings;
  const values={...edit.values,name:edit.values.name.trim()};
  const invalid=validPreferences(values)?null:invalidSection(values);
  const conflict=!saving&&changed&&edit.revision!==data.settings.revision;
  const editor:Editor={values:edit.values,patch:change=>{
    setError("");setSaved(false);
    const next={...edit.values,...change};
    setDraft(JSON.stringify(next)===JSON.stringify(data.settings.values)?null:{...edit,values:next});
  }};

  useLayoutEffect(()=>{
    if(previous.current===current)return;
    previous.current=current;
    setSaved(false);
    const media=gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)",()=>{
      const heading=form.current?.querySelector(".panel-title");
      if(heading)gsap.from(heading,{opacity:.8,y:3,duration:.18,ease:"power2.out",clearProps:"transform,opacity"});
    });
    return ()=>media.revert();
  },[current]);

  async function save(confirmed=false){
    if(invalid||conflict||saving||!changed)return;
    if(!confirmed&&reducesHistory(values,data.settings.values)){setConfirm(true);return;}
    setSaving(true);setError("");setConfirm(false);
    try{
      await saveSettings({...edit,values},confirmed);
      setDraft(null);setSaved(true);
    }catch(e){setError((e as Error).message);}
    finally{setSaving(false);}
  }

  return <div className="settings">
    <div className="settings-side">
      <div role="navigation" aria-label="Settings" className="settings-links">
        {sections.map(([id,label,icon])=><Link key={id} href={"#Settings/"+id} aria-current={current===id?"page":undefined}
          onClick={e=>{if(changed&&!form.current?.reportValidity())e.preventDefault();}}>
          <Icon name={icon} size={20}/>{label}
        </Link>)}
      </div>
      {sample&&<div className="demo-settings">
        <Icon name="flask" size={17}/>
        <small>Demo edits stay in this browser. Your workspace has separate settings.</small>
        <Button className="link-button" isDisabled={changed} onPress={()=>{
          sessionStorage.setItem("return-settings",current);
          login();
        }}>Open workspace <Icon name="arrow" size={16}/></Button>
      </div>}
    </div>
    <form className="settings-content" ref={form} onSubmit={e=>{e.preventDefault();void save();}}>
      <fieldset disabled={saving}>
        {current==="instance"&&<Instance {...editor} dirty={changed} saving={saving}/>}
        {current==="agents"&&<Agents {...editor} dirty={changed}/>}
        {current==="backups"&&<BackupSettings {...editor} dirty={changed}/>}
        {current==="notifications"&&<NotificationSettings {...editor}/>}
        {current==="worker"&&<WorkerSettings/>}
      </fieldset>
      {(changed||error||saved)&&<div className="settings-save">
        {error||conflict?<span role="alert">{conflict?"Settings changed elsewhere. Discard your edits to load the current values.":error}</span>:
          invalid?<span role="alert">Check the fields in {invalid}.</span>:
          saved?<span role="status" className="good"><Icon name="passed"/>{sample?"Saved in this browser":"Settings saved"}</span>:
          <small>{sample?"Save or discard all demo edits.":"Save or discard edits across all settings."}</small>}
        {changed&&<>
          <Button className="secondary" type="button" isDisabled={saving} onPress={()=>{setDraft(null);setError("");}}>Discard</Button>
          <Button className="primary" type="submit" isDisabled={saving||conflict||!!invalid}>{saving?"Saving…":"Save changes"}</Button>
        </>}
      </div>}
    </form>
    {confirm&&<Modal title="Shorten report history?" close={()=>setConfirm(false)}>
      <p>Keep job and resolved alert history for {edit.values.historyDays} days and monitoring samples for {edit.values.sampleHours} hours.</p>
      <p>{sample?"This preview only saves the preference in this browser.":"The next sweep will permanently remove older reports, including restore evidence."} Vault files stay untouched.</p>
      <footer>
        <Button className="secondary" onPress={()=>setConfirm(false)}>Cancel</Button>
        <Button className="primary destructive" isDisabled={conflict||!changed} onPress={()=>save(true)}>Shorten history</Button>
      </footer>
    </Modal>}
  </div>;
}
