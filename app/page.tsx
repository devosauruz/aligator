"use client";

import {useState,useEffect,useRef,useCallback} from "react";
import {dashboard,request,RequestError,signIn} from "../lib/api";
import {Settings} from "./settings";
import {demo,refreshDemo,saveDemoColor,saveDemoSettings} from "../lib/demo";
import {type Dashboard} from "../lib/model";
import {Link} from "@heroui/react/link";
import {Popover} from "@heroui/react/popover";
import {Logo} from "./icons";
import {Icon,Button,Card,Empty,Hint,Spinner,Context,useWorkspace,navigation,pages,type Page,type Popup,Modal} from "./shared";
import {Projects} from "./overview";
import {DashboardView} from "./dashboard";
import {History,Alerts,Storage} from "./records";
import {Monitoring} from "./monitoring";
import {Approvals} from "./enrollment";
import {usePageMotion} from "./motion";
import {Dialogs} from "./dialogs";

function Navigation({logout,active}:{logout:()=>void;active:Page}) {
  const {data,go,sample,login,local}=useWorkspace();
  const count=data.alerts.filter(a=>!a.resolved).length;
  const action=sample?"Open workspace":"Sign out";
  return <>
    <nav aria-label="Dashboard">
      {navigation.map(name=>{
        const label=name==="Overview"?"Dashboard":name;
        return <Hint key={name} side="right" label={label}>
          <Link href={"#"+name} aria-label={label} aria-current={active===name?"page":undefined}
            onPress={()=>{if(active===name)go(name);}}>
            <Icon name={pages[name]} size={name==="Backups"?27:name==="Projects"?22:24}/>
            {active===name&&<span className="nav-marker" aria-hidden="true"/>}
            <span className="nav-label">{label}</span>
            {name==="Alerts"&&count>0&&<span className="count">{count}</span>}
          </Link>
        </Hint>;
      })}
    </nav>
    <div className="account">
      <div className="profile">
        <strong>{sample?"Demo workspace":local?"Local workspace":"Operator"}</strong>
        <small>{sample?"Sample reports":data.email}</small>
      </div>
      <Hint side="right" label={action}>
        <Button className="workspace-action" data-login={sample} aria-label={action} onPress={sample?login:logout}>
          <Icon name="logout" size={23}/><span className="nav-label">{action}</span>
        </Button>
      </Hint>
    </div>
  </>;
}

function WorkspaceMenu() {
  const {local,sample,login,data,go}=useWorkspace();
  const [expanded,setExpanded]=useState(false);
  if(!local&&!sample)return null;
  return <Popover isOpen={expanded} onOpenChange={setExpanded}>
    <Button className="demo">{sample?"Demo data":"Local data"}<Icon name="down" size={13}/></Button>
    <Popover.Content className="workspace-popover" placement="bottom end" offset={7}>
      <Popover.Dialog>
        <Popover.Heading>{sample?"Demo workspace":"Local workspace"}</Popover.Heading>
        <p>{sample?"These reports are examples. Open a separate local workspace to pair an agent.":data.email+" · Simulated sign-in on this computer."}</p>
        <Button className="link-button" onPress={()=>{
          setExpanded(false);
          if(sample)void login();
          else go("Settings");
        }}>{sample?"Open workspace":"Settings"} <Icon name="arrow" size={15}/></Button>
      </Popover.Dialog>
    </Popover.Content>
  </Popover>;
}

function PageHeader({page,server,pending,refresh}:{page:Page;server?:string;pending:boolean;refresh:()=>void}){
  const {open,go,data}=useWorkspace();
  const alerts=data.alerts.filter(a=>!a.resolved).length;
  return <div className={server?"top server-title":"top"}>
    {server?<><Link href="#Projects" className="link-button"><Icon name="back"/>Projects</Link>
      <h1 tabIndex={-1}>{server}</h1></>:<h1><Icon name={pages[page]} size={23}/>{page==="Overview"?"Dashboard":page}</h1>}
    {page==="Projects"&&!server&&<Button className="primary add" aria-label="Add project" onPress={()=>open({kind:"edit"})}>
      <Icon name="plus" size={16}/><span>Add project</span>
    </Button>}
    <div className="actions">
      <WorkspaceMenu/>
      {page!=="Projects"&&<Hint label="Add project">
        <Button className="icon-only" aria-label="Add project" onPress={()=>open({kind:"edit"})}><Icon name="plus" size={21}/></Button>
      </Hint>}
      <Hint label="Refresh reports"><Button className="icon-only refresh" aria-label="Refresh reports" isDisabled={pending}
        onPress={refresh}>{pending?<Spinner/>:<Icon name="refresh" size={19}/>}</Button></Hint>
      <Hint label={alerts+(alerts===1?" open alert":" open alerts")}><Button className="icon-only alert-link" aria-label="View all open alerts" onPress={()=>go("Alerts")}>
        <Icon name="alert" size={20}/>{alerts>0&&<span className="count">{alerts}</span>}
      </Button></Hint>
    </div>
  </div>;
}

