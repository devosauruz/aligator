import type {InstanceSettings} from "../lib/settings";
import {createContext, useContext, useEffect, useRef, useState, type ReactNode, type Ref} from "react";
import {Button} from "@heroui/react/button";
import {Card} from "@heroui/react/card";
import {Chip} from "@heroui/react/chip";
import {Input} from "@heroui/react/input";
import {ToggleButtonGroup} from "@heroui/react/toggle-button-group";
import {ToggleButton} from "@heroui/react/toggle-button";
import {Select} from "@heroui/react/select";
import {Label} from "@heroui/react/label";
import {ListBox} from "@heroui/react/list-box";
import {Meter} from "@heroui/react/meter";
import {Tooltip} from "@heroui/react/tooltip";
import {Spinner} from "@heroui/react/spinner";
import {Icon, type IconName} from "./icons";
import {day, hour, type Dashboard, type ServerColor, type History} from "../lib/model";
export {Button,Card,Input,Icon,Spinner};

export function Panel({title,icon,tools,children,className=""}:{
  title:string; icon:IconName; tools?:ReactNode; children:ReactNode; className?:string;
}) {
  return <Card className={"panel "+className}>
    <Card.Header className="panel-header">
      <Card.Title className="panel-title" render={props=><h2 {...props}/>}><Icon name={icon} size={18}/>{title}</Card.Title>
      {tools}
    </Card.Header>
    <Card.Content className="panel-content">{children}</Card.Content>
  </Card>;
}

export function Filters<T extends string>({label,items,value,onChange}:{
  label:string; items:readonly T[]; value:T; onChange:(value:T)=>void;
}) {
  return <ToggleButtonGroup className="tabs" aria-label={label} selectionMode="single" disallowEmptySelection
    selectedKeys={[value]} onSelectionChange={keys=>{
      const selected=items.find(item=>keys.has(item));
      if(selected)onChange(selected);
    }}>
    {items.map(item=><ToggleButton key={item} id={item}>{item}</ToggleButton>)}
  </ToggleButtonGroup>;
}

export function Hint({label,children,side="top"}:{
  label:ReactNode; children:ReactNode; side?:"top"|"right"|"bottom";
}) {
  return <Tooltip delay={160} closeDelay={0}>
    {children}
    <Tooltip.Content placement={side} className="hint">{label}</Tooltip.Content>
  </Tooltip>;
}

// A native slider gives the evenly spaced bins a single keyboard stop and a spoken value.
export function useBinInspector(count:number,edgeAligned=false) {
  const [index,setIndex]=useState(count-1);
  const [show,setShow]=useState(false);
  function inspector(label:string,range:string,result:string,details:string[]=[]) {
    return <>
      <input type="range" min={0} max={count-1} step={1} value={index} aria-label={label}
        aria-valuetext={[range,result,...details].join(". ")}
        onPointerMove={e=>{
          const box=e.currentTarget.getBoundingClientRect();
          const offset=(e.clientX-box.left)/box.width;
          const bin=edgeAligned?Math.round(offset*(count-1)):Math.floor(offset*count);
          setIndex(Math.min(count-1,Math.max(0,bin)));
          setShow(true);
        }}
        onPointerLeave={e=>{if(e.pointerType!=="touch")setShow(false);}}
        onChange={e=>{setIndex(Number(e.target.value));setShow(true);}}
        onFocus={()=>setShow(true)} onBlur={()=>setShow(false)}
        onKeyDown={e=>{if(e.key==="Escape")setShow(false);}}/>
      {show&&<div className="strip-value" aria-hidden="true"><strong>{result}</strong>{range}{details.map(line=><span key={line}>{line}</span>)}</div>}
    </>;
  }
  return {index,show,inspector};
}

// Supreme Regular uses proportional numerals, even with tnum enabled.
// Give each digit the width of a zero (1ch) where values change during inspection.
export function Metric({children}:{children:string|number}) {
  return <span className="metric">{Array.from(String(children),(char,i)=>
    /\d/.test(char)?<span key={i}>{char}</span>:char
  )}</span>;
}

export function Usage({value,label}:{value:number;label:string}) {
  return <Meter className="usage" aria-label={label} value={value} minValue={0} maxValue={100}>
    <Meter.Track className="track"><Meter.Fill/></Meter.Track>
  </Meter>;
}

export const pages = {
  Overview:"overview", Projects:"project", Backups:"backup", Monitoring:"pulse",
  Alerts:"alert", Storage:"storage", Settings:"settings",
} as const satisfies Record<string,IconName>;
export type Page=keyof typeof pages;
export const navigation:Page[]=["Overview","Backups","Storage","Projects","Monitoring","Alerts","Settings"];
export type Popup={kind:"job";job:History}|{kind:"edit";id?:string}|{kind:"remove"|"revoke";id:string};
export type Workspace = {
  data:Dashboard;
  refreshKey:number;
  sample:boolean;
  local:boolean;
  open:(popup:Popup|null)=>void;
  go:(page:Page,id?:string)=>void;
  saveColor:(id:string,color:ServerColor|null)=>Promise<void>;
  saveSettings:(edit:InstanceSettings,confirmPrune:boolean)=>Promise<void>;
  logout:()=>void;
  mutate:(path:string,method:string,body?:unknown)=>Promise<void>;
  acknowledge:(id:string)=>Promise<void>;
  login:()=>void;
};
export const Context=createContext<Workspace|null>(null);
export function useWorkspace(){ return useContext(Context)!; }

