import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {prepareArchiveReview,runPersistentArchive} from '../../supabase/functions/_shared/drive-archive-persistence.mjs';

test('PostgreSQL: aprovação, disputa entre sessões, queda e retomada sem duplicação',async t=>{
  const url=new URL(process.env.MATOS_TEST_DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname) && url.pathname==='/matos_archive_test','use um banco descartável local vazio');
  const pool=new pg.Pool({connectionString:url.href});
  const connections=[];
  t.after(async()=>{for(const connection of connections)connection.release();await pool.end();});
  await pool.query(await readFile(new URL('./archive-fixture.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../../supabase/migrations/20261207012646_drive_archive_execution.sql',import.meta.url),'utf8'));
  const db=await pool.connect(),other=await pool.connect();
  connections.push(db,other);
  const runQuery=(client,queue,action,data={})=>client.query('select public.drive_archive_transition($1,$2,$3) as value',[queue,action,data]).then(r=>r.rows[0].value);
  for(const role of ['anon','authenticated']){
    await db.query('set role '+role);
    await assert.rejects(db.query("select public.drive_archive_transition(null,'claim','{}')"),{code:'42501'});
    await assert.rejects(db.query('select * from public.drive_archive_operations'),{code:'42501'});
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
      store.set(x.id,{id:x.id,name:x.name,parents:[x.parent],size:x.bytes.length,sha256Checksum:x.sha,mimeType:x.mime,trashed:false,appProperties:{matosReceiptKey:x.key}});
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
  await pool.query("update drive_archive_plan set state='legacy_verified', existing_drive_id='legacy_receipt_01'");
  assert.equal((await db.query('select * from drive_archive_sources')).rowCount,0);
  await assert.rejects(runQuery(db,queue,'claim',ref),/source_ineligible/);
});
