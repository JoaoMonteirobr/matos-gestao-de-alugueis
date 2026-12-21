-- Desativa somente o antigo gerador de minutas. Preserva o histórico e a tabela de contratos.
-- RESTRICT impede a remoção se existir dependência não prevista.
drop function if exists public.matos_reserve_contract_number(uuid, integer, text, uuid, uuid, uuid) restrict;
drop function if exists matos_contract_private.reserve_number(uuid, integer, text, uuid, uuid, uuid) restrict;
revoke usage on schema matos_contract_private from authenticated;
