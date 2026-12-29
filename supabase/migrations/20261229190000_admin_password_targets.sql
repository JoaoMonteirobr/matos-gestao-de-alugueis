-- Usada exclusivamente pelo serviço de acessos após autenticação do titular.
create function public.matos_admins_operacionais()
returns setof uuid language sql stable security definer set search_path = ''
as $$
  select p.user_id from public.perfis p
  where p.role = 'admin'
    and not exists (select 1 from matos_private.superadmin s where s.user_id=p.user_id);
$$;
revoke all on function public.matos_admins_operacionais() from public, anon, authenticated;
grant execute on function public.matos_admins_operacionais() to service_role;
