// @vitest-environment node
import {afterEach,describe,it,expect,vi} from 'vitest';
import {archiveAction} from '../../supabase/functions/drive-oauth/archive.ts';
import {rejectGoogleToken,reviewErrorCode} from '../../supabase/functions/drive-oauth/errors.ts';
import {runPersistentArchive,prepareArchiveReview} from '../../supabase/functions/_shared/drive-archive-persistence.mjs';

const id='11111111-1111-4111-a111-111111111111';
const actor='22222222-2222-4222-a222-222222222222';
const deps=()=>({db:vi.fn(),storage:vi.fn(),access:vi.fn(),root:'root_folder_00001'});

describe('Falhas públicas da conferência',()=>{
  it('reconhece a revogação do acesso somente durante a renovação',async()=>{
    const bad=()=>Response.json({error:'invalid_grant',error_description:'conteúdo privado'},{status:400});
    await expect(rejectGoogleToken(bad(),'refresh_token')).rejects.toThrow('drive_reconnect_required');
    await expect(rejectGoogleToken(bad(),'authorization_code')).rejects.toThrow('google_authorization_unavailable');
    await expect(rejectGoogleToken(Response.json({error:'invalid_client'},{status:401}),'refresh_token')).rejects.toThrow('google_authorization_unavailable');
    await expect(rejectGoogleToken(new Response('indisponível',{status:503}),'refresh_token')).rejects.toThrow('google_authorization_unavailable');
  });
  it('só devolve códigos conhecidos, sem propagar mensagens de serviços externos',()=>{
    for(const code of ['drive_reconnect_required','source_changed','duplicate_review_required']){
      expect(reviewErrorCode(Error(code))).toBe(code);
    }
    expect(reviewErrorCode(Error('conteúdo privado'))).toBe('archive_review_required');
    expect(reviewErrorCode({message:'drive_reconnect_required'})).toBe('archive_review_required');
  });
});

describe('Simulação individual em modo de leitura',()=>{
  const root='root_folder_00001', financial='drive_finance_001';
  const names=['04. COMPROVANTES DE PAGAMENTO','2026','11. Novembro','Rua Exemplo','TEST-01','Loja Exemplo'];
  const sha='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const folder=(key,name,parents)=>({id:key,name,parents,mimeType:'application/vnd.google-apps.folder',trashed:false,ownedByMe:true,capabilities:{canAddChildren:true}});
  function fixture(){
    const source={id,source_version:'v1',source_path:'exemplo/recibo.jpg',source_mime:'image/jpeg',size_bytes:3,
      target_path:[...names,'ALUGUEL_TEST-01_2026-11_01.jpg'].join('/'),competence:'2026-11-01',codigo_documental:'TEST-01',financial_id:financial};
    const op={source:{...source},review:{rootId:root,sha256:sha,steps:names.map((name,i)=>i===0?{name,existingId:financial}:{name})},
      review_id:id,approved_at:new Date(Date.now()-1000).toISOString(),approved_by:actor,lease_id:null,result:null};
    const io=deps();let reads=0;
    const state={afterRead:()=>{}};
    io.db.mockImplementation((table,query,...options)=>{
      expect(options).toHaveLength(0);
      if(table==='drive_archive_sources')return [{...source}];
      expect(table).toBe('drive_archive_operations');
      if(++reads===2)state.afterRead();
      return [structuredClone(op)];
    });
    io.storage.mockImplementation(async path=>{expect(path).toBe('exemplo/recibo.jpg');return new Response('abc');});
    io.access.mockResolvedValue('fixture');
    const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
      expect(init.method??'GET').toBe('GET');
      const u=new URL(url);
      expect(u.origin).toBe('https://www.googleapis.com');
      if(u.pathname==='/drive/v3/files/'+root)return Response.json(folder(root,'Matos',[]));
      expect(u.pathname).toBe('/drive/v3/files');
      const parent=u.searchParams.get('q');
      expect([root,financial].map(key=>"'"+key+"' in parents and trashed = false")).toContain(parent);
      return Response.json({files:parent.includes(root)?[folder(financial,names[0],[root])]:[]});
    });
    return {source,op,state,io,network,run:()=>archiveAction('archive-simulate',{queue_id:id,enabled:true},actor,io)};
  }
  afterEach(()=>vi.restoreAllMocks());
  it('relê a aprovação e só consulta Drive, Storage e banco',async()=>{
    const f=fixture();
    expect(await f.run()).toMatchObject({mode:'archive-simulation',sync_enabled:false,queue_id:id,sha256:sha,size_bytes:3,target_path:f.source.target_path,
      steps:names.map((name,i)=>({name,existing:i===0}))});
    expect(f.network).toHaveBeenCalledTimes(3);expect(f.io.db).toHaveBeenCalledTimes(4);
  });
  it.each([
    ['aprovação expirada',f=>{f.op.approved_at=new Date(Date.now()-86400001).toISOString();}],
    ['outro aprovador',f=>{f.op.approved_by='other';}],
    ['tarefa em execução',f=>{f.op.lease_id=id;}],
    ['arquivo já concluído',f=>{f.op.result={status:'archived'};}],
    ['origem alterada',f=>{f.source.source_version='v2';}]
  ])('recusa %s antes de abrir os serviços externos',async(_name,change)=>{
    const f=fixture();change(f);await expect(f.run()).rejects.toThrow();
    expect(f.io.storage).not.toHaveBeenCalled();expect(f.io.access).not.toHaveBeenCalled();
  });
  it('recusa conteúdo diferente com o mesmo tamanho',async()=>{
    const f=fixture();f.io.storage.mockResolvedValue(new Response('xyz'));
    await expect(f.run()).rejects.toThrow('source_changed');expect(f.network).not.toHaveBeenCalled();
  });
  it('recusa uma hierarquia diferente da aprovada',async()=>{
    const f=fixture();delete f.op.review.steps[0].existingId;
    await expect(f.run()).rejects.toThrow('path_changed');
  });
  it('descarta o resultado quando outra conferência substitui a aprovação durante as leituras',async()=>{
    const f=fixture();f.state.afterRead=()=>{f.op.review_id='changed';};
    await expect(f.run()).rejects.toThrow('approval_changed');
  });
});

