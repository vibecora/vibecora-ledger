# Changelog

## [0.8.4] — 2026-12-26

- A CLI resolve caminhos relativos de `tasks.ledger` e `VIBECORA_LEDGER` a partir
  do diretório de execução. Isso impede que uma escrita procure outro ledger de
  mesmo nome junto ao cache após uma leitura correta.
- A [reversão](docs/adoption.md#voltar-a-uma-versão-anterior) explica como
  preservar o destino da fila na 0.8.3 e na 0.8.2. O formato dos eventos permanece igual.

## [0.8.3] — 2026-12-26

A 0.8.2 lê os eventos desta versão. Antes de voltar, configure o destino
efetivo em `tasks.ledger` com caminho absoluto ou URL Git. A 0.8.2 não
expande `~/` e ignora `VIBECORA_LEDGER`.

- Ledger em pasta local: a leitura que falha porque o Git compactou o repositório no
  meio da cópia é repetida uma vez. Falha que persiste sai como erro; ledger remoto não é
  repetido.
- `brief --task-id`: checkpoint armado em outra época de claim não zera mais a lacuna
  (`material.gap`) de uma nota deixada por titular anterior.
- Checkpoint (`task arm` e `claim` em recurso baixo): respeita `git.mainRef` ao calcular
  a base em `origin/<mainRef>`, evitando empacotar o histórico inteiro em repositórios
  cuja branch principal não é `main`.
- `start` e `brief`: `--task-id` vazio é recusado com `ID_REQUIRED` antes de clonar o
  ledger; `start` bloqueado sem `--task-id` não clona o ledger e `--json` também omite a
  fila quando bloqueado; `brief` de tarefa `READY` noutro clone indica `task recover`.
- Caminho portável do ledger: `init` grava caminhos sob `$HOME` com prefixo `~/`,
  `tasks.ledger` expande `~/` na leitura e `VIBECORA_LEDGER` sobrescreve o destino sem
  alterar a configuração versionada.
- Leitura direta em ledger local: `start`, `brief --task-id`, `task list`, `task resume`
  (sem `--claim`) e `task recover` leem `events.jsonl` via plumbing Git de um commit
  imutável, sem clonar o repositório inteiro para `/tmp` (escritas e ledgers remotos
  seguem usando clone isolado).
- Removido o fallback obsoleto de cache de medição em `.git/` do clone descartável;
  `docs/tasks.md`, `--help` e `CHANGELOG.md` alinhados à 0.8.

## [0.8.2] — 2026-12-25

- `start` bloqueado não mostra mais a fila; só a tarefa pedida por `--task-id`.

## [0.8.1] — 2026-12-25

- `brief --task-id` mostra a branch e o commit em que a nota foi escrita. Já eram
  gravados; sem eles na tela, quem continuava noutro clone não sabia onde olhar.

## [0.8.0] — 2026-12-25

A ferramenta passa a se chamar `vibecora-ledger`, e a passagem entre agentes vira
parte da tarefa.

**Compatibilidade:** só acrescenta campos a eventos existentes, sem tipo novo. A 0.7
lê e preserva o ledger gravado por esta versão; para voltar, basta fixar a tag
anterior. O comando `vibecora-handoff` continua valendo. O id da fila, o arquivo de
configuração e a chave de checkpoint não mudam de nome.

- **Quebra:** `init` cria o ledger local e não cria mais o retrato. O modo anterior é
  `init --snapshot`. O retrato em arquivo (`new`, `finalize`) sai numa versão futura.

- `task block --code DEFERRED` marca o que o condutor adiou. A tarefa continua
  bloqueada na fila e sai de `task list --waiting conductor`, que informa quantas são.
- `task arm`, `block` e `finish` aceitam `--note`: a nota de passagem (próximo passo,
  feito, testes, decisões, tentativas descartadas, riscos) gravada junto da mudança,
  com o Git medido pela CLI. É campo em evento existente: a 0.7 lê e preserva.
- `brief --task-id` mostra onde uma tarefa parou: aceite vigente, titular, o que
  impede, última nota, cópia recuperável e a diferença entre as duas.
- `start` mostra a fila e, com `--task-id`, a tarefa, numa leitura só do ledger. Sem
  acesso a ele, diz que a leitura é parcial.
- `files.handoff: null` dispensa o retrato: a passagem fica no ledger e `check`
  confere as travas.
- **Correção:** a medição de cota vale só para o agente que a informou. Antes, outro
  agente do mesmo projeto a herdava por 15 minutos.

## [0.7.1] — 2026-12-25

**Compatibilidade:** nenhum campo ou evento novo. A 0.7.0 lê o ledger gravado
por esta versão; para voltar, basta fixar a tag anterior.

- **Correção:** `task block --code RELEASED` é recusado (`IMPEDED`) enquanto a
  tarefa tiver outro impedimento. Antes a devolução o apagava, e o claim
  seguinte liberava a execução sem decisão.
- **Correção:** `finish --integrated --integrated-commit` recusa
  (`INCOMPLETE_DELIVERY`) a entrega com commit revertido na main e não reaplicado.
- **Correção:** `--task-id` ou `--claim` vazio é recusado (`ID_REQUIRED`). Antes
  `task next --task-id ""` assumia a primeira tarefa da fila.

## [0.7.0] — 2026-12-19

**Compatibilidade:** só acrescenta campos a eventos existentes. Leitores 0.6.0
leem o ledger gravado por esta versão, e projetos que o compartilham podem
atualizar em datas diferentes. Para voltar, basta fixar a tag anterior. As
quebras abaixo são dos comandos, não do histórico.

- **Correção:** `finish --integrated --integrated-commit` cobre todos os commits da
  entrega; antes comparava só o último. Squash fiel passa a ser aceito.
- **Quebra na escrita:** `task revise` que muda objetivo ou aceite de tarefa
  aprovada ou ativa exige `--kind editorial|scope`; `scope` exige
  `--approval-ref`. Só acrescenta um campo ao evento: leitores 0.6.0 seguem lendo.
- `task claim --task-id` escolhe por id; fora da ordem, pede `--reason`.
- Tarefa ativa sem evento há `tasks.staleHours` (72) aparece como parada.
- **Quebra:** assumir tarefa de outro titular, também por `task resume`, exige
  que ela esteja parada ou `--approval-ref`. Sem checkpoint, agora é possível, e
  a perda fica registrada em `takeover`.
- **Quebra:** `task next --task-id` é recusado; antes o id era ignorado.
- `task resume` informa de que claim veio o checkpoint.
- Recusas de seleção e posse trazem código estável.
- **Quebra:** `task block` exige `--code` de uma lista fechada; `--reason` virou
  complemento. `RELEASED` devolve a tarefa para outro agente assumir.
- `task list --waiting conductor` mostra só o que espera o condutor.
- Toda recusa com `--json` traz `refused.code`.
- **Quebra:** `tasks.conductor` não tem mais valor padrão.
- Os testes não herdam mais a identidade do agente que os executa.

## 0.6.0 — candidato local

- Revisão parcial de tarefas com evento auditável, proteção de titular ativo e opção de ativação desabilitada por padrão.
- Especificação vigente única; histórico preservado no Git. Nenhum evento novo é aplicado automaticamente a ledgers existentes.

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).
Este projeto usa [SemVer](https://semver.org/lang/pt-BR/).

**Como atualizar:** a distribuição é por tag do GitHub, sem npm. Atualizar é
mudar a tag no seu `package.json` de propósito e rodar os testes — nunca
acontece sozinho.

```bash
npm i -D github:vibecora/vibecora-ledger#<tag-ou-commit-revisado>
```

## [0.5.1] — 2026-10-20

### Corrigido

- Conciliação da abertura local-first com as melhorias públicas de isolamento de
  operações do ledger, persistência/recuperação de candidatos e evidências de
  integração, preservadas nesta versão.
- `start` dispensa consultas de PRs e release com `origin` local ou ausente por
  padrão. `start.externalSources` aceita `auto`, `always` e `never`; relatório
  informa a política e testes exercem as chamadas e sua ausência.
- Leitura compatível de composições históricas no ledger, preservadas como
  `legacyIntegration` / `legacy-unverified`, sem certificar prova nova.
- Documentado o procedimento para manter cópias vendorizadas rastreáveis e sem
  alterações locais silenciosas.

## [0.5.0] — 2026-09-24

Construída sobre a 0.4.2, na mesma linha.

### Adicionado

- Proveniência da aprovação. `task approve` passa a gravar quem registrou
  (`recordedBy`) e a base da aprovação (`approvalBasis`): `document` para
  `ledger:<caminho>` (conferido no ledger na hora), `delegation` para as
  referências de `tasks.delegationRefs`, e `conversation` para o resto. O
  `task list` e o `BOARD.md` marcam as aprovações declaradas. Aprovações
  antigas são classificadas pelo prefixo e aparecem como anteriores à
  proveniência.
- `tasks.delegationRefs` na configuração.

### Alterado

- **Quebra:** aprovação de base `conversation` exige `--approval-summary` (até
  280 caracteres) com a decisão do condutor. Sem ele, `task approve` falha.

### Compatibilidade

- Versões anteriores leem o ledger com os campos novos sem erro (o reducer
  antigo ignora campos que não conhece), mas não os mostram.

## [0.4.2] — 2026-09-24

Construída sobre a 0.4.1, na mesma linha.

### Corrigido

- A CLI saía com `process.exit` logo depois de escrever, e em pipe o Node
  escreve de forma assíncrona: `task list --json | …` entregava só os
  primeiros 64 KB e virava JSON inválido. Agora a saída espera `stdout` e
  `stderr` confirmarem a escrita; um leitor que fecha cedo (`| head`) não
  prende o processo, e os códigos de saída não mudam.

## [0.4.1] — 2026-09-24

Construída sobre a 0.4.0. Não inclui o que a `main` acumulou depois da 0.4.0
e ainda não foi publicado (candidato recuperável antes de `ready`, integração
equivalente, isolamento do cache do ledger).

### Adicionado

- `task reject <proposal-id> --reason <motivo> --rejection-ref <ref>`: a recusa
  de uma proposta, registrada como `proposal_rejected` com autor, referência,
  motivo e data. A inclusão recusada leva o rascunho ao estado `rejected`, que
  sai dos rascunhos e entra no histórico; remoção e reordenação recusadas
  deixam a fila intacta. `task list`, a projeção e o `BOARD.md` ganham a seção
  de recusas.

### Compatibilidade

- Versões anteriores falham ao ler um ledger com `proposal_rejected` (evento
  desconhecido). Atualize todos os consumidores antes da primeira recusa.

## [0.4.0] — não publicada

### Adicionado

- Fila única derivada de ledger Git append-only, com estados `draft`,
  `approved`, `active`, `ready`, `done` e `removed`.
- Propostas de inclusão, remoção e reordenação em duas etapas; aprovação exige
  referência estável e `task propose` não muda a fila.
- Seleção por dependências, claim concorrente com um único vencedor e saída
  humana/JSON gerada pelo mesmo reducer.
- Resultado atrasado preservado como candidato alternativo, associado ao claim
  anterior e ao merge-base calculado.
- Impedimentos registráveis sem alteração silenciosa da posição da tarefa.
- Medição apenas em `task next`, cache local de 15 minutos e valores
  indisponíveis representados como `unknown`.
- Checkpoint AES-256-GCM quando qualquer recurso conhecido chega a 20% ou menos,
  com teto de 25 MiB, recusa de credenciais e restauração em worktree isolada.
- Origem imutável com data e identidade estruturada do agente, idade calculada
  na leitura, data de entrada na fila e autoria da implementação vencedora.

### Alterado

- Claims usam `{ type, id }` em vez de responsável textual. Flags explícitas,
  ambiente padrão e `CODEX_THREAD_ID` resolvem a identidade sem prosa manual.
- A projeção do quadro de tarefas passa à versão 2.

### Segurança

- Chave fora do ledger; chave errada, adulteração, credenciais e artefatos acima
  do teto são recusados.

## [0.3.2] — 2026-09-08

### Adicionado

- `docs/context.md` — como escrever o arquivo de contexto do projeto
  (`AGENTS.md` e equivalentes) para carregar só o que não é dedutível do código,
  com a evidência que sustenta o corte e o método para não perder guardrail.
- `docs/AGENTS.example.md` — um modelo para copiar e adaptar, no formato que
  este handoff pressupõe, mais a tabela do que cortar primeiro.

Nenhuma mudança de código. A CLI não escreve nem edita o `AGENTS.md` do seu
projeto: os dois documentos são orientação, e os sete comandos funcionam igual
sem eles.

## [0.3.1] — 2026-09-08

### Alterado

- README reescrito em formato de referência técnica: "o que faz" em uma frase,
  o problema em tabela, e comandos, detectores, configuração e travas em tabelas
  e blocos de código. A versão anterior contava as motivações como narrativa.
  Nenhuma mudança de código — só documentação.

## [0.3.0] — 2026-09-08

A abertura da sessão passa a medir o estado, em vez de só imprimir o retrato.

### Adicionado

- **`start`, o sétimo comando.** Mede antes de você acreditar: trabalho aberto
  no remoto, relação do commit do retrato com a linha publicada, travas
  apagadas, estado publicado. Dá um veredito e **só então** chama o `brief` —
  nessa ordem, porque o retrato é a fonte mais fraca. Sai 1 quando bloqueado.
  Nada é escrito; tudo que toca a rede tem teto de tempo.
- **Cinco detectores, três bloqueantes** (`queue_hidden`, `snapshot_stale`,
  `constraint_dropped`) e dois informativos (`production_unverified`,
  `remote_ahead`). A regra pura vive em `src/opening.mjs`, sem E/S.
- **`.agents/constraints.yaml`** — as travas que não pertencem a nenhum retrato.
  Acrescentar é livre; remover exige mover o id para `retired` com o motivo.
  O `init` passa a criar o arquivo.
- **`gitFacts`**: `remoteHeads`, `fileHistoryShas`, `fileAtCommit`,
  `countCommitsBetween` e `snapshotRelation` (que mede as **duas** direções).
- `files.constraints` e `start.constraintsHistoryLimit` na configuração;
  `.agents/constraints.yaml` entra na classe `state` por padrão.

### Corrigido

- As leituras de Git que tocam a rede ganharam teto de tempo com `SIGKILL`. Sem
  ele, um remoto que aceita a conexão e não responde pendurava o processo —
  inclusive no `audit`, que já tinha esse buraco.
- `--recorded-at` passa a aparecer no `--help`. Era funcional e nunca esteve
  documentado.
- README e `docs/adoption.md` mandavam instalar `#v0.1.0` desde que a v0.1.0
  saiu.

### Notas

- Um retrato **à frente** do publicado (trabalho local ainda não pushado) não
  bloqueia; só a divergência de verdade bloqueia. Medir uma direção só foi o
  primeiro erro desta regra, e ele apareceu na primeira abertura real.
- Um projeto **sem retrato ainda** também não bloqueia — quem acabou de rodar
  `init` não pode ser reprovado pela ferramenta que está adotando.
- O formato do retrato **não mudou**: continua `version: 3`.

## [0.2.0] — 2026-09-08

### Corrigido

- O cruzamento `run_completed.commit` × retrato aceita **ancestralidade**, e não
  só igualdade. `new` grava o HEAD do momento e `finalize` é idempotente, então
  qualquer commit feito depois de gravar reprovava um retrato honesto. A saída
  praticada era inventar um `run_id` com sufixo. `mainContains` continua
  guardando a honestidade sobre `merged_main`.

## [0.1.3] — 2026-09-01

### Alterado — **quebra compatibilidade**

- `references/` virou `docs/`, e o `SKILL.md` saiu do repositório e da lista
  `files`. A skill não era carregável por nenhum agente: só existia dentro do
  pacote instalado, e nenhum agente descobre skills nesse caminho.
- **Se você linkava `node_modules/vibecora-agent-handoff/references/*`, esses
  caminhos deixaram de existir.** Foi o que aconteceu com o projeto de origem, e
  ninguém percebeu por semanas.

## [0.1.2] — 2026-08-31

### Adicionado

- `new --extra-class <c>` e `classify.recordAlsoTouches`, para o caso em que um
  passo posterior do fechamento toca arquivos que o `new` ainda não viu.

## [0.1.1] — 2026-08-31

### Corrigido

- Ancestralidade bidirecional no `audit`: retrato e deploy que diferem só por
  commits sem runtime deixam de ser reportados como divergência.
- `--help` sai 0. Comando desconhecido continua saindo 1.
- `audit.releaseBaseUrl` aceita valor literal na config, além da variável de
  ambiente.

## [0.1.0] — 2026-08-31

Primeira versão. Contrato de handoff v3 extraído para ferramenta pública: CLI
com seis comandos, schema versionado, verificação offline, reconciliação
conectada, adaptador de plataforma e verificador de termos proibidos.
