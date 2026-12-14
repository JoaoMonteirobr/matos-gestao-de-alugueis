import { googleReceiptCreateAdapter } from '../_shared/drive-receipt-archive.mjs';
import { prepareArchiveReview, runPersistentArchive, simulateArchive } from '../_shared/drive-archive-persistence.mjs';

type Services = {
  db:(table:string,query:string,method?:string,body?:unknown)=>Promise<any>,
  root:string,
  access:()=>Promise<string>,
  storage:(path:string)=>Promise<Response>
};
const uuid = (value:unknown) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
async function readBytes(source:any,storage:Services['storage']) {
  const path = source.source_path.split('/');
  if (path.length>16 || path.some((s:string)=>!s || s==='.' || s==='..' || Array.from(s).some(ch=>ch==='\\' || ch.charCodeAt(0)<32))) throw Error('invalid_source');
  const size=source.size_bytes;
  if(!Number.isSafeInteger(size)||size<1||size>20*1024*1024) throw Error('invalid_source');
  const response=await storage(path.map(encodeURIComponent).join('/'));
  if(!response.ok||!response.body) throw Error('source_unavailable');
  const reader=response.body.getReader(), bytes=new Uint8Array(size);
  let length=0;
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      if(length+value.length>size){await reader.cancel();throw Error('source_changed');}
      bytes.set(value,length);length+=value.length;
    }
  } finally {reader.releaseLock();}
  if(length!==size)throw Error('source_changed');
  return bytes;
}
export async function archiveAction(action:string, body:any, actor:string, services:Services) {
  if(!body || Array.isArray(body) || !uuid(body.queue_id))throw Error('invalid_item');
  const id=body.queue_id;
  const transition=(queue:string,op:string,data:unknown)=>services.db('rpc/drive_archive_transition','','POST',{p_queue:queue,p_action:op,p_data:data});
  if(action==='archive-release'){
    if(!uuid(body.review_id)||body.confirmed!==true)throw Error('manual_confirmation_required');
    const result=await services.db('rpc/drive_release_manual_upload','','POST',{
      p_queue:id,p_review:body.review_id,p_actor:actor,p_root:services.root
    });
    if(result?.released!==true)throw Error('release_unavailable');
    return {mode:'archive-release',queue_id:id,review_id:body.review_id,released:true,sync_enabled:false};
  }
  if(action==='archive-approve'){
    if(!uuid(body.review_id)||body.confirmed!==true)throw Error('invalid_review');
    const result=await transition(id,'approve',{actor,review_id:body.review_id,confirmed:true});
    return {...result,mode:'archive-approval',sync_enabled:false};
  }
  const loadOperation=async(queue:string)=>(await services.db('drive_archive_operations','queue_id=eq.'+queue+'&select=source,review,review_id,approved_at,approved_by,lease_id,result&limit=1'))[0];
  const loadSource=async()=>(await services.db('drive_archive_sources','id=eq.'+id+'&select=*&limit=1'))[0];
  const deps={root:services.root,transition,loadOperation,readBytes:(source:any)=>readBytes(source,services.storage)};
  // The general executor remains disabled. Only individually released manual copies run.
  if(action==='archive-run'){
    const result=await runPersistentArchive(id,{...deps,enabled:false,drive:undefined});
    return {...result,sync_enabled:false};
  }
  if(action==='archive-manual'){
    if(!uuid(body.review_id) || body.confirmed!==true)throw Error('manual_confirmation_required');
    const op=await loadOperation(id);
    if(!op || op.review_id!==body.review_id || op.approved_by!==actor || op.review?.rootId!==services.root ||
      op.source?.id!==id || !op.approved_at)throw Error('approval_required');
    const releases=await services.db('drive_archive_attempt_events',new URLSearchParams({
      queue_id:'eq.'+id,review_id:'eq.'+op.review_id,event:'eq.manual_upload_authorized',select:'id',limit:'1'
    }).toString());
    if(!releases.length)throw Error('manual_release_required');
    const response={mode:'archive-manual',queue_id:id,review_id:op.review_id,sync_enabled:false};
    if(op.result)return {...response,status:op.result.status,sha256:op.result.sha256};
    const age=Date.now()-Date.parse(op.approved_at);
    if(!(age>=0 && age<86400000))throw Error('approval_required');
    const drive=googleReceiptCreateAdapter(await services.access());
    // Pin the reviewed snapshot. Each SQL transition rechecks this review and source.
    const result=await runPersistentArchive(id,{...deps,enabled:true,drive,loadOperation:async()=>op,
      transition:(queue:string,action:string,data:Record<string,unknown>)=>transition(queue,action,{...data,actor})});
    return {...response,status:result.status,sha256:result.sha256};
  }
  if(action==='archive-simulate'){
    const loadApproved=async()=>{
      const [op,source]=await Promise.all([loadOperation(id),loadSource()]);
      const age=Date.now()-Date.parse(op?.approved_at);
      if(!op?.review_id || op.review?.rootId!==services.root || op.approved_by!==actor ||
        !(age>=0 && age<86400000) || op.lease_id!==null || op.result!==null)throw Error('approval_required');
      // The eligibility view contains only scalar source and hierarchy fields.
      if(source?.id!==id || !op.source || Object.keys(op.source).length!==Object.keys(source).length ||
        Object.keys(source).some(key=>source[key]!==op.source[key]))throw Error('source_changed');
      return op;
    };
    const op=await loadApproved();
    const {getFile,listChildren}=googleReceiptCreateAdapter(await services.access());
    const result=await simulateArchive(op.source,op.review,{drive:{getFile,listChildren},root:services.root,readBytes:deps.readBytes});
    const current=await loadApproved();
    if(current.review_id!==op.review_id || current.approved_at!==op.approved_at)throw Error('approval_changed');
    return {...result,mode:'archive-simulation',queue_id:id,review_id:op.review_id,checked_at:new Date().toISOString(),sync_enabled:false};
  }
  if(action!=='archive-review')throw Error('invalid_action');
  const source=await loadSource();
  if(!source)throw Error('source_ineligible');
  const drive=googleReceiptCreateAdapter(await services.access());
  const findReservation=async(key:string,binding:unknown)=>{
    const entries=await services.db('drive_archive_reservations',new URLSearchParams({
      kind:'eq.file',operation_key:'eq.'+key,binding:'eq.'+JSON.stringify(binding),select:'drive_id',limit:'1'
    }).toString());
    return entries[0]?{id:entries[0].drive_id}:null;
  };
  const result=await prepareArchiveReview(source,actor,{...deps,drive,findReservation});
  return {...result,mode:'archive-review',queue_id:id,sync_enabled:false};
}

