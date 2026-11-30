alter table public.gastos
  drop constraint gastos_escopo_check,
  drop constraint gastos_escopo_alvo,
  add constraint gastos_escopo_check check (escopo in ('predio','unidade','geral')),
  add constraint gastos_escopo_alvo check (
    (escopo = 'predio' and predio is not null and length(btrim(predio)) > 0 and imovel_id is null)
    or (escopo = 'unidade' and imovel_id is not null)
    or (escopo = 'geral' and predio is null and imovel_id is null)
  );
insert into public.gasto_tipos (nome)
values ('Materiais de uso geral')
on conflict do nothing;
