import {useEffect,useRef,useState,type FormEvent} from "react";
import {type Project} from "../lib/model";
import {PairingSteps} from "./enrollment";
import {Button,Command,Icon,Input,useWorkspace} from "./shared";

const steps=["Project","Pair agent","Timing"];
const deadlineBufferHours=2;
const backupIntervals=[["Off",0],["Every 6h",6],["Daily",24],["Weekly",7*24]] as const;

export function ProjectForm({p}:{p?:Project}) {
  const {mutate,open,local,sample,login,data}=useWorkspace();
  const initial=p??data.settings.values;
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [assisted,setAssisted]=useState(false);
  const [step,setStep]=useState(0);
  const [values,setValues]=useState({
    name:p?.name??"",host:p?.host??"",fingerprint:"",
    heartbeatSeconds:String(initial.heartbeatSeconds),backupHours:String(initial.backupHours),
  });
  const form=useRef<HTMLFormElement>(null);
  const endpoint=location.origin;
  const deadlineHours=Number(values.backupHours);
  const exampleInterval=deadlineHours-deadlineBufferHours;
  const field=(name:keyof typeof values)=>({
    name,value:values[name],onChange:(event:React.ChangeEvent<HTMLInputElement>)=>{
      setValues({...values,[name]:event.target.value});
      setError("");
    },
  });

  useEffect(()=>{
    const heading=form.current?.querySelector<HTMLElement>(".stage-heading");
    if(heading){
      heading.focus({preventScroll:true});
      heading.closest("dialog")?.scrollTo(0,0);
    }
  },[step]);

  function move(to:number){
    setError("");
    setStep(to);
  }
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!values.name.trim()||!values.host.trim()){
      setError("Enter a name for both the project and the server.");
      return;
    }
    if(!p&&step<2){move(step+1);return;}
    setBusy(true);
    try {
      await mutate(p?"projects/"+p.id:assisted?"enrollments":"projects",p?"PUT":"POST",{
        name:values.name.trim(),host:values.host.trim(),
        heartbeatSeconds:Number(values.heartbeatSeconds),backupHours:Number(values.backupHours),
        fingerprint:values.fingerprint.trim()||undefined,
      });
    } catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  if(sample)return <div className="demo-invite">
    <div className="intro-icon"><Icon name="key" size={24}/></div>
    <h3>Switch to your local workspace</h3>
    <p>This view contains sample reports. Pair a project in a separate local database using a simulated sign-in. No Google account is needed.</p>
    <ol><li>Name the project and server.</li><li>Check the agent’s public fingerprint.</li><li>Set reporting intervals and alerts.</li></ol>
    <footer><Button className="primary" onPress={()=>{
      sessionStorage.setItem("start-project","1");
      login();
    }}>Open workspace<Icon name="arrow" size={18}/></Button></footer>
  </div>;

  return <form ref={form} onSubmit={submit} className="setup">
    {!p&&<ol className="steps" aria-label="Enrollment steps">
      {steps.map((label,i)=><li key={label} aria-current={i===step?"step":undefined} data-done={i<step}>
        <span>{i<step?<Icon name="check" size={15}/>:i+1}</span>{label}
      </li>)}
    </ol>}
    {(step===0||p)&&<>
      {!p&&<>
        <h3 className="stage-heading" tabIndex={-1}>Which server will report?</h3>
        <p>One project pairs with one agent. These labels identify it in history and alerts. No address or SSH access is needed.</p>
      </>}
      <div className="form-grid">
        <label>Project name<Input {...field("name")} required maxLength={48} placeholder="Shop API"/></label>
        <label>Server label<Input {...field("host")} required maxLength={48} placeholder="web-01"/></label>
      </div>
      {!p&&<>
        <h4>Pairing method</h4>
        <div className="choice">
          <Button type="button" aria-pressed={!assisted} onPress={()=>setAssisted(false)}>
            <Icon name="server"/><span>Manual<small>I’ll run the setup command.</small></span>
          </Button>
          <Button type="button" aria-pressed={assisted} onPress={()=>setAssisted(true)}>
            <Icon name="key"/><span>Assistant pairing<small>I’ll approve a 10-minute window.</small></span>
          </Button>
        </div>
        <div className="callout"><Icon name="shield" size={18}/><span>{local?"Local test only. This workspace accepts connections from this computer.":"Only outbound HTTPS reports. The dashboard cannot execute commands on the host."}</span></div>
      </>}
    </>}
    {(step===1||p)&&<>
      {!p&&<>
        <h3 className="stage-heading" tabIndex={-1}>Prepare {values.host}</h3>
        <p>Open the Aligator checkout on {local?"this computer":"the server"} as the unprivileged agent user. Give each project its own new private directory. Replace <code>.aligator-agent</code> in every command with the same directory name for this project.</p>
        {assisted?<PairingSteps/>:<>
          <Command value={'node agent/cli.mjs init --config "$HOME/.aligator-agent/config.json" --endpoint '+endpoint+(local?" --local-http":"")}/>
          <p>This creates a private credential and prints its public fingerprint. This SHA-256 hash identifies the credential without revealing it. No services start. Already initialized? Use <code>digest</code> with the same config.</p>
        </>}
      </>}
      <label>{p?"Replacement fingerprint (optional)":"Public fingerprint"}
        <Input {...field("fingerprint")} required={!p} autoComplete="off" spellCheck={false}
          pattern="[a-f0-9]{64}" placeholder="64 lowercase hex characters" aria-describedby="fingerprint-help"/>
      </label>
      <small id="fingerprint-help">{p?"A different fingerprint revokes the old credential and resumes reporting.":"Compare all 64 characters with the agent console. Never enter the token or the backup key."}</small>
    </>}
    {(step===2||p)&&<>
      {!p&&<>
        <h3 className="stage-heading" tabIndex={-1}>When should Aligator alert you?</h3>
        <div className="review-line">{values.name} · {values.host}<code>{values.fingerprint.slice(0,12)}…</code></div>
      </>}
      <div className="form-grid">
        <label>Heartbeat (seconds)<Input {...field("heartbeatSeconds")} type="number" min={60} max={3600} required/></label>
        <label>Backup deadline (hours)<Input {...field("backupHours")} type="number" min={0} max={720} required/></label>
      </div>
      <small>Match the agent’s interval. Three missed reports trigger an alert. Set the deadline to 0 to disable overdue alerts.</small>
      <div className="presets">
        {backupIntervals.map(([name,hours])=>{
          const deadline=String(hours?hours+deadlineBufferHours:0);
          return <Button key={name} type="button" aria-pressed={values.backupHours===deadline}
            onPress={()=>setValues({...values,backupHours:deadline})}>{name}</Button>;
        })}
      </div>
      <small>Presets allow {deadlineBufferHours} extra hours after the expected backup. Configure the actual schedule and storage on the agent.</small>
      {Number.isInteger(exampleInterval)&&exampleInterval>0&&deadlineHours<=720&&<details>
        <summary>Agent schedule example</summary>
        <p>Only after testing a manual backup and restore, add this section to the agent config and restart the agent. It uses a 03:00 UTC anchor and up to 10 minutes of jitter.</p>
        <Command value={'"schedule": { "hourUtc": 3, "everyHours": '+exampleInterval+', "jitterSeconds": 600, "verifyEveryDays": 7 }'}/>
      </details>}
      {!p&&<div className="callout"><Icon name="shield" size={18}/><span>
        {assisted?"The agent must confirm within 10 minutes. You can revoke approval before it connects.":"Enrollment enables reports for this project. You’ll run the first heartbeat yourself."}
      </span></div>}
    </>}
    {error&&<p role="alert">{error}</p>}
    <footer>
      {p&&!p.revoked&&<Button type="button" className="secondary" onPress={()=>open({kind:"revoke",id:p.id})}>Revoke agent</Button>}
      {p&&<Button type="button" className="link-button bad" onPress={()=>open({kind:"remove",id:p.id})}>Remove</Button>}
      {!p&&step>0&&<Button type="button" className="link-button" onPress={()=>move(step-1)}><Icon name="back" size={17}/>Back</Button>}
      <Button key={step} className="primary" type="submit" isDisabled={busy}>
        {busy?"Saving…":p?"Save changes":step!==2?"Continue":assisted?"Approve for 10 min":"Enroll project"}
      </Button>
    </footer>
  </form>;
}
