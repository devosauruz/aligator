import type {Dashboard} from "./model";

const localBootstrap="local/bootstrap";

export class RequestError extends Error {
  status: number;
  constructor(message:string,status:number) {
    super(message);
    this.status=status;
  }
}

export async function request<T>(path:string,method="GET",body?:unknown):Promise<T> {
  let response: Response;
  try {
    response=await fetch("/api/"+path,{
      cache:"no-store", credentials:"same-origin", method,
      headers:body ? {"content-type":"application/json"} : {},
      body:body ? JSON.stringify(body) : undefined, signal:AbortSignal.timeout(12000),
    });
  } catch {
    throw new RequestError("Can’t reach the API. Check your connection and try again.",0);
  }
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new RequestError("The API did not return JSON. Check the Pages service binding.",503);
  const result=await response.json();
  if (!response.ok) throw new RequestError(result.error || "The request failed.",response.status);
  if (path===localBootstrap && response.headers.get("x-aligator-local")!=="1")
    throw new RequestError("The local gateway did not identify itself.",503);
  return result;
}
export async function dashboard():Promise<Dashboard|null> {
  if (location.hostname!=="127.0.0.1") return request<Dashboard>("v1/dashboard");
  const result=await request<Dashboard|{demo:true}>(localBootstrap);
  return "demo" in result ? null : result;
}

export async function signIn() {
  const {url}=await request<{url:string}>("auth/sign-in/social","POST",{provider:"google",callbackURL:"/"});
  const destination=new URL(url);
  if (destination.origin!=="https://accounts.google.com" && destination.origin!==location.origin)
    throw new Error("Invalid sign-in destination.");
  location.assign(destination);
}
