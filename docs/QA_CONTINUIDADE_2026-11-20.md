# QA de continuidade — 20/11/2026

## Documentos e privacidade

Foram identificados cinco arquivos selecionados, sendo dois idênticos por SHA-256; há quatro PDFs distintos, com 8, 7, 14 e 5 páginas, totalizando 34 páginas. Todos são digitalizações sem camada de texto utilizável. Foram observadas páginas parcialmente cortadas, páginas giradas e documentos de apoio com informações sensíveis. Não registrar OCR, valores ou dados identificáveis neste relatório.

Na validação inicial, as 34 páginas foram renderizadas e passaram pelo Tesseract local em português sem erro de processo. Em 12 páginas com um valor visualmente identificado, a sequência de dígitos apareceu no texto OCR nas 12. Isso mede apenas presença da sequência, não seleção de valor, precisão da extração estruturada, associação de cobrança nem desempenho no produto. Os 12 campos não representam a amostra inteira. O fallback descrito abaixo foi integrado depois dessa validação inicial.

Não há dados dos quatro PDFs no banco remoto atual segundo consulta apenas por fingerprint. Não foi realizada nova chamada ao LlamaParse, importação na base real, modificação remota ou deploy.

## Reaproveitamento do LlamaExtract

Foram recuperadas quatro respostas estruturadas anteriores da conta Llama, abrangendo 34 páginas sem repetição; os resultados eram históricos e não houve nova execução nem cobrança nesta rodada. Uma verificação visual limitada de 14 valores em 3 arquivos encontrou 13 correspondentes, 1 ausente e nenhum valor divergente entre os 13 presentes. O fallback local desta rodada recuperou o total omitido, que também foi comparado visualmente. Assim, os 14 valores desta amostra limitada foram encontrados após a combinação das duas etapas; isso não representa o desempenho global nem valida fornecedor, números, datas, parcelas ou vínculos. Parte dos arquivos tem bordas cortadas.

Foram testadas as quatro respostas reais no agrupador em memória: preservação das 34 páginas no retorno e manutenção de candidatos para revisão. Em um arquivo, também foram verificados dois pares de título e boleto com referência explícita e dois boletos isolados. Os testes não abrangem todas as ligações possíveis nem a exatidão de cada campo. As respostas originais estão em arquivo privado separado e não devem ir para repositório ou logs.

## Correções locais

- O carregamento identifica a quantidade de páginas do PDF antes de enviar ao OCR. Ao receber o resultado, páginas omitidas são criadas como candidatos separados, com aviso explícito e referência ao original. Resultados com numeração duplicada ou fora do intervalo vão para revisão manual. PDFs cujo total de páginas não possa ser determinado e TIFFs, que podem ter múltiplos quadros, são direcionados à revisão manual sem chamada ao OCR.
- Testes de cobertura verificam numeração duplicada, página omitida e preservação de candidato; quatro testes usam a contagem dos PDFs reais e uma resposta simulada incompleta. A extração real de campos não foi testada nesses testes.
- Preservadas as correções da rodada anterior para referências contraditórias e conciliação de parcelas.

## Critérios de conclusão desta rodada

| Critério | Resultado | Evidência / limite |
|---|---|---|
| Preservar todas as páginas | Atendido nos PDFs disponíveis | 34 páginas dos quatro PDFs foram cobertas no replay e os testes de reconciliação detectam páginas omitidas, duplicadas ou fora do intervalo. |
| Verificar todos os campos extraídos contra os documentos | Parcial | Há conferência visual de apenas 14 valores em 3 arquivos. Os demais campos ainda não têm gabarito independente. |
| Manter ambiguidades para revisão e impedir criação automática de cobrança inválida | Atendido em testes locais | Agrupamento mantém revisão pendente; testes de banco cobrem confirmação e validações. A jornada real no ambiente da cliente não foi homologada. |
| Validar a execução do leitor na interface publicada | Pendente | O navegador de teste do ambiente não conseguiu abrir Chromium local por bloqueio de socket/ptrace; a versão publicada não foi alterada. |
| Build, lint, testes e regras de banco | Atendido localmente | 69 testes aprovados, 10 ignorados por configuração opcional; lint, build, typecheck e PGlite passaram. |

## Limites e próxima etapa

A extração estruturada do provedor com a configuração local, a exatidão de todos os valores e datas e os vínculos entre documentos não foram homologados. Falta construir e revisar um gabarito completo e executá-lo contra a versão real do leitor em ambiente isolado. É necessário testar a jornada de importação, conferência e Excel com dados descartáveis e reconciliar a função publicada com a local antes de publicar. Os PDFs examinados incluem página de apoio com dados de exames ocupacionais; qualquer processamento externo futuro deve respeitar a autorização da empresa e minimizar o envio desses anexos.

## Fallback local específico para NFS-e

O detector geométrico foi integrado como tentativa complementar no navegador, somente para páginas classificadas como NFS-e sem valor total e sem valores de parcela. Ele procura o rótulo explícito “Valor líquido da NFS-e”, exige um valor monetário único alinhado abaixo do rótulo e confiança mínima de 60. Os arquivos do worker, do núcleo OCR e do modelo português são servidos pelo próprio app; a imagem da página permanece no navegador e não é enviada a um serviço OCR. Se houver conflito, baixa confiança, ausência de evidência ou falha de carregamento, o resultado principal permanece inalterado e o campo continua para preenchimento manual. Uma sugestão recuperada recebe aviso próprio e não deixa a revisão humana.

O OCR foi executado nas 34 páginas renderizadas dos quatro PDFs: somente a página que já havia sido confirmada visualmente como total omitido retornou candidato; as outras 33 não geraram sugestão. O valor da página-alvo foi comparado à inspeção visual na etapa anterior. Os testes sintéticos cobrem rótulo/coluna, conflito, confiança baixa, rótulo incompleto e os formatos TSV do Tesseract.js e da CLI. Um teste de integração com dependências simuladas confirma que o fallback preenche apenas o total ausente e libera os recursos.

Verificações após a integração: 69 testes automatizados passaram e 10 foram pulados por dependerem de configuração opcional; 9 testes de replay real e cobertura de páginas passaram; a varredura OCR local de 34 páginas passou; typecheck, lint, build e o fluxo local de banco PGlite passaram. O banco isolado confirmou RLS de organização e Storage, confirmação transacional, registro de pagamento, bloqueio de documentos de apoio, configurações e chaves estrangeiras entre organizações. O build ainda avisa que os chunks de PDF e Excel ultrapassam 500 KB. A nova extração real pelo LlamaParse não foi executada, não houve consumo de créditos, alteração remota ou deploy.

Este fallback só cobre um rótulo e um padrão de NFS-e validados. Não demonstra precisão nos demais campos, outros modelos/layouts, documentos com rotação ou qualidade diferente, nem leitura sem revisão. Os quatro documentos continuam exigindo conferência humana de todos os dados antes da confirmação.
