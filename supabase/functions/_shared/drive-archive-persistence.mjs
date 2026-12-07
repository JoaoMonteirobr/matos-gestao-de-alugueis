import { executeArchiveJob } from './drive-archive-worker.mjs';

const folder = 'application/vnd.google-apps.folder';
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(id);
const fail = code => Object.assign(new Error(code), { code });
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
const keyFor = (object, version) => hash(new TextEncoder().encode(object + '\n' + version));
function verifyFolder(item, id, parent, name) {
  if (!validId(id) || item?.id !== id || item.mimeType !== folder || item.trashed !== false ||
      item.ownedByMe !== true || item.capabilities?.canAddChildren !== true ||
      (parent && (item.parents?.length !== 1 || item.parents[0] !== parent || item.name !== name))) {
    throw fail('folder_not_verified');
  }
}

// Resolve names from the database plan. A drive.file listing alone cannot attest
// absence. An individual review in the owner's full Drive is also required.
async function inspectPath(job, root, drive, digest, ownedFileId) {
  const parts = job.target_path.split('/');
  if (parts.length !== 7 || parts.some(p => !p.trim() || p !== p.trim() || p === '.' || p === '..' || p.length > 120 || Array.from(p).some(ch=>ch==='\\' || ch.charCodeAt(0)<32))) throw fail('invalid_path');
  const filename = parts.pop();
  if (parts[0] !== '04. COMPROVANTES DE PAGAMENTO' || parts[1] !== job.competence.slice(0,4) ||
      parts[2].slice(0,2) !== job.competence.slice(5,7) || parts[4] !== job.codigo_documental ||
      !/^[A-Z0-9-]+$/.test(job.codigo_documental) || !['application/pdf','image/png','image/jpeg'].includes(job.source_mime) ||
      filename !== 'ALUGUEL_' + job.codigo_documental + '_' + job.competence.slice(0,7) + '_01.' +
        ({'application/pdf':'pdf','image/png':'png','image/jpeg':'jpg'})[job.source_mime]) throw fail('invalid_path');
  let parent = root;
  const chain = [await drive.getFile(root)];
  verifyFolder(chain[0],root);
  const steps = [];
  const seen = new Set([root]);
  for (const [index, name] of parts.entries()) {
    const known = [job.financial_id, job.year_folder_id, job.month_folder_id][index];
    const children = parent ? await drive.listChildren(parent) : [];
    const sameName = children.filter(f => f.name === name);
    if (sameName.length > 1 || (known && sameName[0]?.id !== known)) throw fail('folder_review_required');
    if (index === 3 && children.some(f => f.mimeType !== folder && f.sha256Checksum === digest && f.id !== ownedFileId)) throw fail('duplicate_review_required');
    const item = sameName[0];
    if (item) {
      verifyFolder(item,item.id,parent,name);
      if (seen.has(item.id)) throw fail('folder_cycle');
      seen.add(item.id);
      steps.push({name,existingId:item.id});
      chain.push(item);
      parent = item.id;
    } else {
      steps.push({name});
      parent = null;
    }
  }
  if (parent) {
    const files = await drive.listChildren(parent);
    if (files.some(f => (f.name === filename || f.sha256Checksum === digest) && f.id !== ownedFileId)) throw fail('duplicate_review_required');
  }
  return {steps,chain};
}

// A pilot only observes the approved source and the objects visible in Drive.
export async function simulateArchive(source, review, {root,drive,readBytes}) {
  const bytes = await readBytes(source);
  const sha256 = await hash(bytes);
  if (bytes.length !== source.size_bytes || sha256 !== review.sha256) throw fail('source_changed');
  const {steps} = await inspectPath(source,root,drive,sha256);
  if (review.rootId !== root || review.steps?.length !== steps.length || steps.some((step,i) =>
    step.name !== review.steps[i]?.name || step.existingId !== review.steps[i]?.existingId)) throw fail('path_changed');
  return {steps:steps.map(step=>({name:step.name,existing:!!step.existingId})),
    target_path:source.target_path,sha256,size_bytes:bytes.length};
}

