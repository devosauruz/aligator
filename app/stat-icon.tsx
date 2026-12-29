import {Icon} from "./icons";

// Recessed surfaces use the same two ink densities as the backup folder.
const shapes = {
  cpu: <>
    <path d="M8 2v4m4-4v4m4-4v4M8 18v4m4-4v4m4-4v4M2 8h4m-4 4h4m-4 4h4m12-8h4m-4 4h4m-4 4h4" stroke="currentColor" strokeWidth="1.8"/>
    <rect x="4" y="4" width="16" height="16" rx="4" opacity=".45"/>
    <rect x="8" y="8" width="8" height="8" rx="2"/>
  </>,
  memory: <>
    <path opacity=".45" d="M1 7a2 2 0 0 1 2-2h18a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v2H1v-2a2 2 0 0 0 0-4Z"/>
    {[4,10,16].map(x=><rect key={x} x={x} y="8" width="4" height="6" rx="1"/>)}
    <path d="M3 16v3h8v-2h2v2h8v-3Z"/>
  </>,
  disk: <>
    <path opacity=".45" d="M2 14 5 5.5A3 3 0 0 1 7.8 4h8.4A3 3 0 0 1 19 5.5l3 8.5Z"/>
    <path fillRule="evenodd" d="M4 12h16a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3v-2a3 3 0 0 1 3-3Zm1 3v2h6v-2Zm13 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/>
  </>,
  clock: <>
    <circle opacity=".45" cx="12" cy="12" r="10.5"/>
    <path d="M12 3v1m0 16v1M3 12h1m16 0h1" stroke="currentColor" strokeWidth="1.2"/>
    <path d="M12 6.5V12l4 2.5" fill="none" stroke="currentColor" strokeWidth="1.9"/>
  </>,
  backup: <>
    <path opacity=".45" d="M6.5 19a5.5 5.5 0 0 1-1-10.9 7 7 0 0 1 13.4 1.1A5 5 0 0 1 18 19Z"/>
    <path d="M12 9 6.5 15h4v6h3v-6h4Z"/>
  </>,
  shield: <>
    <path opacity=".45" d="M11 1.7a3 3 0 0 1 2 0l7 3a2 2 0 0 1 1 2V11q0 7-9 11.5Q3 18 3 11V6.7a2 2 0 0 1 1-2Z"/>
    <path d="M12 8v.1m0 3.5V15" stroke="currentColor" strokeWidth="2.4"/>
  </>,
  tested: <>
    <path opacity=".45" d="M11 1.7a3 3 0 0 1 2 0l7 3a2 2 0 0 1 1 2V11q0 7-9 11.5Q3 18 3 11V6.7a2 2 0 0 1 1-2Z"/>
    <path d="m8 12 2.6 2.6L16.5 9" fill="none" stroke="currentColor" strokeWidth="2.4"/>
  </>,
  failed: <>
    <path opacity=".45" d="M10 3.8a2.3 2.3 0 0 1 4 0l8 13.7a2.3 2.3 0 0 1-2 3.5H4a2.3 2.3 0 0 1-2-3.5Z"/>
    <path d="M12 9v4m0 3.7v.1" stroke="currentColor" strokeWidth="2.5"/>
  </>,
  restore: <>
    <circle opacity=".45" cx="13" cy="13" r="6.5"/>
    <path stroke="currentColor" strokeWidth="2.1" fill="none" d="M5 8a9.5 9.5 0 1 1 0 10M13 10v3l2 1"/>
    <path d="M2 3v7h7Z"/>
  </>,
  database: <>
    <path opacity=".45" d="M3 6v12a9 4 0 0 0 18 0V6Z"/>
    <ellipse cx="12" cy="6" rx="9" ry="4"/>
    <path d="M3 11a9 4 0 0 0 18 0v2a9 4 0 0 1-18 0Z"/>
  </>,
  computer: <>
    <rect x="1" y="3" width="22" height="15" rx="3" opacity=".45"/>
    <path d="M1 14h22v1a3 3 0 0 1-3 3h-6v2h3v2H7v-2h3v-2H4a3 3 0 0 1-3-3Z"/>
  </>,
  server: <>
    {[3,13].map((y,i)=><g key={y} transform={"translate(2 "+y+")"}>
      <rect width="20" height="8" rx="2.5" opacity={i?1:.45}/>
      <path d="M4 4h.1m4 0h.1" stroke={i?"var(--surface)":"currentColor"} strokeWidth="2"/>
    </g>)}
  </>,
  box: <>
    <path d="m12 1 10 5.5-10 5.6L2 6.5Z"/>
    <path d="M2 6.5 12 12v11L2 17.5Z" opacity=".65"/>
    <path d="M22 6.5 12 12v11l10-5.5Z" opacity=".4"/>
  </>,
  pulse: <>
    <rect opacity=".45" x="2" y="3" width="20" height="18" rx="5"/>
    <path d="M1 13h6l3-6 4 10 3-7 2 3h4" stroke="currentColor" strokeWidth="2" fill="none"/>
  </>,
  logs: <>
    <rect opacity=".45" x="3" y="3" width="18" height="19" rx="3"/>
    <path d="M8 10h8m-8 5h5" stroke="currentColor" strokeWidth="2"/>
    <rect x="8" y="1" width="8" height="5" rx="2"/>
  </>,
  sent: <>
    <path opacity=".45" d="M2.5 10 21 2a1 1 0 0 1 1 1L14 21a1 1 0 0 1-2 0l-2.5-7L2.5 12a1 1 0 0 1 0-2Z"/>
    <path d="m9.5 14 12-11-9.7 15Z"/>
  </>,
};

export type StatSymbol = keyof typeof shapes | "folder";

export function StatIcon({name,size=24}:{name:StatSymbol;size?:number}){
  if(name==="folder")return <Icon name="folder" size={size}/>;
  return <svg width={size} height={size} aria-hidden="true" viewBox="0 0 24 24"
    fill="currentColor" strokeLinejoin="round" strokeLinecap="round">{shapes[name]}</svg>;
}
