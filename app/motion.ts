import {useLayoutEffect, useRef} from "react";
import {gsap} from "gsap";
import {navigation, type Page} from "./shared";

const clear = "transform,opacity,filter";
const direction = (from:Page,to:Page) => navigation.indexOf(to)>navigation.indexOf(from)?1:-1;

// Move only the first visible surfaces. Tables and long lists stay anchored.
function visibleLayers(main:HTMLElement) {
  return Array.from(main.querySelectorAll<HTMLElement>(".card, .heading, .filters, .host-head, .stats:not(.inset)"))
    .map(element=>({element,rect:element.getBoundingClientRect()}))
    .filter(({rect})=>rect.bottom>0 && rect.top<innerHeight && rect.height>0 && rect.height<=innerHeight)
    .sort((a,b)=>a.rect.top-b.rect.top)
    .slice(0,8).map(item=>item.element);
}

function revealDashboard(timeline:gsap.core.Timeline,main:HTMLElement) {
  // A single mask reveals both outcomes in their true proportions. Never count
  // through invented percentages or stretch the curve to simulate new data.
  const sweep=main.querySelector("#rate-sweep path");
  if(sweep&&main.querySelector(".gauge g")){
    timeline.from(sweep,{strokeDashoffset:100,duration:.66,ease:"power2.inOut",clearProps:"strokeDashoffset"},.08);
  }
  const bars=main.querySelectorAll(".weekly .stack");
  if(bars.length&&bars[0].getBoundingClientRect().top<innerHeight){
    timeline.from(bars,{
      opacity:0,y:5,duration:.28,stagger:.048,ease:"power2.out",clearProps:"transform,opacity",
    },.09);
  }
  const trend=main.querySelector(".volume-plot svg");
  if(trend&&trend.getBoundingClientRect().top<innerHeight){
    timeline.fromTo(trend,{clipPath:"inset(0% 100% 0% 0%)"},{
      clipPath:"inset(0% 0% 0% 0%)",duration:.59,ease:"power2.inOut",clearProps:"clipPath",
    },.16);
  }
}

export function usePageMotion(page:Page,ready:boolean,serverId:string) {
  const shell=useRef<HTMLDivElement>(null);
  const previous=useRef<Page|null>(null);
  const lastChange=useRef(0);

  useLayoutEffect(()=>{
    const root=shell.current;
    const main=root?.querySelector("main");
    if(!ready||!root||!main){
      previous.current=null;
      return;
    }
    const from=previous.current;
    previous.current=page;
    const reduce=window.matchMedia("(prefers-reduced-motion: reduce)");
    const intro=from===null;
    const now=performance.now();
    const rapid=!intro&&now-lastChange.current<180;
    lastChange.current=now;
    if(reduce.matches||document.hidden||rapid)return;

    const mobile=window.innerWidth<=850;
    const sign=intro||serverId?1:direction(from,page);
    const layers=visibleLayers(main);
    const title=main.querySelector("h1")!;
    const enter=gsap.timeline({defaults:{ease:"power3.out"}});
    if(intro){
      enter.from(root.querySelector(mobile?".mobile-header .brand img":".sidebar .brand img"),{
        scale:.68,y:10,rotation:-14,opacity:0,duration:.65,ease:"back.out(1.65)",clearProps:clear,
      },0);
      if(!mobile)enter.from(root.querySelectorAll(".sidebar nav a"),{
        opacity:0,x:-12,duration:.48,stagger:.04,clearProps:clear,
      },.08);
    }else if(!mobile&&from!==page){
      const marker=root.querySelector(".sidebar .nav-marker");
      const prior=root.querySelector(`.sidebar a[href="#${from}"]`);
      if(marker&&prior){
        const dy=prior.getBoundingClientRect().top-marker.parentElement!.getBoundingClientRect().top;
        enter.from(marker,{y:dy,scaleY:1.65,duration:.3,ease:"power3.inOut",clearProps:"transform"},0);
      }
    }
    // The title carries the directional blur. Data stays readable and interactive
    // from the first frame, with no exit animation delaying the next route.
    enter.from(title,{
      opacity:.72,y:sign*7,filter:"blur(3px)",duration:.22,clearProps:clear,
    },0);
    if(layers.length)enter.from(layers,{
      opacity:intro ? 0.78 : 0.9,y:sign*(intro?10:5),
      duration:intro ? 0.42 : 0.26,stagger:{amount:intro ? 0.12 : 0.045},
      ease:"power3.out",clearProps:"transform,opacity",
    },0);
    if(intro&&page==="Overview")revealDashboard(enter,main);

    const settle=()=>{enter.progress(1);};
    main.addEventListener("focusin",settle);
    main.addEventListener("pointerdown",settle);
    reduce.addEventListener("change",settle);
    document.addEventListener("visibilitychange",settle);
    return ()=>{
      main.removeEventListener("focusin",settle);
      main.removeEventListener("pointerdown",settle);
      reduce.removeEventListener("change",settle);
      document.removeEventListener("visibilitychange",settle);
      enter.revert();
    };
  },[page,ready,serverId]);

  return shell;
}
