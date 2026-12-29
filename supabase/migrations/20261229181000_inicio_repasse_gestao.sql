-- A vigência acompanha o inquilino, mesmo se o imóvel mudar.
create table public.repasse_gestao_inicio (
  id uuid primary key references public.inquilinos(id) on delete cascade,
  inicio date not null
);
alter table public.repasse_gestao_inicio enable row level security;
revoke all on public.repasse_gestao_inicio from public, anon, authenticated;
grant select on public.repasse_gestao_inicio to authenticated;

create policy inicio_gestao_consulta on public.repasse_gestao_inicio
for select to authenticated using (
  public.is_admin() or public.eh_consulta_geral() or (
    public.meu_proprietario_id() is not null and exists (
      select 1 from public.cobrancas c
      left join public.contratos ct on ct.id=c.contrato_id
      join public.imoveis i on i.id=coalesce(c.imovel_id,ct.imovel_id)
      where coalesce(c.inquilino_id,ct.inquilino_id)=repasse_gestao_inicio.id
        and i.proprietario_id=public.meu_proprietario_id()
    )
  )
);

-- Esta restrição soma-se à validação da cobrança e da permissão de administrador.
create policy gestao_respeita_inicio on public.repasse_gestao_itens
as restrictive for insert to authenticated with check (
  not exists (
    select 1 from public.cobrancas c
    left join public.contratos ct on ct.id=c.contrato_id
    join public.repasse_gestao_inicio regra on regra.id=coalesce(c.inquilino_id,ct.inquilino_id)
    where c.id=repasse_gestao_itens.id and c.data_pagamento<regra.inicio
  )
);
