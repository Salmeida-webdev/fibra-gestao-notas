# Leitura de documentos: evidências e custo

Atualizado em 19/11/2026. Documento interno, sem dados extraídos dos arquivos da cliente.

## Resultado das alternativas locais

- A extração local da camada de texto foi executada nos 5 PDFs de amostra disponíveis: 41 páginas processadas, nenhuma com texto pesquisável. Ela não evita o processamento externo para esse conjunto escaneado.
- O teste de Tesseract em português não recuperou os campos financeiros com confiabilidade suficiente. A medição anterior foi de aproximadamente 113 segundos para 41 páginas, cerca de 2,76 segundos por página. Tesseract não foi integrado ao fluxo de produção.
- A prova do PaddleOCR falhou durante a inferência local; não houve resultado útil. PaddleOCR não foi integrado.
- A comparação limitada da LlamaParse encontrou falhas de valor total, inclusive em uma página de apoio. Tanto o modelo econômico quanto o Agentic deixaram pelo menos um valor total necessário ausente no exemplo observado. Aumentar o modelo não demonstrou que resolveria essa falha.

## Configuração econômica preparada

A função de processamento foi alterada para extração `cost_effective` com parsing `fast`. Na tabela oficial consultada em 19/11/2026, essa combinação custa 5 créditos de extração + 1 de parsing = 6 créditos por página, contra 5 + 3 = 8 na combinação padrão econômica. A redução estimada é de 25% por página. Com um orçamento de 100 créditos, isso cobre até 16 páginas completas (96 créditos), antes de qualquer outra operação.

Fonte oficial de preços: https://developers.llamaindex.ai/llamaparse/general/pricing/

Essa mudança ainda não foi revalidada com uma nova chamada real à API, para preservar o limite de créditos definido para o projeto. O prompt/schema também orienta `null` para total ausente e distingue valores de cobrança dos valores de apoio, mas isso não prova que a LlamaParse passará a acertar os campos omitidos.

## Proteções e fluxo da cliente

- XML continua sendo lido localmente e não consome créditos da LlamaParse.
- A seleção múltipla mantém até dois arquivos PDF/imagem em processamento simultâneo, reduzindo o tempo de fila sem aumentar o paralelismo de chamadas.
- Uma obrigação não é confirmada sem fornecedor, vencimento válido e valor positivo. Número do pedido, número documental, emissão e identificação da parcela não são exigidos para uma cobrança única.
- A exportação Excel inclui as obrigações confirmadas, permite filtrar por intervalo e diferencia os status por cor e texto. O link de download agora permanece ativo por tempo suficiente para o navegador iniciar o arquivo.
- Nenhuma alteração nesta rodada foi publicada em Netlify ou aplicada ao Supabase de produção.

## Situação de homologação

Typecheck, testes automatizados, build local e testes de banco temporário passaram nesta rodada. O lint mantém três avisos existentes em dois componentes, sem falhas de lint. O build também informa que alguns chunks são grandes; isso não bloqueou a compilação.

**A leitura de scans permanece não homologada.** O fluxo exige revisão humana, e os campos ausentes precisam ser preenchidos antes da confirmação. Antes de produção, a configuração nova deve ser verificada com amostras sintéticas ou autorizadas ainda dentro do orçamento, e depois a cliente deve confirmar visualmente fornecedor, total e vencimento nos documentos reais. Não declarar leitura automática sem correção manual nem precisão total.
