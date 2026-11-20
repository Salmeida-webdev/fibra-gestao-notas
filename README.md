# FIBRA · Gestão de Notas

Painel web para revisar e acompanhar notas fiscais, faturas, boletos e vencimentos da FIBRA.

## Funcionalidades

- Dashboard com obrigações em aberto, vencidas, próximas do vencimento, aguardando revisão e documentos recebidos no mês.
- Importação de XML fiscal no navegador, com campos estruturados.
- Upload privado de PDF e imagem para extração pelo LlamaParse.
- Em NFS-e sem total, tentativa complementar de OCR local no navegador para o rótulo explícito “Valor líquido da NFS-e”; o valor sugerido fica marcado para conferência.
- Revisão humana dos campos, parcelas e páginas de origem antes de criar uma obrigação.
- Vínculos entre título, boleto, continuação e apoio somente quando há referência explícita, legível e única. Página de apoio não cria cobrança.
- Registro de pagamento por parcela e janela configurável de alerta.
- Exportação Excel com intervalo de datas, valores e sinalização visual.
- Autenticação Supabase sem cadastro público e isolamento por organização via RLS.

A leitura automática é uma proposta para revisão. O fallback local cobre apenas um padrão específico de NFS-e e não garante extração perfeita para qualquer documento; arquivos ilegíveis ou sem evidência suficiente permanecem para preenchimento/conferência manual.

## Stack e arquitetura

- React, TypeScript e Vite; hospedagem estática no Netlify.
- Supabase Auth, Postgres com RLS e Storage privado.
- Edge Function Supabase autenticada para falar com a API LlamaParse. A chave do provedor nunca vai ao navegador.
- Tesseract.js roda somente quando uma página classificada como NFS-e está sem total. O worker, o núcleo OCR e o modelo em português são copiados de dependências npm fixadas durante `npm run dev` e `npm run build`, servidos pelo próprio app e processados no navegador. O fallback aceita apenas um valor único, alinhado ao rótulo e com confiança mínima; sem evidência suficiente, o campo continua pendente.
- XML é lido localmente. PDF e imagem são enviados ao Supabase e, após uma ação do usuário, processados uma vez pelo LlamaParse em tier `cost_effective`.
- Nenhuma Netlify Function é necessária no fluxo planejado; isso mantém o processamento fora do consumo mensal da hospedagem Netlify.

## Desenvolvimento local

Requisitos: Node.js 22+ e npm.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Preencha `.env.local` apenas com os valores públicos do Supabase:

```env
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

Nunca coloque `service_role`, senhas, tokens LlamaParse ou outros segredos em variáveis `VITE_*`.

## Verificações

```bash
npm run typecheck
npm run lint
npm test
npm run test:database
npm run build
```

Os testes do repositório usam dados sintéticos. Eles não substituem a homologação com os documentos autorizados da cliente.

## Configuração Supabase

1. Aplique as migrações em ordem: schema inicial, helpers privados de RLS e fluxo de confirmação.
2. Mantenha o bucket `financial-documents` privado e o cadastro público desativado.
3. Configure Auth > URL Configuration com o domínio de produção `https://fibraengenharia.netlify.app` e os redirects locais usados no desenvolvimento.
4. Implante a Edge Function `process-document` com verificação JWT obrigatória.
5. Cadastre `LLAMA_CLOUD_API_KEY` e `LLAMA_CLOUD_PROJECT_ID` apenas nos secrets da Edge Function Supabase.
6. Convide o usuário autorizado pelo painel Supabase e crie a organização/membership inicial como administradora antes de liberar o acesso.

A organização inicial e o convite dependem do e-mail confirmado da cliente. Não há usuário ou dados de empresa pré-carregados.

## Configuração Netlify

- Repositório conectado: `Salmeida-webdev/fibra-gestao-notas`.
- Build: `npm run build`; publicação: `dist`.
- Variáveis públicas necessárias nos contextos de preview e produção: `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`.
- O domínio atual do site é `https://fibraengenharia.netlify.app`.
- Proteção do aplicativo é feita pelo Supabase Auth; o acesso SSO da equipe Netlify precisa estar desligado para a cliente conseguir abrir o site, somente depois de o login do aplicativo estar configurado e validado.

O deploy de preview deve passar por CI antes de publicar a versão de produção. Não publique com variáveis ausentes, secrets no frontend ou sem uma conta de teste autorizada.

## Privacidade e controle de uso

- Os arquivos originais ficam no Storage privado do Supabase e são acessados na revisão por URL temporária assinada.
- O LlamaParse recebe PDFs/imagens somente quando a pessoa inicia a importação. O fluxo não faz retries automáticos e não reenvia arquivos já processados.
- O aplicativo não grava texto OCR corrido; persiste os campos estruturados, status de revisão, evidências de vínculo e metadados de página necessários ao fluxo.
- Monitore a utilização do LlamaParse e o limite mensal acordado antes de processar lotes grandes. Não use documentos sem autorização.
