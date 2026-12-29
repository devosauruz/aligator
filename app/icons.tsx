import type {ServerColor} from "../lib/model";

// The local sprite contains static, attributed Pluton glyphs. Aligator's logo is separate.
const symbols = {
  overview:"dashboard", backup:"plans", storage:"storages", project:"sources", settings:"settings",
  pulse:"performance", alert:"notification", logs:"logs", shield:"check-shield", trend:"trend",
  computer:"computer", server:"server", box:"container", cpu:"cpu", memory:"memory", disk:"storage-disk",
  folder:"plan-backup", restore:"restore", clock:"clock", logout:"logout", arrow:"arrow-right",
  refresh:"reload", search:"search", key:"key", copy:"copy", passed:"check-circle", check:"check",
  close:"close", down:"caret-down",
};

const lines = {
  external:"M6 18 18 6M6 6h12v12",
  failed:"M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9l6 6M9 15l6-6",
  warning:"M10 4a2.3 2.3 0 0 1 4 0l8 14a2 2 0 0 1-2 3H4a2 2 0 0 1-2-3ZM12 9v4m0 3.5v.1",
  plus:"M5 12h14M12 5v14", menu:"M3 6h18M3 12h18M3 18h18",
  next:"m9 6 6 6-6 6", back:"M20 12H4m6-6-6 6 6 6",
  flask:"M9 3h6M10 3v6L3 19q-1 2 2 2h14q3 0 2-2L14 9V3M7 14h10",
};
export type IconName = keyof typeof symbols | keyof typeof lines;

export function Icon({name, size=18}: {name: IconName; size?: number}) {
  const props = {width:size, height:size, "aria-hidden":true};
  if (name in symbols) return <svg {...props}>
    <use href={"/ui-icons.svg#"+symbols[name as keyof typeof symbols]}/>
  </svg>;
  return <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={lines[name as keyof typeof lines]}/>
  </svg>;
}

export function Logo() {
  return <span className="brand"><img src="/aligator.svg" alt="" width="36" height="32"/><span>Aligator</span></span>;
}

export function ProjectMark({color}:{color?:ServerColor|null}) {
  return <span className="project-mark" data-server-color={color} title={color?color+" server color":undefined}><Icon name="server" size={23}/></span>;
}
