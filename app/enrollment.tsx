import {useState} from "react";
import {Button,Card,Heading,Icon,Command, useWorkspace} from "./shared";

function pairCommand(step:"plan"|"prepare"|"confirm",local:boolean) {
  return 'node agent/pair.mjs '+step+' --config "$HOME/.aligator-agent/config.json" --endpoint '+location.origin+(local?" --local-http":"");
}

export function PairingSteps() {
  const {local}=useWorkspace();
  return <div className="pairing">
    <p>Ask the assistant to run the read-only plan and stop for your review.</p>
    <Command value={pairCommand("plan",local)}/>
    <p>Check the instance address and directory. Only authorize this next command if you agree to create a private credential and monitoring config on the host.</p>
    <Command value={pairCommand("prepare",local)}/>
    <small>Preparation prints the public fingerprint. It starts no services and sends no reports. Leave the config unchanged until pairing is confirmed.</small>
  </div>;
}

export function Approvals(){
  const {data,mutate,local}=useWorkspace();
  const [error,setError]=useState("");
  if (!data.pending.length) return null;
  return <section className="approvals">
    <Heading title="Pending pairings"/>
    {data.pending.map(a=><Card key={a.id} className="approval">
      <div>
        <h3>{a.name} · {a.host}</h3>
        <small>Approved by {a.approvedBy} · Fingerprint {a.prefix}…</small>
        <p>On the agent, use the exact config path from <code>prepare</code> and run <code>confirm</code> by <strong>{new Date(a.expires).toLocaleTimeString("en")}</strong>. Refresh to see the project.</p>
        <Command value={pairCommand("confirm",local)}/>
      </div>
      <Button className="secondary bad" onPress={()=>mutate("enrollments/"+a.id,"DELETE").catch(e=>setError(e.message))}>
        <Icon name="close" size={15}/>Revoke approval
      </Button>
    </Card>)}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
