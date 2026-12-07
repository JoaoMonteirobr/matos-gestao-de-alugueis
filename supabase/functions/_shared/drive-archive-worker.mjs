// Server-only worker core. Deliberately not deployed or scheduled.
// Production adapters must provide a reviewed inventory, durable reservations,
// current source version, and append-only audit persistence.
import { archiveReceipt } from './drive-receipt-archive.mjs';
const mime='application/vnd.google-apps.folder';
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{10,200}$/.test(id);
const validSegment=name=>typeof name==='string'&&name.length>0&&name.length<=120&&name.trim()===name&&name!=='.'&&name!=='..'&&!Array.from(name).some(ch=>ch==='/'||ch==='\\'||ch.charCodeAt(0)<32);
const fail=code=>Object.assign(new Error(code),{code});
const sha=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
function folderValid(f,id,parent,name){
 return f?.id===id&&f.mimeType===mime&&f.trashed===false&&f.ownedByMe===true&&f.capabilities?.canAddChildren===true&&
 (parent===undefined||(Array.isArray(f.parents)&&f.parents.length===1&&f.parents[0]===parent&&f.name===name));
}
export async function ensureReviewedDestination(job,io,{enabled=false}={}){
 if(enabled!==true)return {status:'disabled'};
 // Path review must be server-side, bound to job/version and current inventory.
 // An empty drive.file listing is NOT sufficient proof that a folder is absent.
 const plan=await io.reviewedPath(job);
 if(plan?.approved!==true||plan.queueId!==job.id||plan.sourceVersion!==job.source_version||plan.completeInventory!==true||
 !validId(plan.rootId)||plan.rootId!==job.root_id||!Array.isArray(plan.steps)||plan.steps.length!==6||
 plan.steps.some(s=>!validSegment(s?.name)||(!validId(s.existingId)&&s.confirmedAbsent!==true)))throw fail('path_review_required');
 if(plan.steps[0].name!=='04. COMPROVANTES DE PAGAMENTO'||!validId(plan.steps[0].existingId)||plan.steps[1].name!==job.competence?.slice(0,4)||plan.steps[2].name.slice(0,2)!==job.competence?.slice(5,7)||plan.steps[4].name!==job.codigo_documental||
 plan.steps.map(s=>s.name).join('/')+'/'+job.filename!==job.target_path)throw fail('path_mismatch');
 let parent=plan.rootId;
 const chain=[await io.getFolder(parent)];
 if(!folderValid(chain[0],parent))throw fail('root_not_verified');
 for(const step of plan.steps){
  if(await io.pathStillApproved(job,plan)!==true)throw fail('approval_changed');
  let id=step.existingId;
  if(validId(id)){
   const f=await io.getFolder(id);
   if(!folderValid(f,id,parent,step.name)||chain.some(a=>a.id===id))throw fail('folder_not_verified');
   chain.push(f);parent=id;continue;
  }
  // The review must attest absence; API listing under drive.file is incomplete.
  const key=await sha(JSON.stringify([parent,step.name]));
  const reservation=await io.reserveFolderId({job,parent,name:step.name,key});
  if(reservation?.durable!==true||!validId(reservation.id))throw fail('folder_reservation_missing');
  id=reservation.id;
  if(chain.some(a=>a.id===id))throw fail('folder_cycle');
  let f=await io.getFolder(id);
  if(f===null){
   if(await io.pathStillApproved(job,plan)!==true)throw fail('approval_changed');
   // Persist the intent before each external mutation. Errors never trigger a
   // new ID allocation; the next attempt must reuse the durable reservation.
   await io.appendEvent({jobId:job.id,event:'folder_create_intent',operationKey:key,driveId:id});
   try{await io.createFolder({id,parent,name:step.name,key});}catch(e){if(e?.status!==409)throw e;}
   f=await io.getFolder(id);
  }
  if(!folderValid(f,id,parent,step.name)||f.appProperties?.matosFolderKey!==key)throw fail('folder_reservation_conflict');
  await io.appendEvent({jobId:job.id,event:'folder_verified',operationKey:key,driveId:id});
  chain.push(f);parent=id;
 }
 return {status:'verified',destinationId:parent,chain};
}
export async function executeArchiveJob(job,io,{enabled=false}={}){
 if(enabled!==true)return {status:'disabled'};
 if(!validId(job?.id)||job.status!=='approved'||job.active!==true||typeof job.source_version!=='string')throw fail('invalid_job');
 const lease=await io.claimJob(job);
 if(lease?.result)return lease.result;
 if(lease?.durable!==true||!validId(lease.id))throw fail('job_not_claimed');
 const record=(event,extra={})=>io.appendEvent({jobId:job.id,event,operationKey:lease.id,...extra});
 try{
  await record('attempt_started');
  // Reuse only a fresh exact match after complete authorized reconciliation.
  const evidence=await io.reconcileBeforeCreation(job);
  if(evidence?.complete!==true||evidence.conflict===true)throw fail('duplicate_review_required');
  if(evidence.match){
   if(!validId(evidence.match.id)||evidence.match.withinMatos!==true||evidence.match.currentSourceVersion!==job.source_version||!(/^[a-f0-9]{64}$/).test(evidence.match.sha256))throw fail('duplicate_review_required');
   const result={status:'already_archived',driveId:evidence.match.id,sha256:evidence.match.sha256};
   await io.completeJob(job,lease,result);await record('already_archived',{driveId:result.driveId});return result;
  }
  const destination=await ensureReviewedDestination(job,io,{enabled:true});
  const staged={...job,destination_id:destination.destinationId};
  // Archive core rechecks source version, content, duplicate reconciliation,
  // target hierarchy and durable file ID before attempting a create-only upload.
  const result=await archiveReceipt(staged,{
   destinationChain:()=>io.destinationChain(staged),
   readCurrentSource:j=>io.readCurrentSource(j),
   reconcile:(j,digest)=>io.reconcile(j,digest),
   reserveId:(j,key,digest)=>io.reserveId(j,key,digest),
   getFile:id=>io.getFile(id),
   stillApproved:(j,id,digest)=>io.stillApproved(j,id,digest),
   createFile:async input=>{await record('file_create_intent',{driveId:input.id});return io.createFile(input);}
  },{enabled:true});
  await io.completeJob(job,lease,result);
  await record(result.status,{driveId:result.driveId});return result;
 }catch(e){
  const code=typeof e?.code==='string'&&/^[a-z_]{1,60}$/.test(e.code)?e.code:'operation_failed';
  await record('attempt_failed',{code});
  throw fail(code);
 }finally{await io.releaseJob(job,lease);}
}
