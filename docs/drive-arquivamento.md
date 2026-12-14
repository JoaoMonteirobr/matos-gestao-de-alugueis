# Arquivamento de comprovantes na homologação

A fase 4.3 prepara cada comprovante para conferência individual em **Configurações → Google Drive → Plano e histórico de arquivamento**. O painel mostra o destino, os componentes da pasta localizados e o SHA-256 da origem. A conferência e a aprovação ficam registradas no Supabase. O superadministrador confere a hierarquia e a eventual existência de cópias com a visão completa da sua conta antes de aprovar. O escopo Google `drive.file` só permite listar os objetos autorizados para o aplicativo.

A migração `20261207012646_drive_archive_execution.sql` pressupõe as tabelas de planejamento, fila e inventário da fase 4.2. Na instalação da Matos, ela registrou duas operações aguardando conferência. As 21 cópias reconhecidas permaneceram no plano como `legacy_verified`. Cada conferência exige uma cobrança paga, a versão atual do objeto no Storage, um vínculo de imóvel validado e a ausência de candidato anterior. Uma divergência ou uma listagem ambígua impede a aprovação do destino pelo fluxo normal.

## Persistência e retomada

- A conferência do servidor vincula a origem, seu hash, a raiz, o caminho e os IDs das pastas a um identificador de revisão. O mesmo superadministrador tem 15 minutos para aprovar a revisão. A aprovação vale por 24 horas.
- A aquisição da tarefa é transacional. Um trabalhador recebe um identificador de tentativa com validade de dois minutos, renovado nas verificações. A retomada de uma tentativa expirada registra a interrupção. O identificador anterior perde o direito de reservar, gravar intenções ou concluir.
- A reserva do ID gerado pelo Google antecede a criação. As pastas compartilham uma reserva por pasta-pai e nome. O arquivo conserva a reserva pela identidade e versão da origem, vinculada também ao destino e ao hash. Uma resposta perdida exige verificação do mesmo ID.
- O executor confere a origem e a hierarquia durante a execução. Cada criação tem uma intenção registrada. A conclusão e seu evento são gravados juntos. O histórico de execução é somente de acréscimo para o papel de serviço. O navegador recebe apenas os campos de exibição.
- A Edge Function verifica sessão, superadministrador e origem permitida. A rota geral `archive-run` continua bloqueada com `DRIVE_SYNC_ENABLED=false`. O envio individual tem uma ação própria.

## Simulação de um comprovante aprovado

No plano, escolha **Simular piloto** ao lado do comprovante. O painel exibe a hora da conferência, o SHA-256 calculado sobre os bytes atuais do original, as pastas que seriam reutilizadas ou criadas e o nome do arquivo previsto. A visibilidade da listagem continua limitada pelo escopo `drive.file` e pela conferência individual do superadministrador.

A ação `archive-simulate` exige a aprovação vigente do superadministrador conectado. Antes e depois das leituras, verifica a elegibilidade da cobrança, a versão da origem e a aprovação. Uma divergência de hash, hierarquia ou destino interrompe a simulação. A ação consulta Storage e Drive sem reservar IDs, adquirir uma tarefa, renovar uma aprovação ou gravar no histórico.

## Comprovantes novos e envio manual

O cadastro de pagamentos salva o original no bucket privado `comprovantes` do Supabase. Ao gravar uma cobrança paga com anexo, o banco registra a mudança na mesma transação da cobrança. Ao abrir ou atualizar o plano, o servidor processa as mudanças pendentes e confere a versão do objeto, o imóvel e a competência. PDF, JPEG, PNG e WebP têm extensão de destino explícita. Uma alteração de status ou vínculo também atualiza a elegibilidade. O painel lista as competências mais recentes primeiro e permite consultar as páginas anteriores.

1. Em **Pagamentos**, registre a cobrança paga e anexe o comprovante.
2. Abra **Configurações → Google Drive → Plano e histórico de arquivamento**. Selecione **Conferir** no imóvel e na competência correspondentes. Confira o caminho, o conteúdo e as pastas antes de marcar a confirmação e aprovar.
3. O mesmo superadministrador pode **Simular piloto** e, quando decidir efetivar a cópia, selecionar **Liberar envio**. A liberação só vale para aquela revisão.
4. Selecione **Enviar cópia ao Drive**. A confirmação de conclusão no painel indica que o executor verificou o SHA-256. O original permanece no Supabase.

A ação `archive-release` registra `manual_upload_authorized` no servidor. Ela exige a mesma origem, raiz, revisão e identidade da aprovação vigente. A restrição de unicidade no banco torna a liberação repetida idempotente. Uma nova revisão exige nova liberação.

A rota `archive-manual` exige confirmação, aprovação vigente e liberação da mesma revisão. O executor usa o bloqueio transacional e os IDs reservados para a origem e o destino. Após criar a cópia, confere o ID, o pai, o nome, o tamanho e o SHA-256 retornados pelo Google. Um novo pedido para uma operação concluída devolve o resultado registrado. Quando a resposta se perde durante uma tentativa, consulte o histórico e retome a mesma revisão com as reservas existentes.

## Quando a conferência pede para reconectar

Se o painel mostrar **Reconecte a conta Google**, clique em **Conectar conta Google** e depois em **Abrir autorização do Google**. Use a conta responsável pela pasta Matos. Ao voltar, clique em **Validar pasta Matos**, abra o plano e repita **Conferir** no mesmo comprovante. A mensagem aparece quando o Google recusa a renovação do acesso ou quando o usuário ainda não vinculou uma conta. Uma falha temporária do serviço, um anexo alterado e uma possível duplicidade têm orientações próprias.

## Validação reproduzível

Execute `npm ci`, `npm run quality`, `npm run test:security` e `npm run test:e2e`. O teste Playwright da aprovação usa uma origem interceptada, dados fictícios e os perfis de viewport desktop e mobile.

O job `archive-postgres` do PR cria PostgreSQL 17 descartável e executa `node --test tests/postgres/drive-archive.test.mjs`. Para repetir fora do CI, forneça `MATOS_TEST_DATABASE_URL` apontando para um cluster local descartável e um banco vazio chamado `matos_archive_test`. O teste instala as migrações, disputa a tarefa em duas conexões e simula a perda da resposta após uma criação. Uma segunda cobrança fictícia exercita o anexo WebP, a entrada na fila quando o pagamento é confirmado, o planejamento, a liberação individual e o reenvio. O serviço de Drive em memória calcula o SHA-256 a partir dos bytes recebidos. O teste verifica que houve uma única criação e que a versão original permaneceu disponível. A homologação usa o mesmo banco financeiro do sistema, portanto os lançamentos fictícios são exercitados no banco descartável.

## Retorno à versão anterior

O commit `25c637a` contém a versão de homologação anterior ao envio manual, com conferência, aprovação e simulação. Uma reversão da aplicação deve preservar as reservas, o histórico e as cópias já verificadas.
