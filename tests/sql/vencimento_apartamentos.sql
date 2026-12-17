-- Banco isolado e vazio, sem filas externas. Cada cenário é revertido ao final.
begin;
do $$
declare
  direto uuid := gen_random_uuid();
  vinculado uuid := gen_random_uuid();
  ocupado_tarde uuid := gen_random_uuid();
  loja uuid := gen_random_uuid();
  morador uuid := gen_random_uuid();
  contrato uuid := gen_random_uuid();
  antes timestamptz := '2030-01-06 04:59:59.999+00';
  depois timestamptz := '2030-01-06 05:00:00+00';
  proximo timestamptz := '2030-02-06 05:00:00+00';
  primeira uuid;
begin
  if exists (select 1 from public.imoveis) or exists (select 1 from public.alertas) then
    raise exception 'Use uma base de teste vazia';
  end if;

  insert into public.inquilinos(id,nome,status,created_at)
  values (morador,'Teste','ativo','2029-01-01');
  insert into public.imoveis(id,nome,tipo,aluguel_base,inquilino_id,status,created_at) values
    (direto,'Apto A','Apartamento',800,morador,'ocupado','2029-01-01'),
    (vinculado,'Apto B','apartamento',900,morador,'ocupado','2029-01-01'),
    (ocupado_tarde,'Apto C','apartamento',800,morador,'ocupado','2029-01-01'),
    (gen_random_uuid(),'Vago','apartamento',800,null,'vago','2029-01-01'),
    (loja,'Loja','loja',500,morador,'ocupado','2029-01-01');
  insert into public.contratos(id,imovel_id,inquilino_id,dia_vencimento,aluguel_atual,status,data_inicio,data_fim)
  values (contrato,vinculado,morador,10,900,'ativo','2029-06-01','2031-05-31'),
         (gen_random_uuid(),ocupado_tarde,morador,15,800,'futuro','2030-03-10','2031-03-09'),
         (gen_random_uuid(),loja,morador,9,500,'ativo','2029-06-01','2031-05-31');
  assert (select dia_vencimento=5 from public.contratos where id=contrato);
  assert (select dia_vencimento=5 from public.contratos where imovel_id=loja);
  assert matos_private.atrasos_alugueis(antes)=0;
  -- Simula o aviso de uma versão anterior que já foi enviado aos administradores.
  primeira := gen_random_uuid();
  insert into public.alertas(id,tipo,imovel_id,data_evento,referencia_key,titulo,mensagem,prioridade,resolvido)
  values (primeira,'cobranca_atrasada',direto,'2030-01-05','cobranca_atrasada:apto:'||direto||':2030-01',
          'Aviso anterior','Aviso anterior','urgente',false);
  assert matos_private.atrasos_alugueis(depois)=3;
  assert (select count(*)=0 from public.cobrancas);
  assert (select id=primeira from public.alertas where imovel_id=direto);
  perform matos_private.atrasos_alugueis(depois);
  assert (select count(*)=3 from public.alertas);
  assert (select count(*)=3 from public.alertas where data_evento='2030-01-05' and prioridade='urgente');

  insert into public.cobrancas(imovel_id,inquilino_id,competencia,vencimento,aluguel,valor_pago,status)
  values (direto,morador,'2030-01-01','2030-01-10',800,200,'pendente'),
         (loja,morador,'2030-01-01','2030-01-09',500,0,'pendente');
  assert (select vencimento='2030-01-05' from public.cobrancas where imovel_id=direto);
  assert (select vencimento='2030-01-05' from public.cobrancas where imovel_id=loja);
  assert matos_private.atrasos_alugueis(depois)=3;
  assert (select cobranca_id is not null and not resolvido from public.alertas where id=primeira);
  assert (select count(*)=3 from public.alertas);
  update public.cobrancas set status='pago',valor_pago=800 where imovel_id=direto;
  assert matos_private.atrasos_alugueis(depois)=2;
  assert (select resolvido from public.alertas where id=primeira);
  update public.cobrancas set status='pendente',valor_pago=0 where imovel_id=direto;
  assert matos_private.atrasos_alugueis(depois)=3;
  assert (select not resolvido from public.alertas where id=primeira);
  assert (select count(*)=3 from public.alertas);

  -- A pendência de janeiro continua até a baixa mesmo que fevereiro já tenha vencido.
  perform matos_private.atrasos_alugueis(proximo);
  assert (select count(*)=6 from public.alertas where not resolvido);
  insert into public.cobrancas(contrato_id,competencia,vencimento,aluguel,valor_pago,status)
  values (contrato,'2030-01-01','2030-01-10',900,900,'pago');
  perform matos_private.atrasos_alugueis(proximo);
  assert (select count(*)=5 from public.alertas where not resolvido);
  assert (select resolvido from public.alertas where imovel_id=vinculado and data_evento='2030-01-05');
  assert (select not resolvido from public.alertas where imovel_id=vinculado and data_evento='2030-02-05');
  update public.imoveis set status='vago',inquilino_id=null where id=direto;
  perform matos_private.atrasos_alugueis(proximo);
  assert (select resolvido from public.alertas where imovel_id=direto and data_evento='2030-02-05');
  assert (select count(*)=0 from public.alertas where imovel_id=ocupado_tarde);
  assert (select count(*)=2 from public.alertas where imovel_id=loja and not resolvido);
  update public.cobrancas set status='pago',valor_pago=500 where imovel_id=loja;
  perform matos_private.atrasos_alugueis(proximo);
  assert (select resolvido from public.alertas where imovel_id=loja and data_evento='2030-01-05');
  assert (select not resolvido from public.alertas where imovel_id=loja and data_evento='2030-02-05');
  insert into public.cobrancas(imovel_id,inquilino_id,competencia,vencimento,aluguel,valor_pago,status)
  values (loja,morador,'2030-02-01','2030-02-20',500,500,'pago');
  perform matos_private.atrasos_alugueis(proximo);
  assert (select count(*)=0 from public.alertas where imovel_id=loja and not resolvido);
end;
$$;
rollback;
