import type {CSSProperties} from "react";
import {hour,type Project} from "../lib/model";
import {binCount,binMs,type LoadBin} from "../lib/window";
import type {Preferences} from "../lib/settings";
import {useBinInspector,useWorkspace} from "./shared";

const timeLabel=(n:number)=>new Date(n).toLocaleString("en",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});

function loadState(bin:LoadBin|null|undefined,limits:Preferences){
  if(!bin)return "unknown";
  if((bin.cpu!=null&&bin.cpu>=limits.loadCpuPercent)||(bin.memory!=null&&bin.memory>=limits.loadMemoryPercent))return "high";
  if(bin.cpu==null||bin.memory==null)return "partial";
  return "below";
}
function peak(title:string,value:number|null,count:number){
  return title+(value==null?" unavailable":" peak "+value+"% ("+count+(count===1?" reading)":" readings)"));
}

export function RunStrip({p,detailed=false}:{p:Project;detailed?:boolean}){
  const {data:{backupWindow,loadWindow,now,settings},sample}=useWorkspace();
  const {index,show,inspector}=useBinInspector(binCount);
  const history=backupWindow[p.id]??[];
  const loads=loadWindow?.[p.id]??[];
  const at=now-(binCount-index)*binMs;
  const bin=history[index];
  const limits=settings.values;
  const retention=sample?24:limits.sampleHours;
  const load=loads[index];
  const high=loadState(load,limits)==="high";
  const outcome=bin&&(bin.ok||bin.failed)?bin.ok+" passed · "+bin.failed+" failed":"No backup reports";
  const windowLabel=timeLabel(at)+" – "+timeLabel(at+binMs);
  const loadInfo=load?[
    high?"Heavy load observed":"No high readings observed",
    peak("CPU",load.cpu,load.cpuCount),peak("Memory",load.memory,load.memoryCount),
  ]:["Load unavailable",at+binMs<=now-retention*hour?sample?"Outside demo readings":"Outside metric retention":"No CPU or memory readings"];

  const intervals=Array.from({length:binCount},(_,i)=>{
    const backup=history[i];
    const reading=loads[i];
    return {
      outcome:backup?.failed?"failure":backup?.ok?"success":"missing",
      attributes:{
        "data-active":index===i&&show,
        "data-load":loadState(reading,limits),
        "data-partial":!!reading&&(reading.cpu==null||reading.memory==null),
      }
    };
  });
  const partial=intervals.some(item=>item.attributes["data-partial"]);
  const backups=<div className="runs" aria-hidden="true">
    {intervals.map(({outcome,attributes},i)=><span key={i} {...attributes} className={outcome}/>)}
  </div>;
  const style={"--bins":binCount} as CSSProperties;
  const control=inspector(p.name+" backups and server load, 6-hour intervals, oldest first",windowLabel,outcome,loadInfo);
  if(!detailed)return <div className="run-inspector" style={style}>{backups}{control}</div>;

  return <figure className="server-timeline">
    <div className="run-inspector" style={style}>
      <div className="track-key">
        <strong>Backups</strong>
        <span><i className="success"/>Passed</span>
        <span><i className="failure"/>Any failure</span>
        <span><i className="missing"/>No report</span>
        <small>7 days · 6h intervals</small>
      </div>
      {backups}
      <div className="track-key">
        <strong>Load</strong>
        <span><i data-load="high"/>Heavy</span>
        <span><i data-load="below"/>Below limit</span>
        <span><i data-load="unknown"/>No readings</span>
        {partial&&<span><i data-partial="true"/>One metric missing</span>}
        <small>Heavy if CPU ≥{limits.loadCpuPercent}% or memory ≥{limits.loadMemoryPercent}%</small>
      </div>
      <div className="load-track" aria-hidden="true">
        {intervals.map(({attributes},i)=><span key={i} {...attributes}/>)}
      </div>
      {control}
    </div>
    <div className="track-axis" aria-hidden="true">
      <span>7d ago</span>{[6,5,4,3,2,1].map(day=><span key={day}>{day}d</span>)}<span>Now</span>
    </div>
    <figcaption>{sample?"Demo load covers 24h.":"Readings retained for up to "+retention+"h."} Sampling can miss spikes.</figcaption>
  </figure>;
}

export function RunLegend(){
  const {data:{settings:{values:limits}}}=useWorkspace();
  return <div className="run-legend">
    <div><strong>7 days · 6h per bar</strong>
      <span><i className="success"/>Passed</span><span><i className="failure"/>Any failure</span><span><i className="missing"/>No backup report</span>
    </div>
    <div><strong>Above each bar</strong>
      <span><i data-load="high"/>Heavy load · CPU ≥ {limits.loadCpuPercent}% or memory ≥ {limits.loadMemoryPercent}%</span>
      <span><i data-load="below"/>Below thresholds</span>
      <span><i data-load="partial"/>Hollow · one metric missing</span>
      <span><i data-load="unknown"/>No readings</span>
    </div>
  </div>;
}
