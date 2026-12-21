# Central Monteiro — versão inicial local
Painel independente do site MATOS. Não é um endpoint de produção. Funciona com Python 3.10+ sem instalar pacotes. Usa cinco agentes determinísticos e supervisor; a síntese generativa local é opcional. Não faz cobrança, baixa, edição de arquivos ou conexão automática ao MATOS/Drive.

## Executar
Dentro desta pasta:
```sh
python -m unittest -v
python server.py
```
Abra http://127.0.0.1:8765 no mesmo computador. Clique em Carregar demonstração e Executar análise. Configure os agentes conforme necessário. O navegador se comunica apenas com o servidor em loopback. Não exponha a porta à internet. Os dados da demonstração são fictícios.

## Snapshot
Use demo.json como referência exata. Inclua as seções realmente disponíveis: payments, contracts, documents, maintenance. Omita uma seção desconhecida; lista vazia significa zero registros fornecidos. as_of deve estar em ISO AAAA-MM-DD. Use IDs técnicos em vez de nomes/CPF/endereço, valores inteiros em centavos e estados descritos no exemplo. confirmed indica registro confirmado na fonte, não necessariamente conciliação bancária. Nunca use um snapshot incompleto como prova de inexistência de dívida. Os hashes devem ser SHA-256 do conteúdo. Um ID repetido é excluído da análise, sem apagar o original.

## IA opcional e memória
Instale Ollama no próprio computador, rode um modelo local compatível e digite o nome já instalado no painel. A chamada fica em 127.0.0.1:11434, sem proxy ou redirecionamento; só indicadores agregados são enviados. Não há dependência do modelo para as regras verificáveis. O histórico opcional grava somente contagem de alertas e cobertura em ~/.monteiro-agents/history.jsonl. Não contém dados brutos, nomes, IDs ou valores financeiros. Sem integração externa ou transferência automática.

## Próximas fases
Conectar exportação autorizada ao esquema após revisão de dados e RLS; autenticar superadmin para interface remota; persistir jobs, permissões e histórico em armazenamento privado; validar regras de negócio com dados reais antes de automatizar qualquer ação e integrar notificações internas. As rotinas já existentes no ChatGPT continuam independentes.
