import {useState,useLayoutEffect,useRef} from "react";
import {backupState,recoveryState,serverState,type Project} from "../lib/model";
import {Link} from "@heroui/react/link";
import {RunStrip,RunLegend} from "./run-strip";
import {ServerPage} from "./server";
import {ProjectMark} from "./icons";
import {Icon,Button,Card,Time,Heading,Empty,Badge,Input,useWorkspace,bytes} from "./shared";

function ProjectCard({p}:{p:Project}) {
  const {data:{now}}=useWorkspace();
  const health=serverState(p,now);
  const backup=backupState(p,now);
  const recovery=recoveryState(p);
  const failed=backup==="Failed"||backup==="Overdue";
  return <Card className="project-card">
    <Link className="project-head" href={"#Projects/"+p.id} aria-label={"View server for "+p.name}>
      <ProjectMark color={p.color}/><span><strong>{p.name}</strong><small>{p.host}</small></span>
    </Link>
    <Badge text={health} tone={health==="Online"?"green":health==="Waiting"?"neutral":"amber"}/>
    <span className="project-size"><Icon name="disk" size={15}/>{bytes(p.success?.bytes)}</span>
    <span className="project-result">
      <strong className={failed?"bad":""}>{failed?"Backup "+backup.toLowerCase():backup==="Successful"?"Backup passed":backup}</strong>
      <small>{p.success?<>Last success <Time at={p.success.at}/></>:"No success yet"}</small>
    </span>
    <span className={"recovery "+(recovery==="Restore failed"?"bad":"")}>
      <Icon name="shield" size={15}/>{p.success?recovery:"No snapshot"}
    </span>
    <RunStrip p={p}/>
    <span className="icon-only" aria-hidden="true"><Icon name="next" size={16}/></span>
  </Card>;
}

export function Projects({compact=false,id=""}:{compact?:boolean;id?:string}) {
  const {data,go}=useWorkspace();
  const [search,setSearch]=useState("");
  const lastServer=useRef("");
  useLayoutEffect(()=>{
    const previous=lastServer.current;
    lastServer.current=id;
    if(!id&&previous){
      const link=document.querySelector<HTMLElement>('.project-head[href="#Projects/'+CSS.escape(previous)+'"]');
      link?.focus({preventScroll:true});
      link?.scrollIntoView({block:"nearest"});
    }
  },[id]);
  if(id)return <ServerPage key={id} id={id}/>;
  const visible=compact?data.projects.slice(0,3):data.projects.filter(p=>(p.name+" "+p.host).toLowerCase().includes(search.trim().toLowerCase()));
  const online=data.projects.filter(p=>serverState(p,data.now)==="Online").length;
  return <section className="projects">
    {compact?<Heading title="Projects" action={()=>go("Projects")}/>:
      <div className="filters"><label className="search"><Icon name="search" size={15}/>
        <Input placeholder="Find a project or server" aria-label="Find a project or server" value={search} onChange={e=>setSearch(e.target.value)}/>
      </label><span>{online} of {data.projects.length} servers online</span></div>}
    {visible.length?<><div className="project-grid">{visible.map(p=><ProjectCard p={p} key={p.id}/>)}</div>
      <RunLegend/></>:<Empty title="No matching projects" icon="search">Try another project or server name.</Empty>}
  </section>;
}
