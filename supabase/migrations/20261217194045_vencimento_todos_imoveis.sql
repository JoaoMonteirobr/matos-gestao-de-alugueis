-- A mesma regra vale para qualquer tipo de imóvel. Reutiliza os gatilhos e
-- o agendamento existentes. Nenhum pagamento, encargo ou comprovante é criado.
alter table public.configuracoes alter column dia_vencimento_padrao set default 5;
alter table public.contratos alter column dia_vencimento set default 5;
update public.configuracoes set dia_vencimento_padrao=5
  where id=1 and dia_vencimento_padrao is distinct from 5;

-- Renomear preserva a identidade das funções e as permissões do esquema privado.
do $$
begin
  if to_regprocedure('matos_private.vencimento_apartamento()') is not null then
    alter function matos_private.vencimento_apartamento() rename to vencimento_aluguel;
    alter trigger trg_contrato_dia_apartamento on public.contratos rename to trg_contrato_dia_aluguel;
    alter trigger trg_cobranca_dia_apartamento on public.cobrancas rename to trg_cobranca_dia_aluguel;
  end if;
  if to_regprocedure('matos_private.atrasos_apartamentos(timestamptz)') is not null then
    alter function matos_private.atrasos_apartamentos(timestamptz) rename to atrasos_alugueis;
  end if;
end;
$$;

create or replace function matos_private.vencimento_aluguel()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if tg_table_name = 'contratos' then
    if new.status in ('ativo','futuro') then new.dia_vencimento := 5; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'pago' and new.status = 'pago'
     and new.competencia is not distinct from old.competencia
     and new.imovel_id is not distinct from old.imovel_id then
    new.vencimento := old.vencimento;
  elsif new.competencia is not null and (new.imovel_id is not null or new.contrato_id is not null) then
    new.vencimento := date_trunc('month', new.competencia::timestamp)::date + 4;
  end if;
  return new;
end;
$$;
revoke all on function matos_private.vencimento_aluguel() from public, anon, authenticated;

update public.contratos ct set dia_vencimento = 5
where ct.status in ('ativo','futuro') and ct.dia_vencimento is distinct from 5
  and ct.data_fim >= (now() at time zone 'America/Rio_Branco')::date;

update public.cobrancas c set vencimento = date_trunc('month', c.competencia::timestamp)::date + 4
where (c.imovel_id is not null or c.contrato_id is not null) and c.status <> 'pago'
  and c.competencia >= date_trunc('month', now() at time zone 'America/Rio_Branco')::date
  and c.vencimento is distinct from date_trunc('month', c.competencia::timestamp)::date + 4;

-- Calcula também os aluguéis que só existem no painel de Pagamentos.
-- Nenhuma linha financeira é criada para produzir uma notificação.
create or replace function matos_private.atrasos_alugueis(instante timestamptz)
returns integer language plpgsql security invoker set search_path = ''
as $$
declare
  hoje date := (instante at time zone 'America/Rio_Branco')::date;
  mes date := date_trunc('month', hoje::timestamp)::date;
  dia5 date := mes + 4;
  total integer;
