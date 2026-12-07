// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {archiveAction} from '../../supabase/functions/drive-oauth/archive.ts';
import {runPersistentArchive,prepareArchiveReview} from '../../supabase/functions/_shared/drive-archive-persistence.mjs';

const id='11111111-1111-4111-a111-111111111111';
const actor='22222222-2222-4222-a222-222222222222';
const deps=()=>({db:vi.fn(),storage:vi.fn(),access:vi.fn(),root:'root_folder_00001'});

describe('Aprovação individual na homologação',()=>{
  it('mantém o executor bloqueado mesmo com parâmetros de ativação no pedido',async()=>{
    const io=deps();
    expect(await archiveAction('archive-run',{queue_id:id,enabled:true},actor,io)).toEqual({status:'disabled',sync_enabled:false});
    expect(io.db).not.toHaveBeenCalled();expect(io.access).not.toHaveBeenCalled();expect(io.storage).not.toHaveBeenCalled();
  });
  it('registra somente a revisão exibida e o ator validado no servidor',async()=>{
    const io=deps();io.db.mockResolvedValue({approved:true});
    await archiveAction('archive-approve',{queue_id:id,review_id:id,confirmed:true,actor:'other',target_path:'foreign'},actor,io);
    expect(io.db).toHaveBeenCalledWith('rpc/drive_archive_transition','','POST',{p_queue:id,p_action:'approve',p_data:{actor,review_id:id,confirmed:true}});
    expect(io.access).not.toHaveBeenCalled();
  });
  it.each([{queue_id:id,review_id:id},{queue_id:'any',confirmed:true},{queue_id:id,confirmed:true,review_id:'any'}])('exige um item e confirmação explícita',async body=>{
    const io=deps();await expect(archiveAction('archive-approve',body,actor,io)).rejects.toThrow();expect(io.db).not.toHaveBeenCalled();
  });
  it('recusa uma cópia já reconhecida antes de consultar o Drive',async()=>{
    const io=deps();io.db.mockResolvedValue([]);
    await expect(archiveAction('archive-review',{queue_id:id},actor,io)).rejects.toThrow('source_ineligible');
    expect(io.access).not.toHaveBeenCalled();expect(io.storage).not.toHaveBeenCalled();
  });
  it('exige uma aprovação ligada à raiz atual antes de adquirir o bloqueio',async()=>{
    const transition=vi.fn();
    await expect(runPersistentArchive(id,{enabled:true,root:'another_root',transition,
      loadOperation:async()=>({source:{id},approved_at:'2026-12-01',review:{rootId:'old_root'}})})).rejects.toThrow('approval_required');
    expect(transition).not.toHaveBeenCalled();
  });
  it('recusa um destino fora da estrutura financeira antes de preparar a revisão',async()=>{
    const transition=vi.fn(),getFile=vi.fn();
    await expect(prepareArchiveReview({target_path:'pasta externa/recibo.pdf'},actor,{drive:{getFile},readBytes:async()=>new Uint8Array(1),transition})).rejects.toThrow('invalid_path');
    expect(transition).not.toHaveBeenCalled();expect(getFile).not.toHaveBeenCalled();
  });
});
