# Arquivamento de comprovantes na homologação

A fase 4.3 prepara cada comprovante para conferência individual em **Configurações → Google Drive → Plano e histórico de arquivamento**. O painel mostra o destino, os componentes da pasta localizados e o SHA-256 da origem. A conferência e a aprovação ficam registradas no Supabase. O superadministrador confere a hierarquia e a eventual existência de cópias com a visão completa da sua conta antes de aprovar. O escopo Google `drive.file` só permite listar os objetos autorizados para o aplicativo.

A migração `20261207012646_drive_archive_execution.sql` pressupõe as tabelas de planejamento, fila e inventário da fase 4.2. Na instalação da Matos, ela registrou duas operações aguardando conferência. As 21 cópias reconhecidas permaneceram no plano como `legacy_verified`. Cada conferência exige uma cobrança paga, a versão atual do objeto no Storage, um vínculo de imóvel validado e a ausência de candidato anterior. Uma divergência ou uma listagem ambígua impede a aprovação do destino pelo fluxo normal.

## Persistência e retomada

- A conferência do servidor vincula a origem, seu hash, a raiz, o caminho e os IDs das pastas a um identificador de revisão. O mesmo superadministrador tem 15 minutos para aprovar a revisão. A aprovação vale por 24 horas.
- A aquisição da tarefa é transacional. Um trabalhador recebe um identificador de tentativa com validade de dois minutos, renovado nas verificações. A retomada de uma tentativa expirada registra a interrupção. O identificador anterior perde o direito de reservar, gravar intenções ou concluir.
- A reserva do ID gerado pelo Google antecede a criação. As pastas compartilham uma reserva por pasta-pai e nome. O arquivo conserva a reserva pela identidade e versão da origem, vinculada também ao destino e ao hash. Uma resposta perdida exige verificação do mesmo ID.
- O executor confere a origem e a hierarquia durante a execução. Cada criação tem uma intenção registrada. A conclusão e seu evento são gravados juntos. O histórico de execução é somente de acréscimo para o papel de serviço. O navegador recebe apenas os campos de exibição.
- A Edge Function verifica sessão, superadministrador e origem permitida. A rota de execução desta versão sempre responde `disabled` para um pedido autorizado válido. A configuração operacional continua sendo `DRIVE_SYNC_ENABLED=false`.

## Simulação de um comprovante aprovado

No plano, escolha **Simular piloto** ao lado do comprovante. O painel exibe a hora da conferência, o SHA-256 calculado sobre os bytes atuais do original, as pastas que seriam reutilizadas ou criadas e o nome do arquivo previsto. A visibilidade da listagem continua limitada pelo escopo `drive.file` e pela conferência individual do superadministrador.

A ação `archive-simulate` exige a aprovação vigente do superadministrador conectado. Antes e depois das leituras, verifica a elegibilidade da cobrança, a versão da origem e a aprovação. Uma divergência de hash, hierarquia ou destino interrompe a simulação. A ação consulta Storage e Drive sem reservar IDs, adquirir uma tarefa, renovar uma aprovação ou gravar no histórico.

## Validação reproduzível

Execute `npm ci`, `npm run quality`, `npm run test:security` e `npm run test:e2e`. O teste Playwright da aprovação usa uma origem interceptada, dados fictícios e os perfis de viewport desktop e mobile.

O job `archive-postgres` do PR cria PostgreSQL 17 descartável e executa `node --test tests/postgres/drive-archive.test.mjs`. Para repetir fora do CI, forneça `MATOS_TEST_DATABASE_URL` apontando para um cluster local descartável e um banco vazio chamado `matos_archive_test`. O teste cria os papéis de exemplo, instala a migração, disputa a tarefa em duas conexões e simula perda da resposta após uma criação em memória. Os serviços reais do Google ficam fora do teste.

## Retorno à versão anterior

Em caso de regressão no painel, a versão anterior do código da função e dos recursos está no commit `81e0d9a`. A migração é aditiva e o histórico deve ser preservado. Qualquer liberação de gravações em ambiente real exige uma decisão operacional posterior e uma versão que habilite explicitamente esse caminho.
