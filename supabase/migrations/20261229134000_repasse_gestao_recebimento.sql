-- Uma confirmação por cobrança, independente do repasse financeiro aos proprietários.
-- A fotografia permanece consultável mesmo após estorno ou correção da cobrança.
create table public.repasse_gestao_itens (
  id uuid primary key,
  registro uuid not null default gen_random_uuid(),
  proprietario_id uuid,
  competencia date not null,
  data_pagamento date not null,
  valor_pago numeric(15,2) not null check (valor_pago > 0),
  data_repasse date not null,
  registrado_em timestamptz not null default now(),
  registrado_por uuid not null default auth.uid(),
  check (data_repasse >= data_pagamento)
);

alter table public.repasse_gestao_itens enable row level security;
revoke all on public.repasse_gestao_itens from public, anon, authenticated;
grant select (id, registro, proprietario_id, competencia, data_pagamento, valor_pago, data_repasse),
      insert (id, proprietario_id, competencia, data_pagamento, valor_pago, data_repasse),
      delete on public.repasse_gestao_itens to authenticated;

create policy gestao_consulta on public.repasse_gestao_itens for select to authenticated
using (public.is_admin() or public.eh_consulta_geral()
       or proprietario_id = public.meu_proprietario_id());

create policy gestao_confirma on public.repasse_gestao_itens for insert to authenticated
with check (
  public.is_admin()
  and data_repasse <= (now() at time zone 'America/Rio_Branco')::date
  and exists (
    select 1 from public.cobrancas c
    left join public.contratos ct on ct.id = c.contrato_id
    left join public.imoveis i on i.id = coalesce(c.imovel_id, ct.imovel_id)
    where c.id = repasse_gestao_itens.id
      and c.competencia = repasse_gestao_itens.competencia
      and c.data_pagamento = repasse_gestao_itens.data_pagamento
      and c.valor_pago = repasse_gestao_itens.valor_pago
      and i.proprietario_id is not distinct from repasse_gestao_itens.proprietario_id
  )
);

create policy gestao_desfaz on public.repasse_gestao_itens for delete to authenticated
using (public.is_admin());
