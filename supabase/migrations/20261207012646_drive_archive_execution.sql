-- Homologação. Nenhum agendamento, trigger de envio ou chamada de rede.
-- Somente o servidor pode consultar os metadados e operar os controles.
create view public.drive_archive_sources with (security_invoker = true) as
select q.id, q.source_object_id, q.source_version, q.source_path, q.source_mime,
       q.size_bytes, q.charge_id, q.tenant_id, q.imovel_id, q.codigo_documental,
       q.competence, q.target_path, r.folder_id as financial_id,
       m.month_folder_id, m.year_folder_id
from public.drive_archive_plan p
join public.drive_receipt_queue q on q.id = p.queue_id
join public.drive_imoveis d on d.imovel_id = q.imovel_id and d.codigo_documental = q.codigo_documental and d.oauth_status = 'validado'
join public.cobrancas c on c.id = q.charge_id and c.status = 'pago' and c.comprovante_path = q.source_path
  and c.imovel_id = q.imovel_id and c.inquilino_id = q.tenant_id and date_trunc('month', c.competencia)::date = q.competence
  and c.comprovante_tipo = q.source_mime
join storage.objects o on o.id = q.source_object_id and o.version = q.source_version and o.name = q.source_path
  and o.bucket_id = 'comprovantes' and o.archived_at is null and not coalesce(o.is_delete_marker, false)
  and o.metadata->>'size' = q.size_bytes::text
join public.drive_receipt_root r on r.singleton
left join public.drive_receipt_months m on m.competence = q.competence
where p.active and q.active and p.source_object_id = q.source_object_id and p.source_version = q.source_version
  and p.target_path = q.target_path and p.codigo_documental = q.codigo_documental and p.competence = q.competence
  and p.existing_drive_id is null and p.verified_sha256 is null and q.candidate_count = 0
  and p.state in ('blocked_missing_month','blocked_reconciliation') and q.status in ('pasta_mes_ausente','aguarda_permissao')
  and q.size_bytes between 1 and 20971520
  and not exists (select 1 from public.drive_receipt_verifications v where v.source_object_id = q.source_object_id and v.source_version = q.source_version)
  and not exists (select 1 from public.drive_receipt_inventory i where i.codigo_documental = q.codigo_documental and i.competence = q.competence)
  and not exists (select 1 from public.cobrancas other where other.id <> c.id and other.status = 'pago' and other.comprovante_path is not null
    and (other.comprovante_path = q.source_path or (other.imovel_id = q.imovel_id and date_trunc('month',other.competencia)::date = q.competence)));

