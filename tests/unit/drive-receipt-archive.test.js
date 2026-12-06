// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { archiveReceipt } from '../../supabase/functions/_shared/drive-receipt-archive.mjs';
const bytes=new Uint8Array([1,2,3]);
const job={id:'test_job_0001',status:'approved',active:true,source_object_id:'source_object_001',source_version:'v1',root_id:'root_folder_001',destination_id:'target_folder_001',filename:'ALUGUEL_TEST-01_2026-11_01.pdf',source_mime:'application/pdf',size_bytes:3};
const folder=(id,parent)=>({id,parents:parent?[parent]:[],mimeType:'application/vnd.google-apps.folder',trashed:false,ownedByMe:true,capabilities:{canAddChildren:true}});
function setup(){
 let stored=null;
 const io={
  destinationChain:vi.fn(async()=>[folder(job.root_id),folder('middle_folder_001',job.root_id),folder(job.destination_id,'middle_folder_001')]),
  readCurrentSource:vi.fn(async()=>({objectId:job.source_object_id,version:job.source_version,currentPaid:true,bytes})),
  reconcile:vi.fn(async()=>({complete:true,conflict:false})),
  reserveId:vi.fn(async()=>({durable:true,id:'reserved_file_001'})),
  getFile:vi.fn(async()=>stored),
  stillApproved:vi.fn(async()=>true),
  createFile:vi.fn(async(x)=>{stored={id:x.id,name:x.name,parents:[x.parent],size:x.bytes.byteLength,sha256Checksum:x.sha,appProperties:{matosReceiptKey:x.key},trashed:false};}),
 };
 return io;
}
describe('Núcleo de arquivamento inativo',()=>{
 it('desativado por padrão, não lê nem grava',async()=>{
  const io=setup();
  expect(await archiveReceipt(job,io)).toEqual({status:'disabled'});
  for(const fn of Object.values(io))expect(fn).not.toHaveBeenCalled();
 });
 it('nega destino fora da árvore',async()=>{
  const io=setup();io.destinationChain.mockResolvedValueOnce([folder(job.root_id),folder('middle_folder_001','foreign_folder_01'),folder(job.destination_id,'middle_folder_001')]);
  await expect(archiveReceipt(job,io,{enabled:true})).rejects.toMatchObject({code:'destination_not_verified'});
  expect(io.createFile).not.toHaveBeenCalled();
 });
 it('bloqueia revisão de duplicidade incompleta',async()=>{
  const io=setup();io.reconcile.mockResolvedValueOnce({complete:false});
  await expect(archiveReceipt(job,io,{enabled:true})).rejects.toMatchObject({code:'duplicate_review_required'});
  expect(io.createFile).not.toHaveBeenCalled();
 });
 it('bloqueia fonte substituída',async()=>{
  const io=setup();io.readCurrentSource.mockResolvedValueOnce({objectId:job.source_object_id,version:'v2',currentPaid:true,bytes});
  await expect(archiveReceipt(job,io,{enabled:true})).rejects.toMatchObject({code:'source_changed'});
  expect(io.createFile).not.toHaveBeenCalled();
 });
 it('exige reserva durável',async()=>{
  const io=setup();io.reserveId.mockResolvedValueOnce({durable:false,id:'reserved_file_001'});
  await expect(archiveReceipt(job,io,{enabled:true})).rejects.toMatchObject({code:'reservation_missing'});
  expect(io.createFile).not.toHaveBeenCalled();
 });
 it('nova tentativa não cria segunda cópia',async()=>{
  const io=setup();
  const first=await archiveReceipt(job,io,{enabled:true});
  const second=await archiveReceipt(job,io,{enabled:true});
  expect(first).toEqual(second);
  expect(first.status).toBe('archived');
  expect(io.createFile).toHaveBeenCalledTimes(1);
 });
 it('rejeita tarefa não aprovada',async()=>{
  const io=setup();
  await expect(archiveReceipt({...job,status:'possivel_duplicado'},io,{enabled:true})).rejects.toMatchObject({code:'invalid_job'});
  expect(io.createFile).not.toHaveBeenCalled();
 });
});
