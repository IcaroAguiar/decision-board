---
name: verify-decision-board
description: Prove changes to Decision Board with a disposable Postgres, the real Nest API, and the compiled contribution workspace in Chromium. Use for authentication, portfolio ownership, cash and allocation, market data, reports, and monthly contribution changes.
---

# Verificar o Decision Board

Use Node 22 ou superior com Corepack, o pnpm do `package.json` e Docker. Prepare a worktree com `corepack pnpm install --frozen-lockfile` e `corepack pnpm exec playwright install chromium`.

Rode `bash qa/verify.sh` para conferir orçamento, lint, tipos, testes, smoke HTTP e a jornada no navegador. Use `bash qa/verify.sh --browser` para repetir só a jornada do aporte. O script usa portas dinâmicas de loopback, PostgreSQL temporário e dados sintéticos. Ele encerra os serviços ao sair e imprime o diretório com os logs, o SHA e as capturas.

O login da jornada usa o Better Auth local. O navegador abre o app compilado, carrega a carteira, cria o ciclo, confirma o valor e gera o relatório. A prova relê o ciclo e o relatório salvo pela API.

## Triggers

Abra o [mapa de funcionalidades](features/README.md) para escolher a prova da sua alteração. Use o caminho completo antes de publicar.

O `prepare` instala o pre-push padrão quando o Git ainda não tem um hook próprio. Se já houver um hook ou `core.hooksPath`, encaminhe a entrada do hook existente para `.githooks/pre-push`. O hook confere que o SHA enviado é o do checkout limpo.
