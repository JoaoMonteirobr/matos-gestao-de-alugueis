-- A payment writes only to this local inbox. Planning and external I/O stay off the payment transaction.
create table public.drive_receipt_changes (
  charge_id uuid primary key
);
alter table public.drive_receipt_changes enable row level security;
revoke all on public.drive_receipt_changes from public, anon, authenticated, service_role;
grant select, delete on public.drive_receipt_changes to service_role;

create function public.drive_enqueue_paid_receipt() returns trigger
language plpgsql security definer set search_path = '' as $$
declare charge uuid;
begin
  if tg_op <> 'DELETE' and new.status = 'pago' and nullif(new.comprovante_path,'') is not null then
    charge := new.id;
  elsif tg_op <> 'INSERT' and old.status = 'pago' and nullif(old.comprovante_path,'') is not null then
    charge := old.id;
  else
    return null;
  end if;
  insert into public.drive_receipt_changes(charge_id) values(charge)
    on conflict(charge_id) do update set charge_id=excluded.charge_id;
  return null;
end $$;
revoke all on function public.drive_enqueue_paid_receipt() from public, anon, authenticated, service_role;
create trigger drive_enqueue_paid_receipt after insert or delete or update of status,comprovante_path,
  comprovante_tipo,imovel_id,inquilino_id,competencia on public.cobrancas
  for each row execute function public.drive_enqueue_paid_receipt();

-- Include receipts saved before the trigger was installed.
insert into public.drive_receipt_changes(charge_id)
select id from public.cobrancas where status='pago' and nullif(comprovante_path,'') is not null;

CREATE OR REPLACE FUNCTION public.drive_simulate_receipts()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(77040321);
 UPDATE public.drive_receipt_queue SET active=false WHERE active;
 WITH raw AS (
 SELECT c.id charge_id,c.imovel_id,c.inquilino_id tenant_id,date_trunc('month',c.competencia)::date competence,
 c.comprovante_path source_path,c.comprovante_tipo source_mime,
 o.id source_object_id,o.version source_version,
 CASE WHEN (o.metadata->>'size') ~ '^[0-9]{1,15}$' THEN (o.metadata->>'size')::bigint END size_bytes,
 d.codigo_documental,d.oauth_status,
 i.endereco,i.numero,t.nome tenant_name,
 m.month_folder_id,
 count(*) over(partition by o.id,o.version) reference_count,
 count(*) over(partition by c.imovel_id,date_trunc('month',c.competencia)) period_count
 FROM public.cobrancas c
 JOIN storage.objects o ON o.bucket_id='comprovantes' AND o.name=c.comprovante_path AND coalesce(o.is_delete_marker,false)=false AND o.archived_at IS NULL
 LEFT JOIN public.drive_imoveis d ON d.imovel_id=c.imovel_id
 LEFT JOIN public.imoveis i ON i.id=c.imovel_id
 LEFT JOIN public.inquilinos t ON t.id=c.inquilino_id
 LEFT JOIN public.drive_receipt_months m ON m.competence=date_trunc('month',c.competencia)::date
 WHERE c.status='pago' AND c.competencia IS NOT NULL AND c.imovel_id IS NOT NULL
 AND nullif(c.comprovante_path,'') IS NOT NULL AND nullif(o.version,'') IS NOT NULL
 ), plans AS (
 SELECT DISTINCT ON (source_object_id,source_version) raw.*,
 (SELECT count(*)::integer FROM public.drive_receipt_inventory f WHERE f.competence=raw.competence AND f.codigo_documental=raw.codigo_documental) candidates,
 CASE source_mime WHEN 'application/pdf' THEN '.pdf' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' WHEN 'image/webp' THEN '.webp' ELSE NULL END extension
 FROM raw ORDER BY source_object_id,source_version,charge_id
 ), ready AS (
 SELECT plans.*,
 CASE WHEN codigo_documental IS NOT NULL AND tenant_name IS NOT NULL AND endereco IS NOT NULL AND extension IS NOT NULL
 THEN '04. COMPROVANTES DE PAGAMENTO/'||to_char(competence,'YYYY')||'/'||to_char(competence,'MM')||'. '||
 (ARRAY['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'])[extract(month from competence)::int]||'/'||
 left(trim(regexp_replace(coalesce(endereco,'')||' '||coalesce(numero,''),'[[:cntrl:]/\\]',' ','g')),100)||'/'||codigo_documental||'/'||
 left(trim(regexp_replace(tenant_name,'[[:cntrl:]/\\]',' ','g')),100)||'/'||
 'ALUGUEL_'||codigo_documental||'_'||to_char(competence,'YYYY-MM')||'_01'||extension END dest,
 CASE WHEN reference_count<>1 OR period_count<>1 OR codigo_documental IS NULL OR tenant_id IS NULL OR nullif(trim(tenant_name),'') IS NULL OR nullif(trim(endereco),'') IS NULL OR size_bytes IS NULL OR size_bytes<=0 OR extension IS NULL OR oauth_status IS DISTINCT FROM 'validado' THEN 'revisao'
 WHEN candidates>0 THEN 'possivel_duplicado'
 WHEN month_folder_id IS NULL THEN 'pasta_mes_ausente'
 ELSE 'aguarda_permissao' END stage
 FROM plans
 )
 INSERT INTO public.drive_receipt_queue(source_object_id,source_version,source_path,charge_id,imovel_id,tenant_id,competence,codigo_documental,source_mime,size_bytes,target_path,target_month_folder_id,candidate_count,status,active,simulated_at)
 SELECT source_object_id,source_version,source_path,charge_id,imovel_id,tenant_id,competence,codigo_documental,source_mime,size_bytes,dest,month_folder_id,candidates,stage,true,now() FROM ready
 ON CONFLICT(source_object_id,source_version) DO UPDATE SET
 source_path=excluded.source_path,charge_id=excluded.charge_id,imovel_id=excluded.imovel_id,tenant_id=excluded.tenant_id,competence=excluded.competence,codigo_documental=excluded.codigo_documental,source_mime=excluded.source_mime,size_bytes=excluded.size_bytes,target_path=excluded.target_path,target_month_folder_id=excluded.target_month_folder_id,candidate_count=excluded.candidate_count,status=excluded.status,active=true,simulated_at=excluded.simulated_at;
 SELECT jsonb_build_object('sync_enabled',false,'mode','simulation','total',(SELECT count(*) FROM public.drive_receipt_queue WHERE active),'source_count',(SELECT count(*) FROM public.cobrancas WHERE status='pago' AND nullif(comprovante_path,'') IS NOT NULL),'summary',coalesce((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) n FROM public.drive_receipt_queue WHERE active GROUP BY status) g),'{}'::jsonb)) INTO result;
 RETURN result;
