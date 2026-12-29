import { defaults, reducesHistory, storedPreferences, validPreferences, type InstanceSettings, type WebhookState } from "../lib/settings";
import { ApiError } from "./validation";

export function webhookState(value?:string):WebhookState {
  if (!value) return "missing";
  if (!URL.canParse(value)) return "invalid";
  const url=new URL(value);
  return url.protocol==="https:" && !url.username && !url.password ? "configured" : "invalid";
}

export async function instanceSettings(db:D1Database):Promise<InstanceSettings> {
  const row=await db.prepare("SELECT revision,preferences FROM instance_settings WHERE id=1")
    .first<{revision:number; preferences:string|null}>();
  if (!row) throw new ApiError(503,"Instance settings are unavailable.");
  const values=row.preferences===null ? defaults : storedPreferences(JSON.parse(row.preferences));
  if (!values) throw new ApiError(503,"Check the stored settings.");
  return {revision:row.revision,values};
}

export async function saveSettings(db:D1Database, body:Record<string,unknown>):Promise<InstanceSettings> {
  const {revision,values,confirmPrune}=body;
  if (Object.keys(body).some(key=>!["revision","values","confirmPrune"].includes(key)) ||
      typeof revision!=="number" || !Number.isSafeInteger(revision) || revision<0 || !validPreferences(values) ||
      (confirmPrune!==undefined && typeof confirmPrune!=="boolean")) {
    throw new ApiError(400,"Check the settings and allowed ranges.");
  }
  const current=await instanceSettings(db);
  const conflict=new ApiError(409,"Another operator changed these settings. Reload before saving.");
  if (revision!==current.revision) throw conflict;
  if (reducesHistory(values,current.values) && confirmPrune!==true) {
    throw new ApiError(400,"Confirm the shorter history before saving.");
  }
  const result=await db.prepare("UPDATE instance_settings SET revision=revision+1,preferences=? WHERE id=1 AND revision=?")
    .bind(JSON.stringify(values),revision).run();
  if (!result.meta.changes) throw conflict;
  return {revision:revision+1,values};
}