begin
  with unidades as (
    select i.id, i.inquilino_id, i.status, i.aluguel_base, i.created_at,
      coalesce(nullif(btrim(i.complemento),''), nullif(btrim(i.nome),''), 'Imóvel') as unidade,
      nullif(concat_ws(', ',nullif(btrim(i.endereco),''),nullif(btrim(i.numero),'')),'') as localizacao
    from public.imoveis i
  ), registros as (
    select c.id, i.id as imovel_id, c.contrato_id, c.status, c.vencimento,
           date_trunc('month', coalesce(c.competencia,c.vencimento)::timestamp)::date as referencia
    from public.cobrancas c
    left join public.contratos ct on ct.id = c.contrato_id
    join unidades i on i.id = coalesce(c.imovel_id,ct.imovel_id)
  ), pendentes as (
    -- Uma baixa da mesma unidade e competência prevalece sobre registros duplicados.
    select distinct on (r.imovel_id,r.referencia) r.imovel_id,r.referencia,r.vencimento,
           r.contrato_id,r.id as cobranca_id
    from registros r
    where r.status <> 'pago' and r.vencimento < hoje
      and not exists (select 1 from registros p where p.imovel_id = r.imovel_id
                      and p.referencia = r.referencia and p.status = 'pago')
    order by r.imovel_id,r.referencia,r.vencimento,r.id
  ), sem_lancamento as (
    -- Só o mês corrente pode originar um novo aviso sem cobrança.
    -- Um contrato que começa depois do vencimento não gera atraso retroativo.
    select i.id as imovel_id, mes as referencia, dia5 as vencimento,
           contrato.id as contrato_id, null::uuid as cobranca_id
    from unidades i
    left join lateral (
      select ct.id, ct.inquilino_id, ct.aluguel_atual, ct.data_inicio
      from public.contratos ct
      where ct.imovel_id = i.id and ct.status in ('ativo','futuro')
        and (i.inquilino_id is null or ct.inquilino_id = i.inquilino_id)
        and ct.data_fim >= dia5
      order by (ct.data_inicio <= dia5) desc, ct.data_inicio desc, ct.id
      limit 1
    ) contrato on true
    join public.inquilinos iq on iq.id = coalesce(i.inquilino_id, contrato.inquilino_id)
    where hoje > dia5 and i.status = 'ocupado' and iq.status = 'ativo'
      and coalesce(nullif(contrato.aluguel_atual,0),i.aluguel_base,0) > 0
      and coalesce(contrato.data_inicio,
        (greatest(i.created_at,iq.created_at) at time zone 'America/Rio_Branco')::date) <= dia5
      and not exists (select 1 from registros r where r.imovel_id = i.id and r.referencia = mes)
  ), atrasos as (
    -- Preserva chaves já notificadas e suas leituras quando entram novas cobranças.
    select p.*, coalesce(apto.referencia_key,antigo.referencia_key,
      'cobranca_atrasada:imovel:' || p.imovel_id || ':' || to_char(p.referencia,'YYYY-MM')) as chave
    from (select * from pendentes union all select * from sem_lancamento) p
    left join public.alertas antigo on antigo.referencia_key = 'cobranca_atrasada:' || p.cobranca_id
    left join public.alertas apto on apto.referencia_key =
      'cobranca_atrasada:apto:' || p.imovel_id || ':' || to_char(p.referencia,'YYYY-MM')
  ), encerrar as (
    -- Encerra lembretes vencidos e baixas inclusive de meses anteriores.
    update public.alertas a set resolvido = true, resolvido_em = now()
    where not a.resolvido and (
      (a.tipo = 'cobranca_vencendo' and exists (
        select 1 from registros r where r.id = a.cobranca_id and r.vencimento < hoje))
      or (a.tipo = 'cobranca_atrasada' and not exists (
            select 1 from atrasos p where p.chave = a.referencia_key)
          and (exists (select 1 from registros r where r.id = a.cobranca_id)
            or (a.referencia_key like any (array['cobranca_atrasada:apto:%','cobranca_atrasada:imovel:%']) and
              (a.data_evento >= mes or exists (
                select 1 from registros r where r.imovel_id = a.imovel_id
                  and r.referencia = date_trunc('month',a.data_evento::timestamp)::date
                  and r.status = 'pago')))))
    )
  ), gravar as (
    insert into public.alertas as anterior
      (tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,cobranca_id,data_evento,referencia_key,resolvido)
    select 'cobranca_atrasada','Aluguel em atraso · ' || i.unidade,
      concat_ws(' · ',i.localizacao,to_char(p.referencia,'MM/YYYY')) ||
      '. Venceu em ' || to_char(p.vencimento,'DD/MM/YYYY') || '. Pagamento integral ainda não registrado.',
      'urgente',p.imovel_id,p.contrato_id,p.cobranca_id,p.vencimento,p.chave,false
    from atrasos p join unidades i on i.id = p.imovel_id
    on conflict (referencia_key) do update
      set titulo = excluded.titulo, mensagem = excluded.mensagem, data_evento = excluded.data_evento,
          contrato_id = excluded.contrato_id, cobranca_id = excluded.cobranca_id,
          resolvido = false, resolvido_em = null
      where anterior.resolvido or
        (anterior.titulo,anterior.mensagem,anterior.data_evento,anterior.contrato_id,anterior.cobranca_id)
        is distinct from
        (excluded.titulo,excluded.mensagem,excluded.data_evento,excluded.contrato_id,excluded.cobranca_id)
  )
  select count(*) into total from atrasos;
  return total;
end;
$$;
revoke all on function matos_private.atrasos_alugueis(timestamptz) from public, anon, authenticated;

create or replace function public.gerar_alertas_operacionais_sistema()
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
  r record;
  k text;
  hoje_ac date := (now() at time zone 'America/Rio_Branco')::date;
  aviso_cobranca integer := coalesce((select aviso_cobranca_dias from public.configuracoes where id=1),3);
  aviso_contrato integer := coalesce((select antecedencia_contrato_dias from public.configuracoes where id=1),60);
  aviso_documento integer := coalesce((select aviso_documento_dias from public.configuracoes where id=1),30);
