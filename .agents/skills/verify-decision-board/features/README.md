# Funcionalidades e provas

| Quando mudar | Prova da funcionalidade |
| --- | --- |
| Sessão, cookies, origem e limite de autenticação | `auth-http.test.ts` com Better Auth e Postgres. `private-routes-http.test.ts` percorre as rotas privadas como visitante |
| Cadastro e isolamento da carteira, ativos e posições | Testes HTTP de portfólios, ativos e posições. O smoke cria carteira, posição e cotação manual |
| Contas de caixa, planos e ciclos | Testes HTTP testam estados, vínculos e titularidade. Chromium grava e relê o aporte confirmado |
| Cotações e atualização pelo provedor | `market-data-http.test.ts` com Postgres e fornecedor HTTP local. `quotes.http.test.ts` cobre lote de tickers e recusa sanitizada |
| Exportações e histórico de relatórios | Testes HTTP de relatórios, seleção do ciclo e recusa de versão alterada. As propriedades do pacote reports passam pelos formatos JSON e Markdown |
| Cálculos de carteira, risco, metas, renda fixa e estratégia | Aceites sintéticos e propriedades dos pacotes core e strategies |
| Geração automática de ciclos, marcação de revisão e redação de logs | `jobs.test.ts` com PgBoss e Postgres |
| Valores, estados e persistência do aporte na tela | `qa/flows/aporte.spec.ts` com o app compilado e a API real |

As rotas e o conteúdo do relatório usam o dono da sessão e os campos publicados em `docs/report-schema.md`. O banco da verificação recebe apenas dados criados para a execução.
