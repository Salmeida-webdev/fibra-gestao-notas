# Validação do leitor — 19/11/2026

## Escopo executado

- Cinco PDFs de referência disponibilizados para este projeto, totalizando 41 páginas; os nomes e conteúdos não são reproduzidos neste relatório.
- Os cinco documentos foram processados anteriormente no LlamaParse. O processamento terminou nos cinco; o consumo observado foi de 246 créditos.
- O resultado foi comparado apenas por presença de campos, papel de página, criação de candidatos e vínculo sustentado por referência explícita. Não havia gabarito independente de valores para verificar exatidão literal.
- Tesseract.js com modelo português foi avaliado localmente nos mesmos documentos em prova anterior; o OCR bruto não foi persistido. Foram cerca de 42,8 s para 41 páginas (aprox. 0,96 página/s), com sinal de campos abaixo do LlamaParse. Não está integrado ao fluxo de produção.
- Nenhuma base real, segredo, configuração do Defender ou serviço de produção foi alterado. Nenhum deploy foi feito.

## Estado remoto, somente leitura

- O projeto Supabase está ativo; as três migrações locais estão registradas remotamente; `process-document` está ativo na versão 3 com verificação JWT.
- O site Netlify tem um deploy atual marcado como pronto.
- O código-fonte da função remota não é idêntico ao código desta pasta: a função remota contém apenas um arquivo e não inclui a configuração `parse_tier: fast` presente no código local. A pasta local também não contém metadados Git que permitam associar este snapshot ao commit publicado.
- Portanto, o deploy pronto não comprova que produção está executando exatamente o leitor/configuração que passou nos testes locais. Nenhum segredo foi lido; não publiquei alterações para tentar igualar as versões.

## Resultado agregado por arquivo anonimizado

“Presente” significa que o leitor retornou algum valor para o campo; não significa que o valor foi confirmado correto. “Boleto ligado” usa somente as regras atuais de referência legível, rotulada e única.

| Arquivo | Páginas | Papéis retornados pelo leitor | Fornecedor | Nº documental | Pedido | Emissão | Vencimento | Total não nulo | Páginas de apoio com total cobrável |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 8 | 4 títulos, 4 boletos | 8 | 8 | 3 | 8 | 5 | 8 | 0 |
| 2 | 7 | 2 títulos, 1 boleto, 1 apoio, 3 continuações | 4 | 2 | 0 | 3 | 3 | 1 | 0 |
| 3 | 14 | 7 títulos, 4 boletos, 3 apoios | 12 | 11 | 4 | 11 | 8 | 11 | 0 |
| 4 | 5 | 2 títulos, 2 boletos, 1 apoio | 5 | 4 | 2 | 4 | 3 | 4 | 0 |
| 5 | 7 | 2 títulos, 1 boleto, 1 apoio, 3 continuações | 4 | 2 | 0 | 3 | 3 | 1 | 0 |

## Segmentação e revisão

O agrupador atual produziu estes candidatos de revisão, sem confirmar obrigações automaticamente:

| Arquivo | Candidatos na revisão | Boletos ligados | Boletos sem vínculo | Resultado relevante |
|---|---:|---:|---:|---|
| 1 | 6 | 2 | 2 | Dois boletos permanecem separados porque faltou referência segura. |
| 2 | 6 | 0 | 1 | Três continuações não foram ligadas a título; permanecem para revisão. |
| 3 | 10 | 1 | 3 | Apoios não criaram cobranças; três boletos ficaram sem vínculo. |
| 4 | 2 | 2 | 0 | Dois títulos receberam boleto por evidência aceita. |
| 5 | 6 | 0 | 1 | Três continuações não foram ligadas a título; permanece um boleto sem vínculo. |

O fluxo exige conferência humana e bloqueia a confirmação enquanto fornecedor, vencimento ou valor estiverem ausentes/inválidos. Pedido, número documental, emissão e número de parcela não são obrigatórios para uma cobrança única. Isso evita gravar valores inventados; porém, se o OCR não encontrou o total, a cliente ainda precisa digitá-lo.

## Excel e importação em lote

- Testes de interface confirmam a importação simultânea de vários XML sintéticos, avanço entre revisões e prévia conjunta de todos no Excel.
- Testes do gerador XLSX confirmam múltiplas obrigações/linhas, filtro por intervalo, formato de moeda/data e cores de situação.
- O fluxo real aceita múltiplos PDFs/imagens em um lote e os processa com até dois arquivos simultâneos; as revisões resultantes entram na mesma fila e o relatório exporta obrigações já confirmadas em um único arquivo.
- Limite encontrado: agrupamento é isolado por PDF. Um título em um PDF e o boleto correspondente em outro PDF não são vinculados entre si no lote atual. O sistema mantém o boleto separado, sem forçar associação.

## OCR alternativo local

- Benchmark sintético: 20/21 campos; o campo de número documental exato falhou. O boleto sintético reconheceu 8/8 campos; o apoio não gerou cobrança.
- A prova local com os PDFs reais foi mais lenta e retornou menos sinais de campos que o LlamaParse. Por isso, Tesseract não foi promovido a caminho principal nem integrado como fallback automático: isso ainda não reduziria custo mantendo qualidade demonstrada.

## Verificações automatizadas após a correção de prévia

- Vitest: 56 testes em 17 arquivos aprovados.
- Fluxo de banco isolado (PGlite): RLS organizacional e de Storage, confirmação transacional, registro de pagamento, bloqueio de apoio, configurações e chaves estrangeiras entre organizações passaram.
- TypeScript: aprovado.
- Lint: aprovado sem avisos após corrigir a seleção de página da prévia e a inicialização do relógio de processamento.
- Build Vite: aprovado. O bundler avisa que os chunks de PDF e Excel ultrapassam 500 KB; o Excel é carregado sob demanda, mas o primeiro download pode levar mais tempo em conexões lentas.
- Teste sintético dedicado do OCR português: aprovado. Benchmark detalhado acima ainda marca o leitor local como necessitando melhoria.

## Decisão

**Leitor não aprovado para a promessa de leitura precisa sem correção manual.** O processo técnico conclui os cinco PDFs e protege contra associações fracas, mas os campos essenciais estão ausentes em parte das páginas, e alguns boletos/continuações não são associados automaticamente. O resultado não prova exatidão de valores porque falta gabarito independente dos campos extraídos.

Para aprovar tecnicamente, ainda é necessário:

1. Comparar, em ambiente temporário, cada campo retornado para os cinco PDFs com uma adjudicação humana independente, sem registrar os valores no relatório.
2. Resolver o vínculo título–boleto entre PDFs distintos do mesmo lote, se esse fluxo fizer parte da rotina da cliente, preservando a exigência de evidência explícita, legível e única.
3. Testar a confirmação real e o download de um único Excel com várias obrigações confirmadas em ambiente de homologação, com dados descartáveis; os testes automatizados atuais são sintéticos.
4. Reavaliar velocidade ponta a ponta com tempos observados por etapa e lote, sem confundir tempo de OCR com tempo de revisão.
5. Reconciliar e revisar a divergência entre a função Supabase publicada e a versão local antes do próximo deploy; verificar também qual commit/artefato do frontend Netlify está publicado.

Nenhum instalador ou deploy foi gerado nesta rodada.
