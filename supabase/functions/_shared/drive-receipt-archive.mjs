// Server-only archive core. The caller supplies authenticated adapters and a durable reservation.
// Never pass browser-supplied destination IDs or credentials to this module.
const folderMime="application/vnd.google-apps.folder";
const mimeExt={"application/pdf":"pdf","image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
export const receiptExtension = mime => Object.hasOwn(mimeExt,mime) ? mimeExt[mime] : null;
const validId=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{10,200}$/.test(id);
const fail=code=>Object.assign(new Error(code),{code});
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
function matchFile(f,{id,parent,name,sha,size,key}){
 return !!f&&f.id===id&&f.trashed===false&&f.name===name&&Array.isArray(f.parents)&&f.parents.length===1&&f.parents[0]===parent&&String(f.size)===String(size)&&f.sha256Checksum===sha&&f.appProperties?.matosReceiptKey===key;
}
export async function archiveReceipt(job,io,{enabled=false}={}){
 // Disabled by default: even storage reads and reservation calls are skipped.
 if(enabled!==true)return {status:"disabled"};
 if(job?.status!=="approved"||!job.active||!validId(job.id)||!validId(job.source_object_id)||typeof job.source_version!=="string"||!job.source_version||!validId(job.root_id)||!validId(job.destination_id)||!receiptExtension(job.source_mime)||!Number.isSafeInteger(job.size_bytes)||job.size_bytes<1||job.size_bytes>20*1024*1024)throw fail("invalid_job");
 const name=job.filename;
 if(typeof name!=="string"||!/^ALUGUEL_[A-Z0-9-]+_\d{4}-(0[1-9]|1[0-2])_\d{2}\.[a-z]+$/.test(name)||!receiptExtension(job.source_mime)||!name.endsWith("."+receiptExtension(job.source_mime)))throw fail("invalid_filename");
 // The server resolves the destination from stored mapping; every ancestor
 // must be visible under the validated Matos root, with no shortcuts.
 const chain=await io.destinationChain(job);
 if(!Array.isArray(chain)||chain.length<3||chain.length>10||chain[0]?.id!==job.root_id||chain.at(-1)?.id!==job.destination_id||new Set(chain.map(f=>f?.id)).size!==chain.length||
 chain.some((f,i)=>!validId(f?.id)||f.mimeType!==folderMime||f.trashed!==false||f.ownedByMe!==true||(i>0&&(!Array.isArray(f.parents)||f.parents.length!==1||f.parents[0]!==chain[i-1].id)))||
 chain.at(-1)?.capabilities?.canAddChildren!==true)throw fail("destination_not_verified");
 const src=await io.readCurrentSource(job);
 if(!src||src.objectId!==job.source_object_id||src.version!==job.source_version||src.currentPaid!==true||!(src.bytes instanceof Uint8Array)||src.bytes.byteLength!==job.size_bytes)throw fail("source_changed");
 const sha=await digest(src.bytes);
 const key=await digest(new TextEncoder().encode(job.source_object_id+"\n"+job.source_version));
 // Require a fresh, complete legacy reconciliation. Inaccessible files are
 // unresolved, never proof that the document does not exist.
 const existing=await io.reconcile(job,sha);
 if(existing?.complete!==true||existing?.conflict===true)throw fail("duplicate_review_required");
 if(existing.match){
  if(!validId(existing.match.id)||existing.match.sha256Checksum!==sha||String(existing.match.size)!==String(job.size_bytes)||existing.match.trashed!==false||existing.match.withinMatos!==true)throw fail("duplicate_review_required");
  return {status:"already_archived",driveId:existing.match.id,sha256:sha};
 }
 // reserveId MUST atomically persist or return the same Google-generated ID
 // for this job; do not upload if persistence or current approval cannot be verified.
 const reserved=await io.reserveId(job,key,sha);
 if(reserved?.durable!==true||!validId(reserved.id))throw fail("reservation_missing");
 const expected={id:reserved.id,parent:job.destination_id,name,sha,size:job.size_bytes,key};
 const current=await io.getFile(reserved.id);
 if(current!==null){
  if(!matchFile(current,expected))throw fail("reserved_id_conflict");
  return {status:"archived",driveId:reserved.id,sha256:sha};
 }
 if(await io.stillApproved(job,reserved.id,sha)!==true)throw fail("approval_changed");
 try{await io.createFile({id:reserved.id,parent:job.destination_id,name,mime:job.source_mime,bytes:src.bytes,key,sha});}
 catch(e){if(e?.status!==409)throw e;}
 // Both successful creation and 409 retry must verify identity and content.
 const after=await io.getFile(reserved.id);
 if(!matchFile(after,expected))throw fail("upload_not_verified");
 return {status:"archived",driveId:reserved.id,sha256:sha};
}

// Concrete Google create-only adapter. No update/delete/permissions endpoints.
// Caller supplies an ephemeral, scoped Google token on the server.
export function googleReceiptCreateAdapter(accessToken,fetcher=fetch){
 if(typeof accessToken!=="string"||!accessToken)throw fail("missing_google_token");
 const auth={Authorization:"Bearer "+accessToken};
 const fields="id,name,parents,size,sha256Checksum,appProperties,trashed,mimeType,ownedByMe,capabilities(canAddChildren)";
 const request=async(url,init={})=>fetcher(url,{...init,redirect:"error",signal:AbortSignal.timeout(20000),headers:{...auth,...init.headers}});
 const checked=async r=>{if(!r.ok){const e=fail("drive_request_failed");e.status=r.status;throw e;}return r.json();};
 return {
  async listChildren(parent){
   if(!validId(parent))throw fail("invalid_parent");
   const children=[];
   let page="";
   for(let i=0;i<20;i++){
    const query=new URLSearchParams({q:"'"+parent+"' in parents and trashed = false",spaces:"drive",pageSize:"100",
      fields:"nextPageToken,incompleteSearch,files("+fields+")"});
    if(page)query.set("pageToken",page);
    const data=await checked(await request("https://www.googleapis.com/drive/v3/files?"+query));
    if(!Array.isArray(data.files)||data.incompleteSearch===true)throw fail("inventory_incomplete");
    children.push(...data.files);
    page=data.nextPageToken;
    if(!page)return children;
   }
   throw fail("inventory_incomplete");
  },
  async generateId(){
   const r=await checked(await request("https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files"));
   if(!Array.isArray(r.ids)||r.ids.length!==1||!validId(r.ids[0]))throw fail("invalid_generated_id");
   return r.ids[0];
  },
  async getFile(id){
   if(!validId(id))throw fail("invalid_id");
   const r=await request("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(id)+"?fields="+encodeURIComponent(fields));
   if(r.status===404)return null;
   return checked(r);
  },
  async createFolder({id,parent,name,key}){
   if(!validId(id)||!validId(parent)||typeof name!=="string"||name.length===0||name.length>120||name==="."||name===".."||Array.from(name).some(ch=>ch==="/"||ch==="\\"||ch.charCodeAt(0)<32)||!(/^[a-f0-9]{64}$/).test(key))throw fail("invalid_folder");
   return checked(await request("https://www.googleapis.com/drive/v3/files?fields="+encodeURIComponent(fields),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,name,mimeType:folderMime,parents:[parent],appProperties:{matosFolderKey:key}})}));
  },
  async createFile({id,parent,name,mime,bytes,key,sha}){
   if(!validId(id)||!validId(parent)||!receiptExtension(mime)||!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>20*1024*1024||!(/^[a-f0-9]{64}$/).test(key)||!(/^[a-f0-9]{64}$/).test(sha))throw fail("invalid_upload");
   const boundary="matos_"+crypto.randomUUID().replace(/-/g,"");
   const meta={id,name,mimeType:mime,parents:[parent],appProperties:{matosReceiptKey:key,matosSha256:sha}};
   const body=new Blob(["--"+boundary+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"+JSON.stringify(meta)+"\r\n--"+boundary+"\r\nContent-Type: "+mime+"\r\n\r\n",bytes,"\r\n--"+boundary+"--\r\n"]);
   const r=await request("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields="+encodeURIComponent(fields),{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+boundary},body});
   return checked(r);
  }
 };
}