END $function$
;

CREATE OR REPLACE FUNCTION public.drive_prepare_archive()
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE result jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(77040321);
 -- Deletion and reconciliation commit together. A concurrent new charge or update
 -- is visible to this pass or leaves a row for the next one.
 DELETE FROM public.drive_receipt_changes;
 IF FOUND THEN
   PERFORM public.drive_simulate_receipts();
 END IF;
 WITH current_plan AS (
 SELECT q.id queue_id,q.source_object_id,q.source_version,q.codigo_documental,q.competence,q.target_path,
 CASE WHEN v.n=1 THEN v.file_id END existing_drive_id,
 CASE WHEN v.n=1 THEN v.sha END verified_sha256,
 CASE WHEN v.n=1 AND q.status='possivel_duplicado' AND q.candidate_count=1 THEN 'legacy_verified'
 WHEN q.status='pasta_mes_ausente' THEN 'blocked_missing_month'
 WHEN q.status='aguarda_permissao' THEN 'blocked_reconciliation'
 ELSE 'blocked_review' END state
 FROM public.drive_receipt_queue q
 JOIN public.cobrancas c ON c.id=q.charge_id AND c.status='pago' AND c.comprovante_path=q.source_path AND c.imovel_id=q.imovel_id AND c.inquilino_id=q.tenant_id AND date_trunc('month',c.competencia)::date=q.competence
 JOIN storage.objects o ON o.id=q.source_object_id AND o.version=q.source_version AND o.name=q.source_path AND o.bucket_id='comprovantes' AND o.archived_at IS NULL AND coalesce(o.is_delete_marker,false)=false
 LEFT JOIN LATERAL (
 SELECT count(*) n,min(v.drive_file_id) file_id,min(v.source_sha256) sha
 FROM public.drive_receipt_verifications v JOIN public.drive_receipt_inventory f ON f.drive_file_id=v.drive_file_id AND f.competence=q.competence AND f.codigo_documental=q.codigo_documental
 WHERE v.source_object_id=q.source_object_id AND v.source_version=q.source_version AND v.status='identico' AND v.source_sha256=v.drive_sha256 AND v.source_sha256 IS NOT NULL
 ) v ON true
 WHERE q.active AND q.target_path IS NOT NULL AND q.codigo_documental IS NOT NULL
 ), changed AS (
 INSERT INTO public.drive_archive_plan(queue_id,source_object_id,source_version,codigo_documental,competence,target_path,existing_drive_id,verified_sha256,state,active)
 SELECT queue_id,source_object_id,source_version,codigo_documental,competence,target_path,existing_drive_id,verified_sha256,state,true FROM current_plan
 ON CONFLICT(queue_id) DO UPDATE SET codigo_documental=excluded.codigo_documental,competence=excluded.competence,target_path=excluded.target_path,existing_drive_id=excluded.existing_drive_id,verified_sha256=excluded.verified_sha256,state=excluded.state,active=true,prepared_at=now()
 WHERE (drive_archive_plan.codigo_documental,drive_archive_plan.competence,drive_archive_plan.target_path,drive_archive_plan.existing_drive_id,drive_archive_plan.verified_sha256,drive_archive_plan.state,drive_archive_plan.active) IS DISTINCT FROM (excluded.codigo_documental,excluded.competence,excluded.target_path,excluded.existing_drive_id,excluded.verified_sha256,excluded.state,true)
 RETURNING *
 )
 INSERT INTO public.drive_archive_events(queue_id,event,operation_key,details)
 SELECT queue_id,state,queue_id::text||':'||state||':'||md5(target_path||coalesce(existing_drive_id,'')||coalesce(verified_sha256,'')),jsonb_build_object('mode','simulation','real_upload',false,'existing_copy',existing_drive_id IS NOT NULL) FROM changed
 ON CONFLICT(operation_key) DO NOTHING;
 WITH inactive AS (UPDATE public.drive_archive_plan p SET active=false WHERE p.active AND NOT EXISTS (SELECT 1 FROM public.drive_receipt_queue q JOIN public.cobrancas c ON c.id=q.charge_id AND c.status='pago' AND c.comprovante_path=q.source_path AND c.imovel_id=q.imovel_id AND c.inquilino_id=q.tenant_id AND date_trunc('month',c.competencia)::date=q.competence JOIN storage.objects o ON o.id=q.source_object_id AND o.version=q.source_version AND o.name=q.source_path AND o.bucket_id='comprovantes' AND o.archived_at IS NULL AND coalesce(o.is_delete_marker,false)=false WHERE q.id=p.queue_id AND q.active AND q.target_path IS NOT NULL AND q.codigo_documental IS NOT NULL) RETURNING queue_id)
 INSERT INTO public.drive_archive_events(queue_id,event,operation_key) SELECT queue_id,'inactive',queue_id::text||':inactive' FROM inactive ON CONFLICT(operation_key) DO NOTHING;
 SELECT jsonb_build_object('sync_enabled',false,'mode','archive-plan','total',(SELECT count(*) FROM public.drive_archive_plan WHERE active),'summary',coalesce((SELECT jsonb_object_agg(state,n) FROM (SELECT state,count(*) n FROM public.drive_archive_plan WHERE active GROUP BY state) g),'{}'::jsonb),'events',(SELECT count(*) FROM public.drive_archive_events)) INTO result;
 RETURN result;
