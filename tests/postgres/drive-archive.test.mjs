import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {createHash} from 'node:crypto';
import {prepareArchiveReview,runPersistentArchive} from '../../supabase/functions/_shared/drive-archive-persistence.mjs';

test('PostgreSQL: aprovação, disputa entre sessões, queda e retomada sem duplicação',async t=>{
  const url=new URL(process.env.MATOS_TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname==='/matos_archive_test','use um banco descartável local vazio');
  const pool=new pg.Pool({connectionString:url.href});
  const connections=[];
  t.after(async()=>{for(const connection of connections)connection.release();await pool.end();});
  await pool.query(await readFile(new URL('./archive-fixture.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../supabase/migrations/20261207012646_drive_archive_execution.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../supabase/migrations/20261208040728_drive_receipt_intake_release.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../supabase/migrations/20261208041302_drive_archive_consume_pending_batch.sql',import.meta.url),'utf8'));
  // Even a large backlog consumes at most one batch per plan request.
  await pool.query('insert into drive_receipt_changes select gen_random_uuid() from generate_series(1,500)');
  await pool.query('select drive_prepare_archive()');
  assert.equal((await pool.query('select charge_id from drive_receipt_changes')).rowCount,1);
  await pool.query('select drive_prepare_archive()');
  assert.equal((await pool.query('select charge_id from drive_receipt_changes')).rowCount,0);
  const db=await pool.connect(),other=await pool.connect();
  connections.push(db,other);
  const runQuery=(client,queue,action,data={})=>client.query('select public.drive_archive_transition($1,$2,$3) as value',[queue,action,data]).then(r=>r.rows[0].value);
  for(const role of ['anon','authenticated']){
    await db.query('set role '+role);
    await assert.rejects(db.query("select public.drive_archive_transition(null,'claim','{}')"),{code:'42501'});
    await assert.rejects(db.query('select * from public.drive_archive_operations'),{code:'42501'});
    await assert.rejects(db.query('select drive_release_manual_upload(null,null,null,null)'),{code:'42501'});
    await assert.rejects(db.query('select * from drive_archive_panel_items'),{code:'42501'});
    await assert.rejects(db.query('delete from drive_receipt_changes'),{code:'42501'});
    await db.query('reset role');
  }
  await Promise.all([db.query('set role service_role'),other.query('set role service_role')]);
  const source=(await db.query('select to_jsonb(s) as s from drive_archive_sources s')).rows[0].s;
  const actor=crypto.randomUUID(), queue=source.id, root='root_folder_00001';
  const folder=(id,name,parents,key)=>({id,name,parents,mimeType:'application/vnd.google-apps.folder',trashed:false,ownedByMe:true,capabilities:{canAddChildren:true},appProperties:{matosFolderKey:key}});
  const store=new Map([[root,folder(root,'Matos',[])],[source.financial_id,folder(source.financial_id,'04. COMPROVANTES DE PAGAMENTO',[root])]]);
  let sequence=0, writes=0, interrupt=true;
  const drive={
    getFile:async id=>store.get(id)??null,
    listChildren:async parent=>[...store.values()].filter(f=>f.parents.includes(parent)),
    generateId:async()=>'google_reserved_'+(++sequence),
    createFolder:async x=>{assert.ok(!store.has(x.id));store.set(x.id,folder(x.id,x.name,[x.parent],x.key));},
    createFile:async x=>{
      assert.ok(!store.has(x.id));writes++;
      store.set(x.id,{id:x.id,name:x.name,parents:[x.parent],size:x.bytes.length,sha256Checksum:createHash('sha256').update(x.bytes).digest('hex'),mimeType:x.mime,trashed:false,appProperties:{matosReceiptKey:x.key}});
      if(interrupt){interrupt=false;throw Error('simulated loss of response');}
    }
  };
  const deps={root,drive,transition:(...args)=>runQuery(db,...args),readBytes:async()=>new Uint8Array([1,2,3]),
    loadOperation:async id=>(await db.query('select * from drive_archive_operations where queue_id=$1',[id])).rows[0]};
  assert.deepEqual(await runPersistentArchive(queue,{enabled:false}),{status:'disabled'});
  const review=await prepareArchiveReview(source,actor,deps);
  assert.equal((await prepareArchiveReview(source,actor,deps)).review_id,review.review_id);
  const ref={review_id:review.review_id};
  await assert.rejects(runQuery(db,queue,'claim',ref),/approval_required/);
  await assert.rejects(runQuery(db,queue,'approve',{...ref,actor:crypto.randomUUID(),confirmed:true}),/approval_required/);
  await assert.rejects(runQuery(db,queue,'approve',{...ref,actor,confirmed:false}),/approval_required/);
  for(let i=0;i<2;i++) await runQuery(db,queue,'approve',{...ref,actor,confirmed:true});
  // Force actual contention: second connection must observe the committed lease.
  await db.query('begin');
  const first=await runQuery(db,queue,'claim',ref);
  const rival=assert.rejects(runQuery(other,queue,'claim',ref),/job_busy/);
  await db.query('commit');await rival;
  await pool.query("update drive_archive_operations set lease_until=now()-interval '1 second' where queue_id=$1",[queue]);
  const successor=await runQuery(other,queue,'claim',ref);
  await assert.rejects(runQuery(db,queue,'check',{...ref,lease:first.id}),/lease_expired/);
  await runQuery(db,queue,'release',{...ref,lease:first.id});
  assert.equal((await runQuery(other,queue,'check',{...ref,lease:successor.id})).approved,true);
  await runQuery(other,queue,'release',{...ref,lease:successor.id});
  await assert.rejects(runPersistentArchive(queue,{...deps,enabled:true}),/operation_failed/);
  const result=await runPersistentArchive(queue,{...deps,enabled:true});
  assert.equal(result.status,'archived');
  assert.deepEqual(await runPersistentArchive(queue,{...deps,enabled:true}),result);
  assert.equal(writes,1);assert.equal(sequence,6);
  const counts=Object.fromEntries((await db.query('select event,count(*)::int as n from drive_archive_attempt_events group by event')).rows.map(r=>[r.event,r.n]));
  for (const event of ['approved','attempt_interrupted','attempt_failed','file_create_intent','archived']) assert.equal(counts[event],1,event);
  await assert.rejects(db.query('delete from drive_archive_attempt_events'),{code:'42501'});
  await t.test('cobrança fictícia com WebP entra na fila e só a revisão aprovada libera uma cópia',async()=>{
    const image=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
    const charge=crypto.randomUUID(), object=crypto.randomUUID(), storage=new Map();
    const ui=await readFile(new URL('../../simple-ui.js',import.meta.url),'utf8');
    const form=ui.slice(ui.indexOf('// Comprovante de pagamento'),ui.indexOf('// Comprovantes privados:'));
    const save=new Function('fetch','SUPA_URL','KEY','session','dbInsert',form+';return savePaymentWithProof')(
      async(url,{method,headers,body})=>{
        assert.equal(method,'POST');assert.equal(headers['x-upsert'],'false');
        const prefix='https://matos.test/storage/v1/object/comprovantes/';
        assert.ok(url.startsWith(prefix));
        const key=decodeURIComponent(url.slice(prefix.length));
        const bytes=new Uint8Array(await body.arrayBuffer());storage.set(key,bytes);
        await pool.query('insert into storage.objects values($1,$2,$3,$4,null,false,$5)',[object,'v2',key,'comprovantes',{size:bytes.length,mimetype:body.type}]);
        return new Response(null,{status:201});
      },'https://matos.test','fixture',{access_token:'fixture'},async(table,entry)=>{
        assert.equal(table,'cobrancas');assert.ok(storage.has(entry.comprovante_path));
        const saved=await pool.query("insert into cobrancas select $1,$2,$3,imovel_id,tenant_id,date '2026-09-01',$4 from drive_receipt_queue where id=$5 returning *",
          [charge,entry.status,entry.comprovante_path,entry.comprovante_tipo,queue]);
        return saved.rows;
      });
    const saved=await save({status:'pendente'},null,new File([image],'comprovante.webp',{type:'image/webp'}));
    const path=saved.comprovante_path;
    assert.equal((await db.query('select * from drive_receipt_changes where charge_id=$1',[charge])).rowCount,0);
    await pool.query("update cobrancas set status='pago' where id=$1",[charge]);
    assert.equal((await db.query('select * from drive_receipt_changes where charge_id=$1',[charge])).rowCount,1);
    await db.query('select drive_prepare_archive()');
    const receipt=(await db.query('select to_jsonb(s) as s from drive_archive_sources s where s.charge_id=$1',[charge])).rows[0].s;
    assert.match(receipt.target_path,/2026-09_01\.webp$/);
    const original=Buffer.from(image);
    const intake={...deps,enabled:true,readBytes:async s=>{assert.equal(s.source_path,path);return storage.get(path);}};
    const reviewed=await prepareArchiveReview(receipt,actor,intake);
    const release=(who=actor,revision=reviewed.review_id,destination=root)=>db.query('select drive_release_manual_upload($1,$2,$3,$4) as r',[receipt.id,revision,who,destination]);
    await assert.rejects(release(),/current_approval_required/);
    await runQuery(db,receipt.id,'approve',{actor,review_id:reviewed.review_id,confirmed:true});
    await assert.rejects(release(crypto.randomUUID()),/current_approval_required/);
    await assert.rejects(release(actor,crypto.randomUUID()),/current_approval_required/);
    await assert.rejects(release(actor,reviewed.review_id,'other_root_folder'),/current_approval_required/);
    assert.equal((await db.query('select released from drive_archive_panel_items where queue_id=$1',[receipt.id])).rows[0].released,false);
    await release();await release();
    assert.equal((await db.query("select * from drive_archive_attempt_events where queue_id=$1 and actor=$2 and event='manual_upload_authorized'",[receipt.id,actor])).rowCount,1);
    assert.equal((await db.query('select released from drive_archive_panel_items where queue_id=$1',[receipt.id])).rows[0].released,true);
    const priorWrites=writes;
    const archived=await runPersistentArchive(receipt.id,intake);
    assert.equal(archived.status,'archived');
    assert.deepEqual(await runPersistentArchive(receipt.id,intake),archived);
    assert.equal(writes,priorWrites+1);
    assert.equal(archived.sha256,createHash('sha256').update(original).digest('hex'));
    assert.deepEqual(Buffer.from(storage.get(path)),original);
    await assert.rejects(release(),/current_approval_required/);
    await pool.query("update cobrancas set status='pendente' where id=$1",[charge]);
    await db.query('select drive_prepare_archive()');
    assert.equal((await db.query('select * from drive_archive_panel_items where queue_id=$1',[receipt.id])).rowCount,0);
  });
  await pool.query("update drive_archive_plan set state='legacy_verified', existing_drive_id='legacy_receipt_01'");
  assert.equal((await db.query('select * from drive_archive_sources')).rowCount,0);
  await assert.rejects(runQuery(db,queue,'claim',ref),/source_ineligible/);
});
