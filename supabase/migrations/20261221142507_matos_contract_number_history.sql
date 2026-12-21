-- Registro imutável de números de minutas. A reserva é feita somente após revisão.
create schema if not exists matos_contract_private;
revoke all on schema matos_contract_private from public, anon, authenticated;
grant usage on schema matos_contract_private to authenticated;

create table public.matos_contract_number_history (
  request_id uuid primary key,
  ano integer not null check (ano between 2020 and 2100),
  sequencia integer not null check (sequencia > 0),
  modalidade text not null check (modalidade in ('comercial','residencial')),
  imovel_id uuid not null,
  inquilino_id uuid not null,
  contrato_anterior_id uuid,
  reservado_em timestamptz not null default now(),
  reservado_por uuid not null,
  unique (ano, sequencia)
);
alter table public.matos_contract_number_history enable row level security;
revoke all on public.matos_contract_number_history from public, anon, authenticated;
grant select on public.matos_contract_number_history to authenticated;
create policy matos_contract_history_read on public.matos_contract_number_history
  for select to authenticated using ((select public.matos_is_superadmin()));

create function matos_contract_private.reserve_number(
  p_request_id uuid, p_ano integer, p_modalidade text, p_imovel_id uuid,
  p_inquilino_id uuid, p_contrato_anterior_id uuid default null
) returns text language plpgsql security definer set search_path = '' as $$
declare
  old_row public.matos_contract_number_history%rowtype;
  next_number integer;
  current_year integer := extract(year from now() at time zone 'America/Rio_Branco')::integer;
begin
  if auth.uid() is null or not coalesce(public.matos_is_superadmin(), false) then
    raise exception 'Acesso restrito ao superadministrador' using errcode='42501';
  end if;
  if p_request_id is null or p_ano is null or p_ano not between current_year and current_year + 1
     or p_modalidade is null or p_modalidade not in ('comercial','residencial')
     or p_imovel_id is null or p_inquilino_id is null then
    raise exception 'Dados da reserva inválidos';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(1652027, p_ano);
  select * into old_row from public.matos_contract_number_history where request_id=p_request_id;
  if found then
    if old_row.ano <> p_ano or old_row.modalidade <> p_modalidade
      or old_row.imovel_id <> p_imovel_id or old_row.inquilino_id <> p_inquilino_id
      or old_row.contrato_anterior_id is distinct from p_contrato_anterior_id
      or old_row.reservado_por <> auth.uid() then
      raise exception 'Identificador de reserva já utilizado';
    end if;
    return lpad(old_row.sequencia::text, greatest(2,length(old_row.sequencia::text)), '0') || '/' || old_row.ano::text;
  end if;
  if not exists(select 1 from public.imoveis where id=p_imovel_id)
     or not exists(select 1 from public.inquilinos where id=p_inquilino_id) then
    raise exception 'Imóvel ou inquilino não encontrado';
  end if;
  if p_contrato_anterior_id is not null and not exists(
    select 1 from public.contratos where id=p_contrato_anterior_id and imovel_id=p_imovel_id and inquilino_id=p_inquilino_id
  ) then raise exception 'Contrato anterior incompatível'; end if;
  select coalesce(max(sequencia),0)+1 into next_number from public.matos_contract_number_history where ano=p_ano;
  insert into public.matos_contract_number_history(request_id,ano,sequencia,modalidade,imovel_id,inquilino_id,contrato_anterior_id,reservado_por)
    values(p_request_id,p_ano,next_number,p_modalidade,p_imovel_id,p_inquilino_id,p_contrato_anterior_id,auth.uid());
  return lpad(next_number::text,greatest(2,length(next_number::text)),'0') || '/' || p_ano::text;
end $$;
revoke all on function matos_contract_private.reserve_number(uuid,integer,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function matos_contract_private.reserve_number(uuid,integer,text,uuid,uuid,uuid) to authenticated;

create function public.matos_reserve_contract_number(
  p_request_id uuid, p_ano integer, p_modalidade text, p_imovel_id uuid,
  p_inquilino_id uuid, p_contrato_anterior_id uuid default null
) returns text language sql security invoker set search_path = '' as $$
  select matos_contract_private.reserve_number(p_request_id,p_ano,p_modalidade,p_imovel_id,p_inquilino_id,p_contrato_anterior_id)
$$;
revoke all on function public.matos_reserve_contract_number(uuid,integer,text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.matos_reserve_contract_number(uuid,integer,text,uuid,uuid,uuid) to authenticated;