export function since(at:number,now:number) {
  const ms = Math.max(0,now-at);
  if (ms<60000) return "Just now";
  if (ms<hour) return Math.floor(ms/60000)+" min ago";
  if (ms<day) return Math.floor(ms/hour)+" hr ago";
  const days = Math.floor(ms/day);
  return days===1?"1 day ago":days+" days ago";
}
export function Time({at}:{at:number}) {
  const {data}=useWorkspace();
  return <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString("en")}>{since(at,data.now)}</time>;
}
export function bytes(n?:number) {
  if (n===undefined) return "—";
  const scale=Math.min(5,Math.max(0,Math.floor(Math.log10(n||1)/3)));
  return Number((n/1000**scale).toFixed(scale?1:0))+" "+["B","KB","MB","GB","TB","PB"][scale];
}
export function uptime(n?:number|null) {
  if (n==null) return "—";
  if (n<3600) return Math.floor(n/60)+" min";
  return (n>=86400? Math.floor(n/86400)+"d ":"")+Math.floor(n/3600)%24+"h";
}
export function Heading({title,action,children}:{title:string;action?:()=>void;children?:ReactNode}) {
  return <div className="heading"><h2>{title}</h2>{children}{action&&
    <Button className="link-button" onPress={action} aria-label={"View all "+title.toLowerCase()}>View all <Icon name="arrow" size={16}/></Button>}</div>;
}
export function Badge({text,tone="neutral"}:{text:string;tone?:"green"|"amber"|"red"|"neutral"}) {
  return <Chip className={"badge "+tone}><span className="dot"/>{text}</Chip>;
}
export function Empty({title,children,icon="backup"}:{title:string; children?:ReactNode;icon?:IconName}) {
  return <Card className="empty"><Icon name={icon} size={24}/><div><h3>{title}</h3>{children}</div></Card>;
}
export function ChoiceSelect({label,options,value,onChange,name,showLabel,hintId,disabled,triggerRef,compact}:{
  label:string; options:readonly {id:string;name:string}[]; value:string; onChange:(value:string)=>void;
  name?:string; showLabel?:boolean; hintId?:string; disabled?:boolean; triggerRef?:Ref<HTMLButtonElement>; compact?:boolean;
}){
  // The visible label is outside the modal focus scope. Other selects inherit the trigger's aria-label.
  const popupLabel=showLabel?label:undefined;
  return <Select name={name} aria-label={showLabel?undefined:label} aria-describedby={hintId}
    isDisabled={disabled} value={value} onChange={key=>{if(key!=null)onChange(String(key));}}>
    {showLabel&&<Label>{label}</Label>}
    <Select.Trigger ref={triggerRef} type="button" className="select-trigger">
      <Select.Value className="select-value"/><Icon name="down" size={14}/>
    </Select.Trigger>
    <Select.Popover aria-label={popupLabel} className={compact?"select-popover compact":"select-popover"}
      placement={compact?"bottom":"bottom end"} offset={5}>
      <ListBox className="select-list" items={options} aria-label={popupLabel}>
        {item=><ListBox.Item className="select-option" id={item.id} textValue={item.name}>
          <span>{item.name}</span><Icon name="check" size={15}/>
        </ListBox.Item>}
      </ListBox>
    </Select.Popover>
  </Select>;
}
export function SelectProject({id,onChange,all=false,label="Filter by project"}:{id:string;onChange:(id:string)=>void;all?:boolean;label?:string}) {
  const {data}=useWorkspace();
  const options=all?[{id:"all",name:"All projects"},...data.projects]:data.projects;
  return <ChoiceSelect label={label} options={options} value={id||"all"} onChange={key=>onChange(key==="all"?"":key)}/>;
}
export function Modal({title,close,children}: {title:string;close:()=>void;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const el=ref.current!;
    const trigger=document.activeElement;
    el.showModal();
    return ()=>{
      el.close();
      queueMicrotask(()=>{
        if(trigger instanceof HTMLElement&&trigger.isConnected&&!document.querySelector("dialog[open]"))
          trigger.focus({preventScroll:true});
      });
    };
  },[]);
  return <dialog ref={ref} aria-labelledby="modal-heading" onCancel={close} onClick={e=>{
    if (e.target===ref.current) close();
  }}><div className="dialog-body">
    <header><h2 id="modal-heading">{title}</h2><Button className="circle" aria-label="Close" onPress={close}><Icon name="close"/></Button></header>
    {children}
  </div></dialog>;
}
export function Command({value}:{value:string}) {
  const [copied,setCopied]=useState(false);
  const code=useRef<HTMLElement>(null);
  return <div className="command"><code ref={code}>{value}</code><Button className="circle" aria-label={copied?"Copied":"Copy command"} onPress={async()=>{
    try{await navigator.clipboard.writeText(value);setCopied(true);setTimeout(()=>setCopied(false),1800);}
    catch {window.getSelection()?.selectAllChildren(code.current!);}
  }}><Icon name={copied?"check":"copy"} size={17}/></Button></div>;
}