const fileBinding = (source,sha256,rootId) => ({queueId:source.id,sourceVersion:source.source_version,sha256,rootId,targetPath:source.target_path});
export async function prepareArchiveReview(source, actor, {root,drive,readBytes,transition,findReservation}) {
  const sha256 = await hash(await readBytes(source));
  const reserved = await findReservation?.(await keyFor(source.source_object_id,source.source_version),fileBinding(source,sha256,root));
  const {steps} = await inspectPath(source,root,drive,sha256,reserved?.id);
  const review = {rootId:root,sha256,steps};
  const result = await transition(source.id,'review',{actor,source,review});
  return {...result,steps:steps.map(step=>({name:step.name,existing:!!step.existingId})),
    target_path:source.target_path,sha256,size_bytes:source.size_bytes};
}

// The server passes an already authenticated operation and its own Google and
// Storage clients. The deployed homologation entry point always keeps sync off.
export async function runPersistentArchive(queueId, {enabled=false,loadOperation,root,drive,readBytes,transition}) {
  if (enabled !== true) return {status:'disabled'};
  const op = await loadOperation(queueId);
  if (!op?.approved_at || op.source?.id !== queueId || op.review.rootId !== root) throw fail('approval_required');
  const source = op.source;
  const review = op.review;
  const job = {...source,root_id:root,filename:source.target_path.split('/').at(-1),active:true,status:'approved'};
  const fileKey = await keyFor(source.source_object_id,source.source_version);
  const binding = fileBinding(source,review.sha256,root);
  let lease;
  const rpc = (action,data={}) => transition(queueId,action,{...data,review_id:op.review_id,lease:lease?.id});
  async function verifySource() {
    await rpc('check');
    const bytes = await readBytes(source);
    if (bytes.length !== source.size_bytes || await hash(bytes) !== review.sha256) throw fail('source_changed');
    await rpc('check');
    return {objectId:source.source_object_id,version:source.source_version,currentPaid:true,bytes};
  }
  async function reserve(kind,key,identity) {
    const data={kind,key,binding:identity};
    return await rpc('lookup',data) || await rpc('reserve',{...data,id:await drive.generateId()});
  }
  async function currentPath() {
    await rpc('check');
    const reserved = await rpc('lookup',{kind:'file',key:fileKey,binding});
    const current = await inspectPath(source,root,drive,review.sha256,reserved?.id);
    for (const [i, step] of current.steps.entries()) {
      const expected = review.steps[i];
      if (step.name !== expected.name || (expected.existingId && step.existingId !== expected.existingId)) throw fail('path_changed');
      if (!expected.existingId && step.existingId) {
        const parent=current.chain[i].id;
        const identity={parent,name:step.name};
        const key=await hash(new TextEncoder().encode(JSON.stringify([parent,step.name])));
        const stored=await rpc('lookup',{kind:'folder',key,binding:identity});
        if (stored?.id !== step.existingId || current.chain[i+1].appProperties?.matosFolderKey !== key) throw fail('folder_reservation_conflict');
      }
    }
    return current;
  }
  const io = {
    claimJob:async()=>{lease=await rpc('claim');return lease;},
    releaseJob:()=>rpc('release'),
    completeJob:async(_job,_lease,result)=>{await currentPath();return rpc('complete',{result});},
    appendEvent:entry=>{
      // claim and complete record their events in the same SQL transaction.
      if (['attempt_started','archived','already_archived'].includes(entry.event)) return;
      if (entry.event === 'attempt_failed') return rpc('failure',{code:entry.code});
      return rpc('intent',{event:entry.event,driveId:entry.driveId,operationKey:entry.operationKey});
    },
    reconcileBeforeCreation:async()=>{await verifySource();await currentPath();return {complete:true};},
    reviewedPath:()=>({approved:true,queueId,sourceVersion:source.source_version,completeInventory:true,rootId:root,
      steps:review.steps.map(s=>s.existingId?s:{...s,confirmedAbsent:true})}),
    getFolder:id=>drive.getFile(id),
    pathStillApproved:async()=>{await currentPath();return true;},
    reserveFolderId:({key,parent,name})=>reserve('folder',key,{parent,name}),
    createFolder:async input=>{await currentPath();await rpc('check');return drive.createFolder(input);},
    destinationChain:async()=> (await currentPath()).chain,
    readCurrentSource:verifySource,
    reconcile:async()=>{await currentPath();return {complete:true};},
    reserveId:(_j,key,sha)=>{if (key !== fileKey || sha !== review.sha256) throw fail('source_changed');return reserve('file',key,binding);},
    getFile:id=>drive.getFile(id),
    stillApproved:async()=>{await currentPath();return true;},
    createFile:async input=>{await verifySource();await currentPath();await rpc('check');return drive.createFile(input);}
  };
  return executeArchiveJob(job,io,{enabled:true});
}

