# FIBRA · Gestão de Notas

Aplicação web criada do zero para organizar notas fiscais, faturas, boletos, vencimentos, pagamentos e exportação financeira. React, TypeScript e Vite formam a interface. O alvo de hospedagem é Netlify; autenticação, banco PostgreSQL e arquivos privados serão conectados pelo Supabase.

## Estado atual

Este é um protótipo de desenvolvimento, sem conexão com conta ou dados de produção.

- O painel apresenta indicadores, fila de revisão, obrigações, pagamentos, relatórios em Excel e administração.
- Os valores iniciais são dados demonstrativos e permanecem somente na memória da aba.
- XML fiscal é interpretado localmente no navegador. A revisão é editável; ao confirmar, o registro é adicionado apenas à sessão atual.
- Parcelas estruturadas no XML permanecem separadas e editáveis durante a revisão; uma obrigação não transforma várias parcelas em uma só.
- PDF é inspecionado página a página para localizar a camada de texto pesquisável, sem transmitir o arquivo; os campos financeiros do PDF ainda não são extraídos.
- A exportação Excel filtra por intervalo de emissão ou vencimento e colore parcelas por situação.
- Páginas escaneadas sem camada de texto e imagens continuam aguardando OCR; não são enviados a nenhum serviço.
- Supabase ainda não está conectado. O esquema inicial e as políticas RLS estão em `supabase/migrations/`.
- Não foram enviados documentos reais a serviços de OCR nem implantada a aplicação.

## Desenvolvimento

Requisitos: Node.js 22 ou superior e npm.

```bash
npm install
npm run dev
```

Validação local:

```bash
npm run typecheck
npm run lint
npm test
npm run test:database
npm run build
```

## Arquitetura pretendida

- **Netlify:** hospedagem da SPA e entrega do frontend.
- **Supabase Auth:** autenticação da equipe da cliente.
- **Supabase Postgres:** organizações, documentos, campos extraídos, obrigações, parcelas, pagamentos, configurações e auditoria, com RLS por organização.
- **Supabase Storage privado:** originais PDF/XML/imagem. Não usar bucket público.
- **Função server-side:** eventual integração OCR; credenciais ficam em secrets no servidor e nunca em variáveis `VITE_*`.
- **Interface:** React + TypeScript; nenhuma chave privilegiada no navegador.

O esquema foi validado com PGlite local em banco descartável, incluindo isolamento RLS por organização, caminhos do Storage e chaves estrangeiras entre tabelas do mesmo cliente. Ainda precisa ser aplicado e homologado numa instância Supabase descartável. O primeiro usuário e a organização precisam ser provisionados por fluxo administrativo seguro antes de liberar o sistema.

## Leitura de documentos: estado e estratégia de prova

Não existe uma promessa técnica segura de leitura perfeita para qualquer arquivo, especialmente scans ruins, notas, boletos, anexos e PDFs com várias cobranças. A aplicação deve guardar cada página, propor campos com evidências e confiança, e manter a revisão de casos incertos. Não deve criar cobrança de páginas de apoio nem vincular documentos só por fornecedor, valor, vencimento ou proximidade.

O código atual extrai campos de XML fiscal localmente e identifica a presença de texto selecionável em cada página de PDF. Ainda não interpreta campos financeiros de PDF nem reconhece imagens escaneadas. O teste local do acervo mediu a disponibilidade da camada de texto, mas não mediu acerto de campos ou agrupamentos. A próxima etapa é comparar OCR com os mesmos critérios para todos os candidatos:

1. **Azure Document Intelligence F0 (primeiro candidato estruturado a comparar):** a [tabela oficial](https://azure.microsoft.com/pt-br/pricing/details/document-intelligence/) informa até 500 páginas gratuitas por mês; o F0 limita cada requisição às duas primeiras páginas e arquivos a 4 MB. O [modelo de faturas](https://learn.microsoft.com/azure/ai-services/document-intelligence/prebuilt/invoice?view=doc-intel-4.0.0) inclui português do Brasil e extrai campos estruturados de faturas, contas de serviço e pedidos de compra. Isso não cobre automaticamente boleto, DANFE, CT-e, nota de débito ou apoio; a comparação precisa medir os documentos reais por classe.
2. **Google Document AI (alternativa de comparação):** o [Enterprise Document OCR](https://cloud.google.com/products/document-ai/pricing?hl=pt-BR) tem 1.000 páginas gratuitas e depois custa US$ 1,50 por mil páginas; ele reconhece texto/layout, mas não entrega sozinho o conjunto de campos e vínculos do sistema. O [Invoice Parser](https://cloud.google.com/products/document-ai/pricing?hl=pt-BR) é separado: a tabela lista US$ 0,10 por contagem de até 10 páginas e o processador suporta português do Brasil. Ainda é necessário testar se reconhece os modelos da cliente; boleto e documento de apoio não são automaticamente cobertos.
3. **Tesseract.js no navegador (candidato local):** evita enviar o documento para OCR externo, mas extrai texto e não resolve agrupamento nem campos sozinho. O [worker e os dados de idioma](https://github.com/naptha/tesseract.js/blob/master/docs/local-installation.md) precisam ser hospedados pela aplicação para evitar chamadas externas, e a qualidade deve ser medida; não é homologado.

**Critério de aprovação:** primeiro validar em documentos sintéticos com gabarito conhecido; depois medir, localmente e com autorização, os documentos reais de referência por papel da página, presença e valor de cada campo, parcelas, vínculos entre título e boleto, cobranças duplicadas e páginas de apoio que não podem gerar obrigações. Texto reconhecido, contagem de páginas ou instalação do motor não contam como acerto. Não há promessa de leitura perfeita: campos incertos devem continuar visíveis para revisão. OCR externo requer autorização explícita da cliente para enviar documentos financeiros ao provedor escolhido.

O ensaio dos leitores está detalhado em [`qa/LEITURA_BASELINE.md`](qa/LEITURA_BASELINE.md). O Tesseract.js com modelo português local passou um teste sintético automatizado e foi medido em páginas de controle reais. Esse resultado ainda não valida extração exata nem agrupamento: não existe parser PDF ligado ao importador, e nenhum OCR foi integrado ao produto. Tesseract.js e os dados portugueses estão somente em dependências de desenvolvimento. Uma repetição controlada com PaddleOCR terminou em violação de acesso durante a inferência, então esse motor foi descartado neste ambiente. O pacote sintético para comparar Azure F0 e Google Invoice Parser está preparado; as chamadas ainda não foram feitas porque não há credenciais dos provedores configuradas. Para gerar os PDFs de benchmark localmente, execute `npm run benchmark:generate -- "C:\temp\fibra-reader-benchmark"`; para repetir o OCR local nas imagens sintéticas, `npm run benchmark:ocr:local`.

O inventário local do acervo de referência está em [`qa/LEITURA_BASELINE.md`](qa/LEITURA_BASELINE.md). Ele registra somente contagens e estado técnico, sem nomes de arquivo, texto OCR ou valores documentais.

## Deploy Netlify

O `netlify.toml` contém build e fallback para SPA. A implantação continua pendente de configuração do projeto Netlify, Supabase, domínio, autenticação e política de privacidade.
