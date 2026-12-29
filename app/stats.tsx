import type {ReactNode} from "react";
import {StatIcon, type StatSymbol} from "./stat-icon";

type StatProps = {
  icon:StatSymbol;
  label:string;
  value:ReactNode;
  detail?:ReactNode;
  tone?:"muted"|"failure"|"warning"|"passed";
  percent?:number;
};

export function Stat({icon,label,value,detail,tone,percent}:StatProps){
  return <div className="stat" data-tone={tone} data-symbol={icon}>
    <dt>
      <span className="stat-art" aria-hidden="true">
        <StatIcon name={icon} size={30}/>
        {percent!=null&&<svg className="stat-ring" viewBox="0 0 64 64" fill="none" strokeWidth="4" aria-hidden="true">
          <circle cx="32" cy="32" r="29" stroke="var(--stroke)"/>
          {percent>0&&<circle cx="32" cy="32" r="29" stroke="currentColor" transform="rotate(-90 32 32)"
            pathLength="100" strokeDasharray={percent+" 100"}/>}
        </svg>}
      </span>
      {label}
    </dt>
    <dd><span className="stat-value">{value}</span>{detail!=null&&<small>{detail}</small>}</dd>
  </div>;
}
