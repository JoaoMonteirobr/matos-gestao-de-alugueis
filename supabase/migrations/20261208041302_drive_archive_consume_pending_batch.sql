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
 WITH pending AS MATERIALIZED (
   SELECT charge_id FROM public.drive_receipt_changes ORDER BY charge_id LIMIT 500
 )
 DELETE FROM public.drive_receipt_changes c USING pending WHERE c.charge_id=pending.charge_id;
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
