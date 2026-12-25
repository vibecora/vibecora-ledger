# AGENTS.md — vibecora-ledger

CLI da fila e da passagem entre agentes. O nome antigo, `vibecora-agent-handoff`,
continua nos ids que não mudam: a fila no ledger, a chave de checkpoint e a pasta.
 Trabalho local-first: `origin` é o bare
local e a fila é o projeto `vibecora-agent-handoff` no ledger. Vale o núcleo
comum da Vibecora. Aqui só o que o código não diz.

| Para | Use |
|---|---|
| fila | `node bin/vibecora-ledger.mjs task list` |
| plano vigente e o que ficou de fora | `ledger:projects/vibecora-agent-handoff/planning/v08-redesenho.md` (e `v07.md`) |
| contrato dos comandos | `docs/tasks.md` |
| gate antes de integrar | `npm test` |

## Regras

- **Campo novo, sim; tipo de evento novo, só com ativação por configuração.**
  Leitores antigos ignoram campos desconhecidos e recusam o ledger inteiro
  diante de um evento desconhecido. O ledger é compartilhado por projetos que
  atualizam em datas diferentes.
- **Evento gravado não se reescreve.** Regra nova vale na escrita; o reducer
  continua lendo todo o histórico real.
- **Dado para IA é campo ou código estável,** não prosa. Texto livre só quando
  o conteúdo é mesmo livre.
- **Mecanismo novo precisa de caso observado.** Sem caso, registre o gatilho no
  plano e não construa.
- Integre na `main` local por fast-forward com `npm test` verde. Tag, GitHub e
  atualização dos projetos consumidores exigem a tarefa de adoção.
- Este repositório é público: nada de segredo, dado de cliente ou conteúdo do
  ledger aqui.
