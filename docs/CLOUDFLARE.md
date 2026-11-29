# Publicação paralela na Cloudflare Workers e Vercel

O Matos publica o mesmo frontend estático na Vercel e na Cloudflare Workers. A branch de produção das duas deve ser `main`. O arquivo `wrangler.json` fixa o nome do Worker e limita a publicação a `dist/`.
As duas hospedagens usam o Supabase existente: cadastros, pagamentos e arquivos
continuam compartilhados. Esta configuração não cria um backup independente do banco.

## Preparação

```sh
npm run build:cloudflare
```

O comando usa apenas Node.js e gera `dist/` com a lista explícita de arquivos de
`cloudflare/public-assets.json`. Não publique a raiz do repositório: ela contém
testes, migrations, ferramentas de desenvolvimento e documentação interna.
Ao adicionar um asset de execução, inclua-o nessa lista pelo fluxo de Issue/PR.
O build verifica os assets referenciados pelo HTML e os ícones do manifesto.
As bibliotecas PDF e o service worker também fazem parte do pacote público.

## Campos do Worker em Settings > Builds

| Campo | Valor |
| --- | --- |
| Worker existente | `matos-gestao-de-alugueis` |
| Repositório | `JoaoMonteirobr/matos-gestao-de-alugueis` |
| Branch de produção | `main` |
| Root directory | raiz do repositório |
| Build command | `npm run build:cloudflare` |
| Deploy command | `npx wrangler deploy` |
| URL de produção | `https://matos-gestao-de-alugueis.joao-monteiro-0fb.workers.dev` |

A integração Git do Worker deve estar ativa e autorizada para o repositório.
A cada push na main, o Workers Builds executa o build e o deploy.
A Vercel mantém seu projeto e domínio existentes. Não configure deploy na raiz:
o Wrangler publica exclusivamente `dist/`. O build customizado do Wrangler
também prepara os assets em uma execução local de `wrangler deploy`, mas não
substitui a configuração de build do painel Cloudflare. Não crie outro Worker,
não altere DNS e não duplique o banco de dados.

A configuração do painel e a publicação precisam ser verificadas por um
operador autenticado na Cloudflare; a presença de `wrangler.json` por si só
não comprova a ativação dos builds automáticos.

## Integrações depois de confirmar o domínio

O domínio definitivo só deve ser registrado após aparecer na conta Cloudflare.
Não autorize `*.workers.dev` nem `*.pages.dev`, que incluiriam projetos de outras pessoas.

1. Acrescente a **origem HTTPS exata**, sem caminho ou barra final, a
   `ALLOWED_ORIGINS` nas Edge Functions do Supabase. Preserve todos os valores
   existentes. Os helpers de CORS aceitam essa configuração; sem ela, o navegador
   bloqueará o login seguro e outras operações da cópia.
2. Confirme CORS por `OPTIONS` para `secure-login`, `admin-create-user`,
   `push-dispatch`, `telegram-channel` e `whatsapp-send`. A origem permitida deve
   receber `Access-Control-Allow-Origin` com seu valor exato. Uma origem não
   autorizada deve continuar sem esse cabeçalho.
3. O frontend solicita recuperação usando a constante `SITE`, atualmente apontada
   para a Vercel. A recuperação pode continuar terminando nesse domínio. Para
   terminar na cópia, primeiro registre a URL exata em Supabase Auth / URL
   Configuration / Redirect URLs e ajuste o frontend em um PR próprio. Preserve
   a URL principal e as permissões exclusivas do superadministrador.
4. As permissões de notificações, tokens push, sessões e instalação PWA pertencem
   à origem. Autorize e teste o push no novo endereço. Confira eventuais restrições
   de referenciador da chave pública Firebase. Nunca envie credenciais de servidor
   para a Cloudflare ou para arquivos do frontend.
5. Links absolutos enviados pelo Telegram e pelo push continuam na Vercel. Não
   duplique crons, filas nem rotinas automáticas para criar a segunda hospedagem.

## Aceite e validação

- Execute os gates do repositório e o build em uma branch de tarefa.
- Valide o Preview da Vercel antes do merge, quando disponível.
- Na Cloudflare, confirme HTTPS, carregamento em desktop/mobile e ausência de
  erros de script ou CORS. Verifique login, perfis, dashboard e relatórios PDF.
- Confirme que `/supabase/config.toml`, migrations, testes e `package.json` não
  retornam seu conteúdo original. O Worker está configurado para retornar 404 para arquivos que não existem.
- Confira cadastro/consulta conforme o perfil, anexos privados e notificações.
  Não crie pagamentos reais ou outros dados operacionais só para testar.
- Verifique que a Vercel continua acessível pelo endereço anterior.

Não considerar a segunda hospedagem concluída antes de validar as integrações no
domínio definitivo. Manter a Issue #117 aberta se houver pendências de acesso,
publicação ou validação.

## Referências

- https://developers.cloudflare.com/workers/ci-cd/builds/configuration/
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/workers/static-assets/headers/
- https://supabase.com/docs/guides/auth/redirect-urls