describe('Liberação individual no painel',()=>{
  const request={queue_id:id,review_id:id,confirmed:true};
  it('usa a identidade da sessão e a raiz configurada no servidor',async()=>{
    const io=deps();io.db.mockResolvedValue({released:true});
    const result=await archiveAction('archive-release',{...request,actor:'outro',root:'outra'},actor,io);
    expect(io.db).toHaveBeenCalledExactlyOnceWith('rpc/drive_release_manual_upload','','POST',{p_queue:id,p_review:id,p_actor:actor,p_root:io.root});
    expect(result).toEqual({mode:'archive-release',queue_id:id,review_id:id,released:true,sync_enabled:false});
    expect(io.access).not.toHaveBeenCalled();expect(io.storage).not.toHaveBeenCalled();
  });
  it.each([{confirmed:false},{confirmed:'true'},{review_id:'inválido'}])('exige revisão e confirmação explícitas (%j)',async patch=>{
    const io=deps();
    await expect(archiveAction('archive-release',{...request,...patch},actor,io)).rejects.toThrow('manual_confirmation_required');
    expect(io.db).not.toHaveBeenCalled();
  });
});

describe('Envio manual de uma única revisão liberada',()=>{
  function fixture(){
    const io=deps(), request={queue_id:id,review_id:id,confirmed:true};
    const op={source:{id,source_object_id:id,source_version:'v1',target_path:'destino/recibo.jpg'},
      review:{rootId:io.root,sha256:'a'.repeat(64)},approved_at:new Date().toISOString(),approved_by:actor,review_id:id,result:null};
    const state={release:true};
    io.db.mockImplementation(async(table,query,method,body)=>{
      if(table==='drive_archive_operations')return [op];
      if(table==='drive_archive_attempt_events'){
        expect(new URLSearchParams(query).get('review_id')).toBe('eq.'+id);
        expect(new URLSearchParams(query).get('queue_id')).toBe('eq.'+id);
        expect(new URLSearchParams(query).get('event')).toBe('eq.manual_upload_authorized');
        return state.release?[{id:1}]:[];
      }
      expect(table).toBe('rpc/drive_archive_transition');expect(method).toBe('POST');
      expect(body).toMatchObject({p_action:'claim',p_queue:id,p_data:{review_id:id,actor}});
      // PostgreSQL rejected the claim after the source changed.
      throw Error('source_ineligible');
    });
    io.access.mockResolvedValue('fixture');
    return {io,op,state,request,run:()=>archiveAction('archive-manual',request,actor,io)};
  }
  it.each([
    ['sem confirmação',f=>{f.request.confirmed=false;}],
    ['outra revisão',f=>{f.op.review_id=actor;}],
    ['outro superadministrador',f=>{f.op.approved_by=id;}],
    ['outra raiz',f=>{f.op.review.rootId='foreign_folder_0001';}],
    ['sem liberação individual',f=>{f.state.release=false;}],
    ['aprovação vencida',f=>{f.op.approved_at=new Date(Date.now()-86400001).toISOString();}]
  ])('bloqueia %s antes de tocar em Drive e Storage',async(_name,change)=>{
    const f=fixture();change(f);await expect(f.run()).rejects.toThrow();
    expect(f.io.access).not.toHaveBeenCalled();expect(f.io.storage).not.toHaveBeenCalled();
    expect(f.io.db.mock.calls.every(args=>args.length===2)).toBe(true);
  });
  it('usa a revisão e o ator confirmados para a aquisição antes de ler ou enviar o original',async()=>{
    const f=fixture();await expect(f.run()).rejects.toThrow('source_ineligible');
    expect(f.io.db).toHaveBeenCalledTimes(3);expect(f.io.storage).not.toHaveBeenCalled();
  });
  it('retorna o resultado registrado quando a resposta do primeiro envio foi perdida',async()=>{
    const f=fixture();f.op.result={status:'archived',sha256:'b'.repeat(64)};
    expect(await f.run()).toMatchObject({...f.op.result,mode:'archive-manual',sync_enabled:false});
    expect(f.io.db).toHaveBeenCalledTimes(2);expect(f.io.access).not.toHaveBeenCalled();
  });
});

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