begin
  update public.alertas a set resolvido=true,resolvido_em=coalesce(resolvido_em,now())
  where not a.resolvido and a.tipo in ('cobranca_atrasada','cobranca_vencendo')
    and a.cobranca_id is not null
    and exists(select 1 from public.cobrancas c where c.id=a.cobranca_id and c.status='pago');

  update public.alertas a set resolvido=true,resolvido_em=coalesce(resolvido_em,now())
  where not a.resolvido and a.tipo in ('contrato_vencendo','contrato_vencido')
    and a.contrato_id is not null
    and exists(select 1 from public.contratos c where c.id=a.contrato_id and c.status<>'ativo');

  n := matos_private.atrasos_alugueis(now());
  -- Atrasos de imóveis já foram tratados acima. Manter o aviso prévio e a
  -- rotina anterior para cobranças avulsas que não possuem imóvel associado.
  for r in
    select c.*,i.nome as imovel_nome,i.id as unidade_id
    from public.cobrancas c
    left join public.contratos ct on ct.id = c.contrato_id
    left join public.imoveis i on i.id = coalesce(c.imovel_id,ct.imovel_id)
    where c.status <> 'pago'
  loop
    if r.unidade_id is not null and r.vencimento < hoje_ac then
      continue;
    elsif r.unidade_id is null and r.vencimento < current_date then
      k:='cobranca_atrasada:'||r.id;
      insert into public.alertas(tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,cobranca_id,data_evento,referencia_key,resolvido)
      values('cobranca_atrasada','Aluguel em atraso','Cobrança de '||coalesce(r.imovel_nome,'imóvel')||' venceu em '||to_char(r.vencimento,'DD/MM/YYYY')||'.','urgente',r.imovel_id,r.contrato_id,r.id,r.vencimento,k,false)
      on conflict(referencia_key) do update set titulo=excluded.titulo,mensagem=excluded.mensagem,prioridade='urgente',data_evento=excluded.data_evento,resolvido=false,resolvido_em=null;
      n:=n+1;
    elsif r.vencimento <= (case when r.unidade_id is not null then hoje_ac else current_date end) + aviso_cobranca then
      k:='cobranca_vencendo:'||r.id;
      insert into public.alertas(tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,cobranca_id,data_evento,referencia_key,resolvido)
      values('cobranca_vencendo','Conta próxima do vencimento','Cobrança de '||coalesce(r.imovel_nome,'imóvel')||' vence em '||to_char(r.vencimento,'DD/MM/YYYY')||'.','alta',r.imovel_id,r.contrato_id,r.id,r.vencimento,k,false)
      on conflict(referencia_key) do update set titulo=excluded.titulo,mensagem=excluded.mensagem,prioridade='alta',data_evento=excluded.data_evento,resolvido=false,resolvido_em=null;
      n:=n+1;
    end if;
  end loop;

  for r in select c.*,i.nome as imovel_nome from public.contratos c join public.imoveis i on i.id=c.imovel_id where c.status='ativo' and c.data_fim < current_date loop
    k:='contrato_vencido:'||r.id;
    insert into public.alertas(tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,data_evento,referencia_key,resolvido)
    values('contrato_vencido','Contrato vencido','Contrato de '||r.imovel_nome||' venceu em '||to_char(r.data_fim,'DD/MM/YYYY')||'.','urgente',r.imovel_id,r.id,r.data_fim,k,false)
    on conflict(referencia_key) do update set titulo=excluded.titulo,mensagem=excluded.mensagem,prioridade='urgente',data_evento=excluded.data_evento,resolvido=false,resolvido_em=null;
    n:=n+1;
  end loop;

  for r in select c.*,i.nome as imovel_nome from public.contratos c join public.imoveis i on i.id=c.imovel_id where c.status='ativo' and c.data_fim between current_date and current_date + aviso_contrato loop
    k:='contrato_vencendo:'||r.id;
    insert into public.alertas(tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,data_evento,referencia_key,resolvido)
    values('contrato_vencendo','Contrato próximo do vencimento','Contrato de '||r.imovel_nome||' termina em '||to_char(r.data_fim,'DD/MM/YYYY')||'.','alta',r.imovel_id,r.id,r.data_fim,k,false)
    on conflict(referencia_key) do update set titulo=excluded.titulo,mensagem=excluded.mensagem,prioridade='alta',data_evento=excluded.data_evento,resolvido=false,resolvido_em=null;
    n:=n+1;
  end loop;

  for r in select d.*,i.nome as imovel_nome from public.documentos d left join public.imoveis i on i.id=d.imovel_id where d.validade is not null and d.validade between current_date and current_date + aviso_documento loop
    k:='documento_vencendo:'||r.id;
    insert into public.alertas(tipo,titulo,mensagem,prioridade,imovel_id,contrato_id,documento_id,data_evento,referencia_key,resolvido)
    values('documento_vencendo','Documento próximo do vencimento',r.titulo||' - '||coalesce(r.imovel_nome,'sem imóvel')||' vence em '||to_char(r.validade,'DD/MM/YYYY')||'.','media',r.imovel_id,r.contrato_id,r.id,r.validade,k,false)
    on conflict(referencia_key) do update set titulo=excluded.titulo,mensagem=excluded.mensagem,data_evento=excluded.data_evento,resolvido=false,resolvido_em=null;
    n:=n+1;
  end loop;
  return n;
end;
$$;
revoke all on function public.gerar_alertas_operacionais_sistema() from public, anon, authenticated;
grant execute on function public.gerar_alertas_operacionais_sistema() to service_role;
