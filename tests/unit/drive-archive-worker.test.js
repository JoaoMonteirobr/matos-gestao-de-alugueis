// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ensureReviewedDestination, executeArchiveJob } from '../../supabase/functions/_shared/drive-archive-worker.mjs';
const names=['04. COMPROVANTES DE PAGAMENTO','2026','08. Agosto','Avenida Nações Unidas 520','GMT-S01','FOX CELULARES LTDA'];
const filename='ALUGUEL_GMT-S01_2026-08_01.pdf';
const job={id:'test_archive_job_01',source_object_id:'source_object_0001',source_version:'v1',status:'approved',active:true,root_id:'root_folder_0001',competence:'2026-08-01',codigo_documental:'GMT-S01',filename,target_path:[...names,filename].join('/'),source_mime:'application/pdf',size_bytes:3};
const folder=(id,parent,name,key)=>({id,name,parents:parent?[parent]:[],mimeType:'application/vnd.google-apps.folder',ownedByMe:true,trashed:false,capabilities:{canAddChildren:true},appProperties:key?{matosFolderKey:key}:{}});
function setup(){
 const root=job.root_id,financial='financial_folder_01',year='year_folder_0001';
 const map=new Map([[root,folder(root)],[financial,folder(financial,root,names[0])],[year,folder(year,financial,names[1])]]);
 const ids=new Map();
 const files=new Map();
 const plan={approved:true,queueId:job.id,sourceVersion:'v1',completeInventory:true,rootId:root,steps:names.map((name,i)=>i<2?{name,existingId:[financial,year][i]}:{name,confirmedAbsent:true})};
 const io={
  reviewedPath:vi.fn(async()=>plan),getFolder:vi.fn(async id=>map.get(id)||null),pathStillApproved:vi.fn(async()=>true),
  reserveFolderId:vi.fn(async({key})=>{if(!ids.has(key))ids.set(key,'new_folder_'+String(ids.size+1).padStart(5,'0'));return {durable:true,id:ids.get(key)};}),
  createFolder:vi.fn(async({id,parent,name,key})=>{map.set(id,folder(id,parent,name,key));}),
  appendEvent:vi.fn(async()=>{}),claimJob:vi.fn(async()=>({durable:true,id:'lease_attempt_01'})),releaseJob:vi.fn(async()=>{}),
  reconcileBeforeCreation:vi.fn(async()=>({complete:true,conflict:false})),
  completeJob:vi.fn(async()=>{}),destinationChain:vi.fn(async j=>{const chain=[];let node=map.get(j.destination_id);while(node){chain.unshift(node);node=map.get(node.parents[0]);}return chain;}),
  readCurrentSource:vi.fn(async()=>({objectId:job.source_object_id,version:'v1',currentPaid:true,bytes:new Uint8Array([1,2,3])})),
  reconcile:vi.fn(async()=>({complete:true,conflict:false})),
  reserveId:vi.fn(async()=>({durable:true,id:'reserved_file_0001'})),
  getFile:vi.fn(async id=>files.get(id)||null),stillApproved:vi.fn(async()=>true),
  createFile:vi.fn(async x=>{files.set(x.id,{id:x.id,name:x.name,parents:[x.parent],size:x.bytes.byteLength,sha256Checksum:x.sha,appProperties:{matosReceiptKey:x.key},trashed:false});})
 };
 return {io,plan,map};
}
describe('Executor de arquivamento isolado',()=>{
 it('não executa operações quando desativado',async()=>{const {io}=setup();expect(await executeArchiveJob(job,io)).toEqual({status:'disabled'});for(const fn of Object.values(io))expect(fn).not.toHaveBeenCalled();});
 it('preserva cópia verificada sem criar pasta ou arquivo',async()=>{const {io}=setup();io.reconcileBeforeCreation.mockResolvedValueOnce({complete:true,match:{id:'existing_receipt_01',withinMatos:true,currentSourceVersion:'v1',sha256:'a'.repeat(64)}});expect((await executeArchiveJob(job,io,{enabled:true})).status).toBe('already_archived');expect(io.createFolder).not.toHaveBeenCalled();expect(io.createFile).not.toHaveBeenCalled();});
 it('bloqueia inventário incompleto',async()=>{const {io,plan}=setup();plan.completeInventory=false;await expect(ensureReviewedDestination(job,io,{enabled:true})).rejects.toMatchObject({code:'path_review_required'});expect(io.createFolder).not.toHaveBeenCalled();});
 it('bloqueia caminho divergente',async()=>{const {io,plan}=setup();plan.steps[2].name='09. Setembro';await expect(ensureReviewedDestination(job,io,{enabled:true})).rejects.toMatchObject({code:'path_mismatch'});expect(io.createFolder).not.toHaveBeenCalled();});
 it('rejeita pasta fora da hierarquia',async()=>{const {io,map}=setup();map.get('year_folder_0001').parents=['foreign_folder_01'];await expect(ensureReviewedDestination(job,io,{enabled:true})).rejects.toMatchObject({code:'folder_not_verified'});expect(io.createFolder).not.toHaveBeenCalled();});
 it('reaproveita reservas de pasta e arquivo na segunda tentativa',async()=>{const {io}=setup();const first=await executeArchiveJob(job,io,{enabled:true});const second=await executeArchiveJob(job,io,{enabled:true});expect(first).toEqual(second);expect(io.createFolder).toHaveBeenCalledTimes(4);expect(io.createFile).toHaveBeenCalledTimes(1);expect(io.appendEvent).toHaveBeenCalledWith(expect.objectContaining({event:'file_create_intent'}));});
 it('registra erro e libera a tarefa sem enviar quando falta reconciliação',async()=>{const {io}=setup();io.reconcileBeforeCreation.mockResolvedValueOnce({complete:false});await expect(executeArchiveJob(job,io,{enabled:true})).rejects.toMatchObject({code:'duplicate_review_required'});expect(io.createFolder).not.toHaveBeenCalled();expect(io.createFile).not.toHaveBeenCalled();expect(io.appendEvent).toHaveBeenCalledWith(expect.objectContaining({event:'attempt_failed',code:'duplicate_review_required'}));expect(io.releaseJob).toHaveBeenCalledTimes(1);});
});
