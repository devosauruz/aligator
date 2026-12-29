import type {Project} from "../lib/model";
import {Panel,Time,useWorkspace} from "./shared";

export function NetworkReport({p,stale}:{p:Project;stale:boolean}){
  const {sample}=useWorkspace();
  const report=p.heartbeat?.network;
  const addresses=report?.addresses;
  const ports=report?.listeners;
  const platform=report&&({linux:"Linux",darwin:"macOS",other:"Other OS"} as const)[report.platform];
  return <Panel className="network-report" title="Network & ports" icon="server"
    tools={report&&<small>{sample?"Demo fixture":"Reported"} · <Time at={p.heartbeat!.at}/></small>}>
    {stale&&report&&<small className="amber">Stale report · Addresses and ports may have changed.</small>}
    {report?.truncated&&<small className="amber">Partial inventory · Some addresses or sockets may be missing.</small>}
    {!report?<p>
      {report===null?"Network inventory unavailable. The agent could not include the report.":p.heartbeat?
        "IP addresses and local ports unavailable. Network inventory is opt-in on the agent.":"IP addresses and local ports unavailable. Waiting for a heartbeat."}
      {" "}External reachability is unknown.
    </p>:<>
      <div className="network-grid">
        <dl>
          <dt>System</dt><dd>{platform} · {report.arch==="other"?"Other architecture":report.arch}</dd>
          <dt>Interface IPs</dt>
          <dd>{addresses==null?"Unavailable":addresses.length?addresses.map(ip=><span key={ip}>{ip}</span>):"None reported"}</dd>
        </dl>
        {ports?.length?<table aria-label="Local ports reported by the agent">
          <thead><tr><th scope="col">Port</th><th scope="col">Local bind</th><th scope="col">External<span className="sr-only"> reachability</span></th></tr></thead>
          <tbody>{ports.map(({protocol,address,port})=><tr key={protocol+"/"+address+"/"+port}>
            <th scope="row">{port} <small>{protocol.toUpperCase()}</small></th>
            <td>{address}</td><td>Unknown</td>
          </tr>)}</tbody>
        </table>:<p>{ports==null?report.platform==="linux"?"Local port inventory unavailable.":"Local port inventory requires Linux.":
          "No TCP listeners or unconnected UDP bindings reported."} External reachability is unknown.</p>}
      </div>
      <small>The agent sees local TCP listeners and UDP bindings. A bind to 0.0.0.0 or :: alone says nothing about firewall or public access. No external probes run.</small>
    </>}
  </Panel>;
}
