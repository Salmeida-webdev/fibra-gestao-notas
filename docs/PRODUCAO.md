# Preparação e liberação de produção

Este documento descreve as configurações operacionais que não devem ser gravadas no repositório como segredo.

## Estado das integrações

- Netlify: site `fibraengenharia`, publicação estática de `dist`.
- Supabase: projeto `fibra-gestao-notas`, região `sa-east-1`; RLS habilitado nas tabelas públicas.
- LlamaParse: chamado exclusivamente por uma Edge Function autenticada do Supabase.
- GitHub: mudanças entram por branch e pull request; `main` aciona deploy de produção.

## Segredos e variáveis

### Netlify

Definir nos contextos Deploy Preview e Production:

- `VITE_SUPABASE_URL`: URL pública do projeto Supabase.
- `VITE_SUPABASE_PUBLISHABLE_KEY`: chave publicável do projeto.

Essas duas variáveis são públicas por desenho; RLS continua sendo a barreira de acesso. Não definir chave `service_role`, chave LlamaParse ou senha em `VITE_*`.

### Supabase Edge Function

Definir somente em Edge Functions > Secrets:

- `LLAMA_CLOUD_API_KEY`
- `LLAMA_CLOUD_PROJECT_ID`

A função `process-document` exige JWT, valida usuário, membership e acesso ao arquivo na organização. O cliente nunca recebe a chave LlamaParse.

## Autenticação e organização

1. Manter signup público desativado.
2. Definir Site URL para `https://fibraengenharia.netlify.app`; adicionar apenas redirects necessários.
3. Convidar a cliente por e-mail pelo Supabase Auth.
4. Criar a organização e membership do usuário como `administrator`; registrar a preferência inicial de vencimento em 7 dias.
5. Fazer primeiro acesso, definir senha e validar que um usuário sem membership não vê dados.

Não desativar o controle SSO de visitantes do Netlify antes de o login Supabase e o membership estarem validados. Depois disso, a página Netlify pode ficar acessível publicamente, enquanto os dados continuam atrás do login e do RLS.

## Validação antes do uso real

- CI: testes da interface/domínio, teste isolado do banco e build Vite.
- Smoke test com XML/PDF sintéticos em usuário e organização descartáveis.
- Validar importação, fila de revisão, confirmação, registro de pagamento, alertas, exportação e isolamento RLS.
- Para extração LlamaParse, processar pequena amostra autorizada; verificar uso de créditos e presença/ausência dos campos sem tratar OCR como verdade.
- Homologar os PDFs reais disponíveis, por tipo e qualidade de digitalização. Dois PDFs compostos e de baixa qualidade previamente excluídos continuam fora do escopo de homologação.

## Gate de publicação

Só remover o SSO de visitantes e divulgar o domínio depois que os itens abaixo estiverem concluídos:

- [ ] CI verde no pull request.
- [ ] Migração aplicada e Edge Function implantada com JWT.
- [ ] Secrets LlamaParse adicionados no Supabase.
- [ ] Variáveis públicas configuradas no Netlify.
- [ ] Conta Supabase da cliente convidada e associada à organização.
- [ ] Smoke test real, com poucos créditos, sem documento de cliente não autorizado.
- [ ] Revisão visual e funcional aprovada.

Se algum gate falhar, manter o site protegido e corrigir o bloqueio antes de liberar acesso externo.
