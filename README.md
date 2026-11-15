# FIBRA · Gestão de Notas

Aplicação web em React, TypeScript e Vite para organizar notas fiscais, faturas, boletos, vencimentos, pagamentos e exportações financeiras.

## Estado do projeto

Este repositório contém um protótipo funcional de interface e módulos de domínio. Ainda não é uma aplicação pronta para produção.

- O dashboard e as telas de gestão usam dados demonstrativos mantidos na sessão do navegador.
- O leitor de XML fiscal extrai dados estruturados localmente.
- PDFs podem ser verificados por página para detectar texto selecionável; os campos financeiros ainda não são extraídos do PDF.
- OCR não está integrado ao fluxo do produto.
- Supabase Auth, banco de dados e Storage ainda precisam ser conectados e homologados.
- Não há documentos reais da cliente no repositório. Os arquivos de referência e testes privados ficam fora do controle de versão.

## Executar localmente

Requisitos: Node.js 22 ou superior e npm.

```bash
npm install
npm run dev
```

Verificações disponíveis:

```bash
npm run typecheck
npm run lint
npm test
npm run test:database
npm run build
```

## Arquitetura prevista

- **Netlify:** hospedagem da interface web.
- **Supabase Auth:** autenticação da equipe.
- **Supabase Postgres:** documentos, fornecedores, obrigações, parcelas, pagamentos e auditoria, com RLS por organização.
- **Supabase Storage privado:** originais de documentos.
- **Processamento de documentos:** deve ser medido por campos, parcelas, vínculos e exclusão de páginas de apoio; reconhecer texto isoladamente não é critério de aprovação.

Credenciais privilegiadas devem ficar no servidor. Variáveis `VITE_*` ficam visíveis no navegador e não podem conter service-role keys, senhas ou segredos de provedores.

## Netlify

O arquivo `netlify.toml` define o comando de build e o fallback da SPA. A conexão do repositório, as variáveis públicas do Supabase, as políticas de acesso, o OCR e a homologação dos documentos reais precisam ser concluídos antes de usar o sistema com dados da cliente.