END $function$
;

revoke all on function public.drive_simulate_receipts(), public.drive_prepare_archive() from public, anon, authenticated;
grant execute on function public.drive_simulate_receipts(), public.drive_prepare_archive() to service_role;

create unique index drive_one_manual_release_per_review on public.drive_archive_attempt_events(queue_id,review_id)
  where event='manual_upload_authorized';

create function public.drive_release_manual_upload(p_queue uuid, p_review uuid, p_actor uuid, p_root text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare op public.drive_archive_operations; src jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_queue::text,433));
  select * into op from public.drive_archive_operations where queue_id=p_queue for update;
  select to_jsonb(s) into src from public.drive_archive_sources s where s.id=p_queue;
  if src is null or op.queue_id is null or op.source is distinct from src or p_actor is null
     or op.reviewer is distinct from p_actor or op.approved_by is distinct from p_actor
     or op.review_id is distinct from p_review or p_root is null or op.review->>'rootId' is distinct from p_root
     or op.approved_at is null or op.approved_at <= clock_timestamp()-interval '24 hours'
     or op.result is not null then raise exception 'current_approval_required'; end if;
  insert into public.drive_archive_attempt_events(queue_id,review_id,actor,event,details)
    values(p_queue,p_review,p_actor,'manual_upload_authorized','{"scope":"single_approved_copy","origin":"panel"}')
    on conflict (queue_id,review_id) where event='manual_upload_authorized' do nothing;
  return '{"released":true}'::jsonb;
end $$;
revoke all on function public.drive_release_manual_upload(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.drive_release_manual_upload(uuid,uuid,uuid,text) to service_role;

-- Join before pagination so older releases and newer receipts are equally reachable.
create view public.drive_archive_panel_items with (security_invoker=true) as
select p.queue_id,p.codigo_documental,p.competence,p.state,p.target_path,p.prepared_at,
       s.id is not null and o.result is null as reviewable, o.approved_at,o.approved_by,o.review_id,
       o.result is not null as completed,
       exists (select 1 from public.drive_archive_attempt_events e where e.queue_id=p.queue_id
         and e.review_id=o.review_id and e.event='manual_upload_authorized') as released
from public.drive_archive_plan p
left join public.drive_archive_sources s on s.id=p.queue_id
left join public.drive_archive_operations o on o.queue_id=p.queue_id
where p.active;
revoke all on public.drive_archive_panel_items from public,anon,authenticated;
grant select on public.drive_archive_panel_items to service_role;
