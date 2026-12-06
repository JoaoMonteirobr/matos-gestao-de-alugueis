// drive-oauth: isolated OAuth staging only. No Drive writes or sync.
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const env = (name: string) => Deno.env.get(name) || "";
const base = env("SUPABASE_URL").replace(/\/+$/, "");
const anon = env("SUPABASE_ANON_KEY");
const service = env("SUPABASE_SERVICE_ROLE_KEY");
const client = env("GOOGLE_CLIENT_ID");
const secret = env("GOOGLE_CLIENT_SECRET");
const redirect = env("GOOGLE_REDIRECT_URI");
const root = env("GOOGLE_DRIVE_ROOT_ID");
const enc = new TextEncoder();
const dec = new TextDecoder();
const ready = () => !!(base && anon && service && client && secret && root &&
 redirect === base + "/functions/v1/drive-oauth/callback" &&
 env("DRIVE_SYNC_ENABLED") === "false");
const b64 = (x: Uint8Array) => btoa(String.fromCharCode(...x)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")), c=>c.charCodeAt(0));
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const hash = async (s: string) => Array.from(await digest(s), x=>x.toString(16).padStart(2,"0")).join("");
async function key() {
 const material=await crypto.subtle.importKey("raw",enc.encode(service),"HKDF",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:enc.encode(base),info:enc.encode("matos-drive-oauth-v1")},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
async function seal(s:string,context:string) {
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const c=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(context)},await key(),enc.encode(s));
 return b64(iv)+"."+b64(new Uint8Array(c));
}
async function unseal(s:string,context:string) {
 const [iv,c]=s.split(".");
 return dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(iv),additionalData:enc.encode(context)},await key(),unb64(c)));
}
const allowedOrigins = () => env("DRIVE_OAUTH_ALLOWED_ORIGINS").split(",").map(x=>x.trim()).filter(Boolean);
const pickerReady = () => /^AIza[A-Za-z0-9_-]{30,80}$/.test(env("GOOGLE_PICKER_API_KEY")) && /^[0-9]{6,20}$/.test(env("GOOGLE_CLOUD_PROJECT_NUMBER")) && /^[A-Za-z0-9_-]{10,200}$/.test(root);
function headers(req:Request) {
 const h = new Headers({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'","Vary":"Origin"});
 const o=req.headers.get("Origin");
 if(o && allowedOrigins().includes(o)) {
  h.set("Access-Control-Allow-Origin",o);h.set("Access-Control-Allow-Methods","GET,POST,OPTIONS");
  h.set("Access-Control-Allow-Headers","authorization,apikey,content-type");
 }
 return h;
}
function json(req:Request,body:unknown,status=200) {
 const h=headers(req); h.set("Content-Type","application/json; charset=utf-8");
 return new Response(JSON.stringify(body),{status,headers:h});
}
function plain(req:Request,body:string,status=200) {
 const h=headers(req);h.set("Content-Type","text/plain; charset=utf-8");
 return new Response(body,{status,headers:h});
}
async function net(url:string,init:RequestInit={}) {
 return fetch(url,{...init,redirect:"error",signal:AbortSignal.timeout(15000)});
}
async function admin(req:Request):Promise<string|null> {
 const a=req.headers.get("Authorization") || "";
 if(!/^Bearer [^\s]+$/.test(a)) return null;
 const h={apikey:anon,Authorization:a};
 const u=await net(base+"/auth/v1/user",{headers:h});
 if(!u.ok) return null;
 const user=await u.json();
 if(typeof user.id!=="string" || !/^[0-9a-f-]{36}$/i.test(user.id))return null;
 const r=await net(base+"/rest/v1/rpc/matos_is_superadmin",{method:"POST",headers:{...h,"Content-Type":"application/json"},body:"{}"});
 return r.ok && (await r.json())===true ? user.id : null;
}
async function db(table:string,query:string,method="GET",body?:unknown,prefer?:string) {
 const h:Record<string,string>={apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"};
 if(prefer)h.Prefer=prefer;
 const r=await net(base+"/rest/v1/"+table+(query?"?"+query:""),{method,headers:h,...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(!r.ok) throw new Error("database operation failed");
 if (r.status===204) return null;
 if (prefer?.split(",").some(value => value.trim()==="return=minimal")) return null;
 return await r.json();
}
async function token(form:Record<string,string>) {
 const r=await net(GOOGLE_TOKEN,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({...form,client_id:client,client_secret:secret})});
 if(!r.ok) throw new Error("Google authorization rejected");
 const t=await r.json();
 if(typeof t.access_token!=="string" || (t.scope && t.scope.trim()!==SCOPE)) throw new Error("unexpected token scope");
 return t;
}
async function rootAllowed(access:string) {
 const q=new URLSearchParams({fields:"id,mimeType,trashed,ownedByMe,capabilities(canAddChildren)"});
 const r=await net("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(root)+"?"+q,{headers:{Authorization:"Bearer "+access}});
 if(r.status===403||r.status===404)return false;
 if(!r.ok)throw new Error("root check unavailable");
 const f=await r.json();
 return f.id===root && f.mimeType==="application/vnd.google-apps.folder" && f.trashed===false && f.ownedByMe===true && f.capabilities?.canAddChildren===true;
}
type FolderMetadata = {id:string,mimeType?:string,trashed?:boolean,parents?:string[],ownedByMe?:boolean,capabilities?:{canAddChildren?:boolean}};
type FolderRead = {state:"ok"|"sem_acesso"|"erro",data?:FolderMetadata};
type PropertyLink = {imovel_id:string,codigo_documental:string,drive_folder_id:string,drive_parent_id:string,drive_cadastro_id:string};
const folderIdOk = (id:string) => typeof id==="string" && /^[A-Za-z0-9_-]{10,200}$/.test(id);
function validFolder(f:FolderMetadata|undefined,id:string,parent?:string) {
 return !!f && f.id===id && f.mimeType==="application/vnd.google-apps.folder" && f.trashed===false && f.ownedByMe===true &&
  (!parent || (Array.isArray(f.parents)&&f.parents.length===1&&f.parents[0]===parent));
}
async function auditPropertyFolders(access:string) {
 const rows=await db("drive_imoveis","select=imovel_id,codigo_documental,drive_folder_id,drive_parent_id,drive_cadastro_id&order=codigo_documental&limit=101") as PropertyLink[];
 if(!Array.isArray(rows)||rows.length>100)throw new Error("audit limit");
 if(rows.some(x=>![x.drive_folder_id,x.drive_parent_id,x.drive_cadastro_id].every(folderIdOk)||new Set([root,x.drive_folder_id,x.drive_parent_id,x.drive_cadastro_id]).size!==4))throw new Error("invalid folder mapping");
 const q=new URLSearchParams({fields:"id,mimeType,trashed,parents,ownedByMe,capabilities(canAddChildren)"});
 const cache=new Map<string,FolderRead>();
 async function read(id:string):Promise<FolderRead> {
  try{
   const r=await net("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(id)+"?"+q,{headers:{Authorization:"Bearer "+access}});
   if(r.status===403||r.status===404)return {state:"sem_acesso"};
   if(!r.ok)return {state:"erro"};
   return {state:"ok",data:await r.json()};
  }catch{return {state:"erro"};}
 }
 const rootRead=await read(root);
 if(rootRead.state!=="ok"||!validFolder(rootRead.data,root))throw new Error("root unverified");
 cache.set(root,rootRead);
 const ids=[...new Set(rows.flatMap(x=>[x.drive_cadastro_id,x.drive_parent_id,x.drive_folder_id]))];
 for(let i=0;i<ids.length;i+=6)await Promise.all(ids.slice(i,i+6).map(async id=>{cache.set(id,await read(id));}));
 const checked_at=new Date().toISOString();
 const results=rows.map(x=>{
  const folder=cache.get(x.drive_folder_id),parent=cache.get(x.drive_parent_id),cad=cache.get(x.drive_cadastro_id);
  let status:string;
  if(folder?.state==="sem_acesso")status="sem_acesso";
  else if(folder?.state!=="ok")status="erro";
  else if(!validFolder(folder.data,x.drive_folder_id,x.drive_parent_id)||folder.data?.capabilities?.canAddChildren!==true)status="invalido";
  else if(parent?.state!=="ok"||cad?.state!=="ok")status="hierarquia_nao_confirmada";
  else if(!validFolder(parent.data,x.drive_parent_id,x.drive_cadastro_id)||!validFolder(cad.data,x.drive_cadastro_id,root))status="invalido";
  else status="validado";
  return {imovel_id:x.imovel_id,codigo_documental:x.codigo_documental,drive_folder_id:x.drive_folder_id,status};
 });
 for(let i=0;i<results.length;i+=6)await Promise.all(results.slice(i,i+6).map(x=>db("drive_imoveis",new URLSearchParams({imovel_id:"eq."+x.imovel_id,drive_folder_id:"eq."+x.drive_folder_id}).toString(),"PATCH",{oauth_status:x.status,oauth_checked_at:checked_at},"return=minimal")));
 return {checked_at,folders:results.map(x=>({code:x.codigo_documental,status:x.status})),sync_enabled:false};
}
Deno.serve(async(req)=>{
 const u=new URL(req.url), path=u.pathname.replace(/\/+$/,""), action=path.split("/").pop();
 try{
  if(req.method==="OPTIONS"){
   if(!allowedOrigins().includes(req.headers.get("Origin")||""))return json(req,{error:"origin_not_allowed"},403);
   return new Response(null,{status:204,headers:headers(req)});
  }
  if(action==="health" && req.method==="GET")return json(req,{service:"drive-oauth",configured:ready(),sync_enabled:false});
  if(!ready())return json(req,{error:"setup_incomplete_or_sync_not_disabled"},503);
  if(action==="callback" && req.method==="GET"){
   const state=u.searchParams.get("state")||"", code=u.searchParams.get("code")||"";
   if(!/^[A-Za-z0-9_-]{43}$/.test(state)||!code||code.length>4096||u.searchParams.has("error"))return plain(req,"Autorização não concluída. Inicie novamente pelo painel autorizado.",400);
   const hs=await hash(state);
   const rows=await db("drive_oauth_sessions",new URLSearchParams({state_hash:"eq."+hs,expires_at:"gt."+new Date().toISOString(),select:"user_id,verifier_cipher"}).toString(),"DELETE",undefined,"return=representation");
   if(!Array.isArray(rows)||rows.length!==1)return plain(req,"Solicitação inválida, expirada ou já utilizada.",400);
   const s=rows[0], verifier=await unseal(s.verifier_cipher,"verifier:"+s.user_id+":"+hs);
   const t=await token({code,code_verifier:verifier,redirect_uri:redirect,grant_type:"authorization_code"});
   if(t.scope!==SCOPE||typeof t.refresh_token!=="string"||!t.refresh_token)return plain(req,"Permissão limitada ou autorização offline não confirmada. Inicie novamente.",400);
   let verified=false;
   try{verified=await rootAllowed(t.access_token)}catch{/* keep staged, fail closed */}
   await db("drive_oauth_credentials","on_conflict=user_id","POST",{user_id:s.user_id,refresh_cipher:await seal(t.refresh_token,"refresh:"+s.user_id),root_verified:verified,scope:SCOPE,updated_at:new Date().toISOString()},"resolution=merge-duplicates,return=minimal");
   return plain(req,verified?"Autorização recebida; pasta Matos verificada. Sincronização permanece desativada.":"Autorização recebida; acesso à pasta Matos ainda não confirmado. Será necessário autorizá-la individualmente. Sincronização permanece desativada.");
  }
  if(!["start","status","verify","picker","picker-folders","audit-folders","receipt-preview"].includes(action||"")||!["GET","POST"].includes(req.method))return json(req,{error:"not_found"},404);
  if((action==="status"&&req.method!=="GET")||(action!=="status"&&req.method!=="POST"))return json(req,{error:"method_not_allowed"},405);
  const origin=req.headers.get("Origin");
  if(origin&&!allowedOrigins().includes(origin))return json(req,{error:"origin_not_allowed"},403);
  const user=await admin(req);
  if(!user)return json(req,{error:"superadmin_required"},403);
  if(action==="receipt-preview"){
   if(!origin||!allowedOrigins().includes(origin))return json(req,{error:"origin_not_allowed"},403);
   const result=await db("rpc/drive_simulate_receipts","","POST",{});
   if(!result||result.sync_enabled!==false||result.mode!=="simulation")throw new Error("invalid simulation response");
   const items=await db("drive_receipt_queue","active=eq.true&select=codigo_documental,competence,target_path,status,candidate_count,size_bytes&order=competence.asc,codigo_documental.asc&limit=100");
   if(!Array.isArray(items))throw new Error("invalid queue");
   return json(req,{...result,items,display_limit:100,inventory_snapshot:true});
  }
  if(action==="start"){
   const state=random(),verifier=random(),hs=await hash(state);
   await db("drive_oauth_sessions","on_conflict=user_id","POST",{user_id:user,state_hash:hs,verifier_cipher:await seal(verifier,"verifier:"+user+":"+hs),expires_at:new Date(Date.now()+600000).toISOString(),created_at:new Date().toISOString()},"resolution=merge-duplicates,return=minimal");
   const url=new URL("https://accounts.google.com/o/oauth2/v2/auth");
   url.search=new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:"code",scope:SCOPE,access_type:"offline",prompt:"consent select_account",include_granted_scopes:"false",state,code_challenge:b64(await digest(verifier)),code_challenge_method:"S256"}).toString();
   return json(req,{authorization_url:url.toString(),expires_in:600,sync_enabled:false});
  }
  const filter=new URLSearchParams({user_id:"eq."+user,select:action==="status"?"root_verified,updated_at":"refresh_cipher,root_verified,updated_at"}).toString();
  const rows=await db("drive_oauth_credentials",filter);
  const row=rows?.[0];
  if(!row)return json(req,{authorized:false,root_verified:false,picker_configured:pickerReady(),sync_enabled:false},action==="audit-folders"?409:200);
  if(action==="status")return json(req,{authorized:true,root_verified:row.root_verified,updated_at:row.updated_at,picker_configured:pickerReady(),sync_enabled:false});
  if((action==="picker"||action==="picker-folders") && (!origin || !allowedOrigins().includes(origin)))return json(req,{error:"origin_not_allowed"},403);
  if((action==="picker"||action==="picker-folders") && !pickerReady())return json(req,{error:"picker_not_configured"},503);
  const t=await token({refresh_token:await unseal(row.refresh_cipher,"refresh:"+user),grant_type:"refresh_token"});
  if(action==="audit-folders") {
   if(!origin||!allowedOrigins().includes(origin))return json(req,{error:"origin_not_allowed"},403);
   return json(req,await auditPropertyFolders(t.access_token));
  }
  if(action==="picker"||action==="picker-folders") {
   if(t.scope && t.scope!==SCOPE)return json(req,{error:"unexpected_scope"},403);
   if(!Number.isInteger(t.expires_in)||t.expires_in<1||t.expires_in>7200)return json(req,{error:"unexpected_expiration"},502);
   // Picker requires an access token in the browser. Never return the refresh token, service role, or client secret.
   let folder_ids:string[]|undefined;
   if(action==="picker-folders"){
    if(!await rootAllowed(t.access_token))return json(req,{error:"root_unverified"},403);
    const links=await db("drive_imoveis","select=drive_folder_id,drive_parent_id,drive_cadastro_id&limit=101") as PropertyLink[];
    if(!Array.isArray(links)||links.length===0||links.length>100)throw new Error("invalid links");
    if(links.some(x=>![x.drive_folder_id,x.drive_parent_id,x.drive_cadastro_id].every(folderIdOk)||new Set([root,x.drive_folder_id,x.drive_parent_id,x.drive_cadastro_id]).size!==4))throw new Error("invalid mapped folders");
    folder_ids=[...new Set(links.flatMap(x=>[x.drive_cadastro_id,x.drive_parent_id,x.drive_folder_id]))];
   }
   return json(req,{authorized:true,root_id:root,app_id:env("GOOGLE_CLOUD_PROJECT_NUMBER"),developer_key:env("GOOGLE_PICKER_API_KEY"),access_token:t.access_token,expires_in:t.expires_in,folder_ids,sync_enabled:false});
  }
  const verified=await rootAllowed(t.access_token);
  await db("drive_oauth_credentials",new URLSearchParams({user_id:"eq."+user,updated_at:"eq."+row.updated_at}).toString(),"PATCH",{root_verified:verified,updated_at:new Date().toISOString()},"return=minimal");
  return json(req,{authorized:true,root_verified:verified,sync_enabled:false});
 }catch{
  // Never log authorization codes, tokens, headers or upstream payloads.
  return action==="callback"?plain(req,"Não foi possível concluir a autorização. Inicie novamente pelo painel autorizado.",400):json(req,{error:"operation_failed"},502);
 }
});