create table public.drive_archive_operations (
  queue_id uuid primary key references public.drive_archive_plan(queue_id),
  review_id uuid not null unique default gen_random_uuid(),
  source jsonb not null, review jsonb, reviewer uuid,
  reviewed_at timestamptz, approved_at timestamptz, approved_by uuid,
  check ((review is null) = (reviewer is null) and (review is null) = (reviewed_at is null)),
  lease_id uuid, lease_until timestamptz, result jsonb,
  check ((lease_id is null) = (lease_until is null)),
  check ((approved_at is null) = (approved_by is null))
);
create table public.drive_archive_reservations (
  kind text not null check (kind in ('file','folder')),
  operation_key text not null check (operation_key ~ '^[a-f0-9]{64}$'),
  drive_id text not null unique check (drive_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  binding jsonb not null, created_at timestamptz not null default now(),
  primary key (kind, operation_key)
);
create table public.drive_archive_attempt_events (
  id bigint generated always as identity primary key,
  queue_id uuid not null references public.drive_archive_operations(queue_id),
  review_id uuid not null, attempt uuid, event text not null,
  actor uuid, details jsonb not null default '{}', event_at timestamptz not null default now()
);
create index drive_archive_attempt_events_queue on public.drive_archive_attempt_events(queue_id, id desc);
alter table public.drive_archive_operations enable row level security;
alter table public.drive_archive_reservations enable row level security;
alter table public.drive_archive_attempt_events enable row level security;
revoke all on public.drive_archive_sources,public.drive_archive_operations,public.drive_archive_reservations,public.drive_archive_attempt_events from public, anon, authenticated, service_role;
grant select on public.drive_archive_sources to service_role;
grant select, insert, update on public.drive_archive_operations to service_role;
grant select, insert on public.drive_archive_reservations,public.drive_archive_attempt_events to service_role;
grant usage on sequence public.drive_archive_attempt_events_id_seq to service_role;

-- One row per queue item serializes reviews, leases and terminal outcomes. The
-- entire source snapshot is re-read at each transition, including before I/O.
create function public.drive_archive_transition(p_queue uuid, p_action text, p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  op public.drive_archive_operations;
  src jsonb;
  reservation public.drive_archive_reservations;
  actor_id uuid := (p_data->>'actor')::uuid;
  token uuid := (p_data->>'lease')::uuid;
  ts timestamptz;
  event_name text;
  payload jsonb := '{}';
  response jsonb := '{}';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_queue::text, 433));
  select * into op from public.drive_archive_operations where queue_id=p_queue for update;
  select to_jsonb(s) into src from public.drive_archive_sources s where s.id=p_queue;
  ts := clock_timestamp();

  if p_action='release' then
    update public.drive_archive_operations set lease_id=null,lease_until=null where queue_id=p_queue and lease_id=token;
    return '{}';
  end if;
  if p_action='failure' then
    if op.lease_id is distinct from token or token is null or op.result is not null then return '{}'; end if;
    event_name := 'attempt_failed';
    payload := jsonb_build_object('code', case when p_data->>'code' ~ '^[a-z_]{1,60}$' then p_data->>'code' else 'operation_failed' end);
    update public.drive_archive_operations set lease_id=null,lease_until=null where queue_id=p_queue;
  else
    if src is null then raise exception 'source_ineligible'; end if;
    if p_action='review' then
      if actor_id is null or p_data->'source' is distinct from src or jsonb_typeof(p_data->'review') is distinct from 'object'
        or jsonb_array_length(p_data->'review'->'steps') is distinct from 6 or op.result is not null or op.lease_until>ts then raise exception 'review_unavailable'; end if;
      if op.review = p_data->'review' and op.source=src and op.reviewer=actor_id and op.reviewed_at>ts-interval '15 minutes' then
        return jsonb_build_object('review_id',op.review_id,'approved',op.approved_at is not null);
      end if;
      if op.lease_id is not null then
        insert into public.drive_archive_attempt_events(queue_id,review_id,attempt,event) values(p_queue,op.review_id,op.lease_id,'attempt_interrupted');
      end if;
      insert into public.drive_archive_operations(queue_id,source,review,reviewer,reviewed_at)
        values(p_queue,src,p_data->'review',actor_id,ts) on conflict(queue_id) do update set
        source=excluded.source,review=excluded.review,reviewer=excluded.reviewer,review_id=gen_random_uuid(),reviewed_at=ts,
        approved_at=null,approved_by=null,lease_id=null,lease_until=null returning * into op;
      event_name := 'review_prepared';
      payload := jsonb_build_object('source_version',src->>'source_version','target_path',src->>'target_path','review',op.review);
      response := jsonb_build_object('review_id',op.review_id,'approved',false);
    else
      if op.queue_id is null or op.source<>src or op.review_id is distinct from (p_data->>'review_id')::uuid then raise exception 'review_changed'; end if;
      if p_action='approve' then
        if actor_id is null or op.reviewer is distinct from actor_id or op.review is null or op.result is not null or p_data->'confirmed' is distinct from 'true'::jsonb then raise exception 'approval_required'; end if;
        if op.approved_at is not null then return '{"approved":true}'; end if;
        if op.reviewed_at<=ts-interval '15 minutes' then raise exception 'review_expired'; end if;
        update public.drive_archive_operations set approved_at=ts,approved_by=actor_id where queue_id=p_queue;
        event_name := 'approved'; response := '{"approved":true}';
      else
        if op.result is not null and p_action='claim' then return jsonb_build_object('result',op.result); end if;
        if op.approved_at is null or op.approved_at<=ts-interval '24 hours' or op.result is not null then raise exception 'approval_required'; end if;
        if p_action='claim' then
          if op.lease_until>ts then raise exception 'job_busy'; end if;
          if op.lease_id is not null then
            insert into public.drive_archive_attempt_events(queue_id,review_id,attempt,event) values(p_queue,op.review_id,op.lease_id,'attempt_interrupted');
          end if;
          token := gen_random_uuid();
          update public.drive_archive_operations set lease_id=token,lease_until=ts+interval '2 minutes' where queue_id=p_queue;
          event_name := 'attempt_started'; response := jsonb_build_object('id',token,'durable',true);
        else
          if token is null or op.lease_id is distinct from token or op.lease_until<=ts then raise exception 'lease_expired'; end if;
          update public.drive_archive_operations set lease_until=ts+interval '2 minutes' where queue_id=p_queue;
          case p_action
            when 'check' then return '{"approved":true}';
            when 'lookup','reserve' then
              if p_action='reserve' then
                insert into public.drive_archive_reservations(kind,operation_key,drive_id,binding)
                  values(p_data->>'kind',p_data->>'key',p_data->>'id',p_data->'binding') on conflict(kind,operation_key) do nothing;
              end if;
              select * into reservation from public.drive_archive_reservations where kind=p_data->>'kind' and operation_key=p_data->>'key';
              if reservation.drive_id is null then return 'null'::jsonb; end if;
              if reservation.binding is distinct from p_data->'binding' then raise exception 'reservation_conflict'; end if;
              return jsonb_build_object('id',reservation.drive_id,'durable',true);
            when 'intent' then
              event_name := p_data->>'event';
              if event_name is null or event_name not in ('folder_create_intent','folder_verified','file_create_intent') then raise exception 'invalid_event'; end if;
              payload := jsonb_build_object('drive_id',p_data->>'driveId','operation_key',p_data->>'operationKey');
            when 'complete' then
              if coalesce(p_data->'result'->>'status','') not in ('archived','already_archived') or
                coalesce(p_data->'result'->>'driveId','') !~ '^[A-Za-z0-9_-]{10,200}$' or
                p_data->'result'->>'sha256' is distinct from op.review->>'sha256' or op.review->>'sha256' is null then raise exception 'invalid_result'; end if;
              event_name := p_data->'result'->>'status'; payload := p_data->'result';
              update public.drive_archive_operations set result=payload,lease_id=null,lease_until=null where queue_id=p_queue;
            else raise exception 'unknown_action';
          end case;
        end if;
      end if;
    end if;
  end if;
  insert into public.drive_archive_attempt_events(queue_id,review_id,attempt,actor,event,details)
    values(p_queue,op.review_id,token,actor_id,event_name,payload);
  return response;
end $$;
revoke all on function public.drive_archive_transition(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.drive_archive_transition(uuid,text,jsonb) to service_role;

-- Persist the eligible backlog without approving anything or contacting Drive.
with pending as (
  insert into public.drive_archive_operations(queue_id,source)
  select s.id,to_jsonb(s) from public.drive_archive_sources s
  returning queue_id,review_id
)
insert into public.drive_archive_attempt_events(queue_id,review_id,event)
select queue_id,review_id,'awaiting_review' from pending;