function Content({page,project}:{page:Page;project:string}) {
  const {data,open}=useWorkspace();
  // A draft can survive navigation, but never a workspace or identity change.
  const [draft,setDraft]=useState<Dashboard["settings"]|null>(null);
  useEffect(()=>{
    if(!draft)return;
    const warn=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[!!draft]);
  if (page==="Settings") return <Settings section={project} draft={draft} setDraft={setDraft}/>;
  if (!data.projects.length && data.pending.length) return null;
  if (!data.projects.length) return <Empty title="No projects yet" icon="project">
    <p>Connect one agent to start receiving reports. You can monitor the server first and enable backups later.</p>
    <Button className="primary" onPress={()=>open({kind:"edit"})}><Icon name="plus" size={16}/>Add project</Button>
  </Empty>;
  switch(page){
    case "Overview":return <><DashboardView/><Projects compact/></>;
    case "Projects":return <Projects id={project}/>;
    case "Backups":return <History key={project} project={project}/>;
    case "Monitoring":return <Monitoring key={project} project={project}/>;
    case "Alerts":return <Alerts key={project} resolved={project==="resolved"}/>;
    case "Storage":return <Storage/>;
  }
}

export default function App(){
  const [refreshKey,setRefreshKey]=useState(0);
  const [data,setData]=useState<Dashboard|null>(null);
  const [local,setLocal]=useState(false);
  const [pending,setPending]=useState(true);
  const [error,setError]=useState("");
  const [denied,setDenied]=useState(false);
  const [page,setPage]=useState<Page>("Overview");
  const [project,setProject]=useState("");
  const [popup,open]=useState<Popup|null>(null);
  const [mobile,setMobile]=useState(false);
  const generation=useRef(0);
  const sample=data?.email==="";
  const serverId=page==="Projects"?project:"";
  const server=serverId&&data?.projects.find(p=>p.id===serverId)?.name;
  const shell=usePageMotion(page,!!data,serverId);
  const sync=useCallback(async()=>{
    const current=++generation.current;
    setPending(true);
    try{
      const next=await dashboard();
      if(current!==generation.current)return;
      setLocal(location.hostname==="127.0.0.1");
      setData(next??demo(Date.now()));setError("");
      if(!next){
        open(null);setMobile(false);
        return;
      }
      const returnSection=sessionStorage.getItem("return-settings");
      if(returnSection){
        sessionStorage.removeItem("return-settings");
        location.hash="Settings/"+returnSection;
      }
      if(sessionStorage.getItem("start-project")){
        sessionStorage.removeItem("start-project");
        open({kind:"edit"});
      }
    }catch(e){
      if(current!==generation.current)return;
      if(e instanceof RequestError&&(e.status===401||e.status===403)){
        setData(null);setLocal(false);
        setError(e.status===403?e.message:"");open(null);setMobile(false);
      }else setError((e as Error).message);
    }finally{if(current===generation.current)setPending(false);}
  },[]);
  useEffect(()=>{
    setDenied(new URLSearchParams(location.search).has("auth"));
    function route(){
      const [target,...params]=location.hash.slice(1).split("/");
      const next=Object.hasOwn(pages,target)?target as Page:"Overview";
      setMobile(false);open(null);
      setPage(next);
      setProject(params.join("/"));
      window.scrollTo(0,0);
    }
    route();
    void sync();
    window.addEventListener("hashchange",route);
    return ()=>window.removeEventListener("hashchange",route);
  },[sync]);
  useEffect(()=>{
    if(!data||sample)return;
    const refresh=()=>{if(document.visibilityState==="visible")void sync();};
    const timer=setInterval(refresh,data.settings.values.refreshSeconds*1000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
  },[sync,sample,data?.settings.values.refreshSeconds]);
  useEffect(()=>{
    const name=data?.settings.values.name;
    document.title=name ? (server||(page==="Overview"?"Dashboard":page))+" · "+name : "Aligator";
  },[page,server,data?.settings.values.name]);

  function go(next:Page,id?:string){
    location.hash=next+(id?"/"+id:"");
    setMobile(false);open(null);
  }
  async function mutate(path:string,method:string,body?:unknown) {
    if(sample)throw new Error("Open the workspace to save changes.");
    const response=await request<{id?:string}>("v1/"+path,method,body);
    open(null);
    await sync();
    if(path==="enrollments")go("Overview");
    if(path==="projects"&&response.id)go("Projects",response.id);
    if(method==="DELETE"&&path==="projects/"+serverId)go("Projects");
  }
  async function login(){
    setDenied(false);
    try{await signIn();}catch(e){setError((e as Error).message);open(null);}
  }
  async function logout(){
    try{await request("auth/sign-out","POST",{});location.replace("/");}
    catch {setError("Sign-out failed. Check your connection and retry.");}
  }
  if(!data) return <main className="access"><Card>
    <Logo/>
    {pending?<div className="waiting" role="status"><Spinner/>Checking access…</div>:<>
      <h1>{error?"Dashboard unavailable":"Sign in"}</h1>
      <p>{error||(denied?"Access denied. Use an authorized Google account.":"Use the Google account authorized for this instance.")}</p>
      <Button className="primary" onPress={error?sync:login}>{error?"Try again":"Sign in with Google"}</Button>
    </>}
  </Card></main>;

  return <Context.Provider value={{refreshKey,data,sample,local,go,open,mutate,login,logout,saveColor:async (id,color)=>{
      if(sample)saveDemoColor(id,color);
      else await request("v1/projects/"+id+"/color","PUT",{color});
      setData(current=>current&&current.email===data.email?{
        ...current,projects:current.projects.map(p=>p.id===id?{...p,color}:p),
      }:current);
      if(!sample)await sync();
    },saveSettings:async (edit,confirmPrune)=>{
      if(sample){
        saveDemoSettings(edit);
        setData(refreshDemo(data,data.now));
        return;
      }
      const saved=await request<Dashboard["settings"]>("v1/settings","PUT",{...edit,confirmPrune});
      setData(current=>current&&current.email===data.email?{...current,settings:saved}:current);
      await sync();
    },acknowledge:async id=>{
    if(!sample)return mutate("alerts/"+id+"/acknowledge","POST",{});
    setData({...data,alerts:data.alerts.map(a=>a.id===id?{...a,acknowledged:data.now}:a)});
  }}}>
    <div ref={shell} className="shell">
      <a className="skip" href="#content" onClick={e=>{e.preventDefault();document.getElementById("content")?.focus();}}>Skip to content</a>
      <aside className="sidebar"><Logo/><Navigation active={page} logout={logout}/></aside>
      <header className="mobile-header"><Logo/><Button className="circle" aria-label="Open navigation" onPress={()=>setMobile(true)}><Icon name="menu"/></Button></header>
      <main id="content" tabIndex={-1}>
        <PageHeader page={page} server={server} pending={pending} refresh={()=>{
          setRefreshKey(refreshKey+1);
          if(sample)setData(refreshDemo(data,Date.now()));
          else void sync();
        }}/>
        {(error||denied)&&<div className="banner" role="alert">{error||"Access denied. Use an authorized identity."}
          {!sample&&<> Last loaded {new Date(data.now).toLocaleTimeString("en")}. Displayed reports may be stale.</>}</div>}
        <Approvals/>
        <Content key={data.email} page={page} project={project}/>
      </main>
      {mobile&&<Modal close={()=>setMobile(false)} title="Menu"><Navigation active={page} logout={logout}/></Modal>}
      {popup&&<Dialogs key={popup.kind} popup={popup}/>}
    </div>
  </Context.Provider>;
}
