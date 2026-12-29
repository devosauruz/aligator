export type Schedule = {
  hourUtc: number;
  everyHours: number;
  jitterSeconds: number;
  verifyEveryDays?: number;
};
export type BackupPolicy = {version:1; keep:number; schedule:Schedule|null};
export type Preferences = {
  name:string;
  refreshSeconds:number;
  heartbeatSeconds:number;
  backupHours:number;
  diskPercent:number;
  loadCpuPercent:number;
  loadMemoryPercent:number;
  sampleHours:number;
  historyDays:number;
  notifyBackups:boolean;
  notifyHealth:boolean;
  policy:BackupPolicy;
};
export type InstanceSettings = {revision:number; values:Preferences};
export type WebhookState = "missing" | "invalid" | "configured";
export const refreshOptions = [60,120,300,600,900,3600];
export const defaults:Preferences = {
  name:"Aligator", refreshSeconds:60, heartbeatSeconds:300, backupHours:0,
  diskPercent:90, loadCpuPercent:75, loadMemoryPercent:90,
  sampleHours:48, historyDays:90, notifyBackups:true, notifyHealth:true,
  policy:{version:1, keep:7, schedule:null},
};

function only(value:unknown, names:string):value is Record<string,unknown> {
  const keys=names.split(" ");
  return !!value && typeof value==="object" && !Array.isArray(value) &&
    Object.keys(value).every(key=>keys.includes(key));
}
function integer(n:unknown,min:number,max:number) {
  return typeof n==="number" && Number.isInteger(n) && n>=min && n<=max;
}

export function validPolicy(value:unknown):value is BackupPolicy {
  if (!only(value,"version keep schedule") || value.version!==1 || !integer(value.keep,2,90)) return false;
  const s=value.schedule;
  return s===null || (only(s,"hourUtc everyHours jitterSeconds verifyEveryDays") &&
    integer(s.hourUtc,0,23) && integer(s.everyHours,1,720) && integer(s.jitterSeconds,0,1800) &&
    (s.verifyEveryDays===undefined || integer(s.verifyEveryDays,1,90)));
}

export function validPreferences(value:unknown):value is Preferences {
  return only(value,Object.keys(defaults).join(" ")) &&
    typeof value.name==="string" && value.name===value.name.trim() &&
    /^[^\x00-\x1f\x7f]{1,48}$/u.test(value.name) &&
    typeof value.refreshSeconds==="number" && refreshOptions.includes(value.refreshSeconds) &&
    integer(value.heartbeatSeconds,60,3600) && integer(value.backupHours,0,720) &&
    integer(value.diskPercent,50,100) && integer(value.sampleHours,24,48) &&
    integer(value.loadCpuPercent,1,100) && integer(value.loadMemoryPercent,1,100) &&
    integer(value.historyDays,31,90) && typeof value.notifyBackups==="boolean" &&
    typeof value.notifyHealth==="boolean" && validPolicy(value.policy);
}

// Upgrade saved preferences from before load markers. New writes require the full schema.
export function storedPreferences(value:unknown):Preferences|null {
  if(value && typeof value==="object" && !("loadCpuPercent" in value) && !("loadMemoryPercent" in value)){
    value={loadCpuPercent:defaults.loadCpuPercent,loadMemoryPercent:defaults.loadMemoryPercent,...value};
  }
  return validPreferences(value)?value:null;
}

export function reducesHistory(next:Preferences, current:Preferences) {
  return next.sampleHours<current.sampleHours || next.historyDays<current.historyDays;
}
