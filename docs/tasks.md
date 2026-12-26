# Fila compartilhada e continuidade preventiva

O ledger Git privado é a fonte canônica das tarefas. `events.jsonl` é
append-only; `board.json` e `BOARD.md` são projeções geradas pelo reducer. O
roadmap pode ser referenciado por uma tarefa, mas não replica posição,
responsável nem estado.

## Fluxo

```bash
# leitura canônica, também disponível em --json
npx vibecora-ledger task list

# descoberta: cria rascunho e proposta, sem mudar a fila
npx vibecora-ledger task propose add \
  --task-id corrigir-login --title "Corrigir login" \
  --objective "Restaurar o login" --done-when "Fluxo verificado" \
  --suggested-rank 2 --reason "Falha reproduzida" \
  --agent-type codex --agent-id <instância>

# somente após aprovação explícita do condutor; quem registra se identifica
npx vibecora-ledger task approve <proposal-id> \
  --approval-ref "codex-thread:<referência-estável>" \
  --approval-summary "O que o condutor decidiu, em uma frase" \
  --agent-type codex --agent-id <instância>

# ou a recusa, com o motivo e onde o condutor a decidiu
npx vibecora-ledger task reject <proposal-id> \
  --reason "Duplica outra tarefa" \
  --rejection-ref "codex-thread:<referência-estável>"

# reivindica a primeira tarefa executável
npx vibecora-ledger task next --agent-type codex --agent-id <instância> \
  --quota-remaining 18 --context-remaining unknown
```

`task propose remove` exige `--consequence`. `task propose reorder` exige
`--suggested-rank`. Nenhuma das duas altera a fila antes de `task approve`.
Dependências são repetidas com `--depends-on`.

### Escolher por id e assumir tarefa parada

`task next` segue a ordem e recusa `--task-id`. Para escolher:

```bash
npx vibecora-ledger task claim --task-id <id> --reason "<por que antes da primeira>"
```

`--reason` só é exigido quando a tarefa não é a próxima executável; fica no
claim (`choice`) e a fila não muda.

`--task-id` ou `--claim` (de `resume`) vazio, só com espaços ou sem valor é
recusado com `ID_REQUIRED` em todos os comandos de tarefa; nunca vale como opção
ausente.

Uma tarefa ativa está **parada** quando não tem impedimento nem evento próprio
há `tasks.staleHours` (padrão 72). `task list` a marca (`stale` em `--json`).
Quem espera algo registra `task block`, e não conta como parado. Não há sinal
periódico: checkpoint, revisão e bloqueio já são atividade.

Tirar a tarefa de outro titular, por `claim` ou por `resume`, exige que ela
esteja parada, devolvida (`task block --code RELEASED`) ou `--approval-ref` (com `--approval-summary`, quando conversa).
O claim guarda `takeover`: base, titular e época anteriores, última atividade e
o material recebido:

| `material` | Situação |
|---|---|
| `checkpoint` | `task resume --claim <id>` restaurou a cópia |
| `none` | não havia cópia; o trabalho não publicado do anterior pode estar perdido |
| `discarded` | havia cópia e `--without-checkpoint` a dispensou |

`checkpointFrom` diz de que claim veio a cópia. `current: false` significa
trabalho de um titular anterior, sem o que o atual fez depois.

Recusas saem como `CÓDIGO: mensagem` e, com `--json`, em
`{"refused": {"code", "message"}}`. Decida pelo código; a lista fechada está em
`src/tasks/refusal.mjs`. Tudo isto são campos novos em eventos existentes:
leitores 0.6.0 continuam lendo.

### Revisar o texto vigente de uma tarefa

`task revise` altera apenas `--title`, `--objective` e/ou `--done-when`, com
`--task-id`, `--reason` e identidade obrigatórios. Campos omitidos permanecem.
Cada operação acrescenta `task_revised`; não edita eventos anteriores nem muda
ID, posição, estado, dependências, aprovação original, titular ou época de claim.
`task list --json` informa os textos atuais e `lastRevision` com antes/depois,
autoria e motivo. A listagem e BOARD exibem objetivo/aceite de tarefas revisadas.

```bash
npx vibecora-ledger task revise --task-id corrigir-login --kind editorial \
  --objective "Restaurar login preservando o retorno à página solicitada" \
  --reason "Esclarecer comportamento já autorizado" \
  --agent-type codex --agent-id <instância>
```

Em tarefa `approved` ou `active`, mudar objetivo ou aceite exige declarar o tipo:

| `--kind` | Quando | Exige |
|---|---|---|
| `editorial` | correção ou esclarecimento dentro do escopo autorizado | — |
| `scope` | muda o que foi autorizado | `--approval-ref` e, quando conversa, `--approval-summary` |

Rascunho e mudança só de título dispensam o tipo. Sem ele, ou sem a aprovação
exigida, a revisão é recusada e nada é gravado. O tipo é declarado por quem
revisa e aparece na listagem; a ferramenta não julga a semântica nem prova
autorização humana. Revisões anteriores à 0.7 aparecem como `sem tipo`. O campo
é aditivo: leitores 0.6.0 o ignoram.

Tarefa ativa só pode ser revisada pelo titular. `ready`, `done`, `removed` e
`rejected` preservam o aceite registrado: desdobramentos usam outra tarefa.
Atualizar dependências e reabrir tarefas não fazem parte deste comando.

**Compatibilidade:** `task_revised` exige leitores desta versão. Por padrão,
`tasks.revisionsEnabled` é `false`, e a escrita é recusada sem alterar o ledger.
Atualize todos os leitores (inclusive agentes em execução, CI e outros projetos
que compartilham o ledger) antes de ativar `tasks.revisionsEnabled: true` na
configuração dos escritores. Não basta atualizar só quem vai revisar. Desligar
a opção impede novas revisões, mas não remove eventos existentes; depois da
primeira revisão, leitores antigos continuam incompatíveis. Não ignore eventos
novos silenciosamente e não teste a migração no histórico compartilhado.

Use uma única especificação vigente no endereço que a tarefa já referencia.
Revise o texto diretamente; o Git conserva versões antigas. Evite cadeias de
“complementos” e tarefas duplicadas para corrigir redação. Enquanto houver leitor
antigo, consolide a especificação sem emitir revisões no ledger. Preserve o
trabalho ativo de outros agentes.

### Proveniência da aprovação

`task approve` grava `approvedBy: <condutor>` e a referência, como sempre, e
também **quem registrou** (`recordedBy`, a identidade do agente, quando
informada) e **em que a aprovação se apoia** (`approvalBasis`):

| Base | Referência | Exigência |
|---|---|---|
| `document` | `ledger:<caminho no ledger>` | o arquivo existe no ledger na hora do registro |
| `delegation` | uma referência listada em `tasks.delegationRefs` | — |
| `conversation` | qualquer outra (conversa, quiz, thread) | `--approval-summary` com a decisão do condutor, até 280 caracteres |

Só `document` é algo que o sucessor abre. As outras duas são **declaradas** por
quem registrou: o `task list` e o `BOARD.md` dizem isso na linha da tarefa
(`aprovação declarada (conversa; codex:abc12345)`). Nada disto prova que o
condutor aprovou; o que muda é que o texto autodeclarado deixa de se passar por
autenticação. Aprovações anteriores a este registro são classificadas pelo
prefixo da referência e aparecem como `registro anterior à proveniência`, sem
reescrever o histórico. A projeção do quadro (`boardProjection`) não muda.

`task reject` é a outra resposta à mesma proposta, e também só registra decisão
do condutor. Exige `--reason` e `--rejection-ref`; grava `proposal_rejected`
com autor, referência, motivo e data, sem apagar nada. A inclusão recusada leva
o rascunho a `rejected`, que sai dos rascunhos e aparece no histórico; recusar
remoção ou reordenação deixa a fila como estava. Proposta decidida, aprovada
ou recusada, não aceita outra decisão, e o id de uma tarefa recusada não volta
a ser proposto: uma nova tentativa usa id novo. `task list` mostra as recusas
em seção própria.

**Compatibilidade.** Um reducer anterior à 0.4.1 recusa evento desconhecido, e
um único `proposal_rejected` no ledger derruba a leitura da fila em todo clone
que ainda estiver numa versão anterior. Atualize os consumidores do ledger
antes da primeira recusa.

A identidade vem primeiro de `--agent-type/--agent-id`, depois de
`VIBECORA_AGENT_TYPE/VIBECORA_AGENT_ID`. No Codex, `CODEX_THREAD_ID` é detectado
automaticamente. Tipo e instância são obrigatórios para criar ou reivindicar.

Cada tarefa expõe a data e o agente de origem, `queuedAt` após aprovação,
claims estruturados e `implementedBy` quando chega a `ready`. `task list`
calcula a idade em dias completos a partir da origem, sem reordenar ou remover:
antiguidade só pode motivar uma proposta sujeita à aprovação normal.

Um impedimento factual é registrado com
`task block --task-id <id> --code <CÓDIGO> [--reason <complemento>]` e removido
com `task unblock`. O código é o que os agentes leem:

| `--code` | Significa |
|---|---|
| `CONDUCTOR` | espera decisão ou ação do condutor |
| `DEPENDENCY` | depende de outra tarefa |
| `ENVIRONMENT` | falta ambiente, acesso ou aparelho |
| `EXTERNAL` | espera um terceiro |
| `DEFERRED` | adiada por decisão do condutor; exige `--reason` e só volta com decisão nova |
| `RELEASED` | o titular devolve a tarefa ativa; outro agente assume sem aprovação |

`task list --waiting conductor` mostra só propostas pendentes e tarefas
`CONDUCTOR`; das adiadas, informa a contagem (`deferred` no JSON traz os ids).
Impedimento gravado antes da 0.7 não tem código e sai em `uncoded`;
repetir `task block` só com `--code` o classifica e conserva o texto.
`takeable`, em `task list --json`, traz as tarefas paradas ou devolvidas.

`RELEASED` é recusado (`IMPEDED`) enquanto houver outro impedimento, com ou sem
código: devolver não resolve a pendência. Trocar de titular, por `claim` ou
`resume`, também a conserva; só `task unblock` a encerra.

Isso não muda a posição da tarefa.

## Nota de passagem

O que o próximo agente precisa e o Git não diz vai junto do comando que já
muda a tarefa: `task arm`, `task block` ou `task finish`, com
`--note <arquivo.json>` ou `--note -` para ler da entrada padrão.

```json
{
  "next": "repetir o teste com o aparelho desligado",
  "done": ["alerta dispara no emulador"],
  "tests": [{ "command": "npm test", "result": "pass" }],
  "decisions": [{ "what": "usar o relógio do servidor", "why": "o do aparelho atrasa" }],
  "discarded": [{ "what": "atraso de rede", "why": "o ensaio local não reproduz" }],
  "risks": ["sem prova com a tela apagada"],
  "model": "nome-do-modelo"
}
```

Só `next` é obrigatório, e só em `arm` e `block`. `result` é `pass`, `fail` ou
`not_run`. A CLI acrescenta commit, branch e se a árvore estava limpa.

A nota é do titular na época vigente (`--claim-epoch`). Inválida, com campo
desconhecido, acima de 8 KiB ou com termo de `HANDOFF_FORBIDDEN_TERMS`, é
recusada (`NOTE_INVALID`) e nada é gravado, nem a mudança da tarefa. Para
corrigir uma nota, grave outra: valem todas, em ordem, e a última é a atual.

### Retomar

```bash
npx vibecora-ledger start                    # mede o clone e mostra a fila
npx vibecora-ledger brief --task-id <id>     # onde a tarefa parou (--json)
npx vibecora-ledger start --task-id <id>     # os dois, numa leitura só do ledger
```

`brief --task-id` não escreve nem assume. `situation` diz o que dá para fazer:

| `situation` | Significa |
|---|---|
| `EXECUTABLE` | aprovada e livre para assumir |
| `TAKEABLE` | parada ou devolvida; outro agente pode assumir |
| `IN_PROGRESS` | em execução pelo titular |
| `WAITING_CONDUCTOR`, `WAITING_DEPENDENCY`, `WAITING_ENVIRONMENT`, `WAITING_EXTERNAL` | espera o que o nome diz |
| `DEFERRED` | adiada pelo condutor |
| `BLOCKED` | impedimento antigo, sem código |
| `PROPOSED`, `READY`, `CLOSED` | sem aprovação; aguardando integração; encerrada |

`material.gap` compara a última nota com o que dá para recuperar: `NONE`;
`DIRTY_TREE`, quando havia mudança não salva depois da última cópia;
`COMMIT_MISSING`, quando o commit da nota não está neste clone; `UNKNOWN`.
`revisedAfterNote` avisa que o aceite mudou depois da nota.

Sem acesso ao ledger, `start` ainda mede o Git e as travas e diz `LEITURA PARCIAL`.

### Projeto sem retrato

Com `"files": { "handoff": null }` na configuração, a passagem mora só no ledger:
`new` e `finalize` deixam de se aplicar, `check` confere as travas, offline, e
`audit` compara o commit do clone com o publicado.

### O que a nota não é

É relato: não aprova, não desbloqueia nem conclui. O que depende do condutor é
`task block --code CONDUCTOR`; trabalho que sobrou é `task propose`. Nunca
escreva segredo.

## Estados

`draft` → `approved` → `active` → `ready` → `done`; `draft` → `rejected` quando a
inclusão é recusada. Uma remoção aprovada leva
a `removed` sem apagar o histórico. Bloqueio é derivado de dependências não
concluídas ou de impedimento registrado; não muda a prioridade.

## Recursos e checkpoint

A medição ocorre em `task next` e `task claim` e é reutilizada por até 15 minutos,
só pelo agente que a informou. Valores
devem vir de uma fonte confiável do host; o que não puder ser medido fica
`unknown`. Se qualquer recurso conhecido estiver em 20% ou menos, um checkpoint
cifrado é persistido no mesmo commit do claim, antes de a tarefa ser liberada.

`task arm --agent-type <tipo> --agent-id <id> --claim-epoch <n>` força um checkpoint da tarefa ativa. `task resume` mostra os casos
retomáveis; `task resume --claim <id> --agent-type <tipo> --agent-id <id>` restaura o estado em uma
worktree isolada e só então conclui a transferência no ledger. Claims
concorrentes usam push fast-forward: há um vencedor.

Os checkpoints usam AES-256-GCM e uma chave de 32 bytes em
`VIBE_CORA_TASK_KEY` ou, por padrão,
`~/.config/vibecora-agent-handoff/task-key`. A chave nunca pertence ao ledger; para criá-la,
`openssl rand -base64 32`. Sem chave, `arm` e `resume` não funcionam, e o resto sim.
Arquivos de credencial são recusados e o artefato cifrado não pode exceder
25 MiB.

## Fechamento

```bash
# árvore limpa; persiste HEAD no origin (ou --candidate-repository <repo>)
npx vibecora-ledger task finish --task-id <id> \
  --agent-type <tipo> --agent-id <id> --claim-epoch <n>

# depois de o commit candidato estar em main/origin/main
npx vibecora-ledger task finish --task-id <id> --integrated
```

`ready` significa concluída e verificada, aguardando integração. `done` exige
ancestralidade Git verificável, ou equivalência de patch explicitamente verificada.

### Integração por ancestralidade ou patch equivalente

O modo padrão `finish --integrated` exige que o próprio `candidateCommit` seja
ancestral do main escolhido. Nunca escolhe silenciosamente entre main local e
tracking refs divergentes: nesse caso informe, por exemplo,
`--integration-main-ref refs/heads/main` ou
`--integration-main-ref refs/remotes/origin/main`. O nome da branch vem de
`git.mainRef` (padrão `main`); somente essas refs completas da branch configurada
são aceitas, não SHA, tags ou expressões Git. A verificação é local: atualize
explicitamente o clone antes; o comando não faz fetch/push nem modifica main.

Para cherry-pick ou rebase que preservou o patch:

```bash
npx vibecora-ledger task finish --task-id <id> --integrated \
  --integrated-commit <SHA-completo-do-commit-integrado> \
  --integration-evidence 'review:referencia-da-revisao' \
  --integration-main-ref refs/remotes/origin/main
```

O commit integrado deve ser ancestral da ref escolhida, ter exatamente um pai e
diff não vazio. A comparação cobre a entrega inteira, isto é, todo commit do
candidato que a main não contém (`integration.coverage`):

| `kind` | O que foi provado |
|---|---|
| `single` | um commit, com patch equivalente |
| `squash` | o commit integrado reproduz o diff inteiro da entrega |
| `commits` | cada commit tem equivalente na main; informe o do último |

Faltando algum, a recusa é `INCOMPLETE_DELIVERY` e lista os commits. Merge dentro
da entrega só passa por squash ou por ancestralidade. Resolução que altere o
patch não é suportada. Vale também para candidatos antigos: a conta sai do Git.

Patch que entrou e foi revertido não conta. Para cada commit da entrega, vale o
que veio por último na ref escolhida, até a ponta: o patch ou o inverso dele. A
recusa é `INCOMPLETE_DELIVERY` e diz qual commit desfez qual. Reaplicado, volta a
contar. Limites: só reversão exata é reconhecida, de um commit ou do conjunto;
remoção parcial, reversão com ajustes ou dentro de um merge não aparece, nem a de
mudança só de espaços. Commit que a main já contém por ancestralidade não é
conferido, e o modo `ancestry` não faz esta checagem.
O comando calcula independentemente `git patch-id --stable` dos diffs binários
com hashes completos, sem external diff/textconv/renames, e exige igualdade.
Isso é equivalência segundo patch-id (que normaliza whitespace), não uma
afirmação de identidade de árvore ou de comportamento em outro contexto.
A evidência é referência de revisão, nunca substitui a prova Git.

O evento `task_done.integration` e a projeção histórica retêm candidato,
commit integrado, modo (`ancestry`/`patch-equivalent`), ref e tip verificados,
patch hash e evidência. Ancestralidade preserva suporte a merges/raiz/vazios:
nesses casos patchHash pode ser null. Eventos done antigos permanecem legados,
com integração null, sem inventar verificações históricas.

Com metadados recuperáveis, o clone deve ter um remote cuja URL de **fetch**
seja exatamente `candidate.repository`; URLs alternativas/aliases não são
assumidas equivalentes. Só tracking refs desses remotes são elegíveis.
Se salvou o candidato em repositório separado, use um clone desse repositório
ou configure explicitamente um remote correspondente e a main pretendida antes
de verificar. Uma URL apenas de push não autentica tracking refs. Tarefas ready
legadas ainda podem ser verificadas com objetos locais, sem fabricar metadados
de recuperação. Nenhum modo faz cherry-pick/merge/push ou escreve credenciais.

Antes de registrar `ready`, `finish` envia apenas
`refs/vibecora/candidates/<projeto>/<tarefa>/<SHA>` ao repositório candidato e
confirma o SHA remoto. Não usa force, não envia main nem tags. O destino
padrão é a URL de push de origin; `--candidate-repository` permite salvar em
outro repositório. A URL gravada não pode conter senha, token, query ou usuário
HTTPS; autentique por credential helper/SSH. Use um repositório privado com
retenção dessas refs.

Após perder o clone original, recupere e verifique o candidato sem alterar
árvore, branch, claim ou ledger:

```bash
npx vibecora-ledger task recover --task-id <id> \
  --candidate-repository <repo-salvo> --json
```

`recover` valida projeto, tarefa, URL, namespace e hash antes de buscar a ref.
Eventos antigos sem `candidate` continuam legíveis, mas não são recuperáveis
por este comando. Se o ledger conflitar depois do push, a ref pode ficar órfã;
repetir o mesmo `finish` reutiliza a ref sem sobrescrever.

Se um agente antigo terminar depois da transferência, ele informa seu
`--claim-epoch`; o resultado é preservado como candidato alternativo com o
merge-base calculado, sem substituir o responsável atual.

## Configuração

### Isolamento e ciclo de vida do ledger

Desde a 0.8.4, caminhos relativos em `tasks.ledger` e `VIBECORA_LEDGER` partem
do diretório onde o comando foi iniciado, inclusive com `--config`. A CLI fixa
o mesmo caminho absoluto para a leitura, a escrita e a identificação do cache.
URLs Git e endereços no formato `git@host:repo` são preservados.
Para versões anteriores, veja o [procedimento de reversão](adoption.md#voltar-a-uma-versão-anterior).

Escritas e ledgers remotos usam um clone temporário privado. `cacheDir` (ou o
caminho derivado de `VIBE_CORA_TASK_CACHE`) é somente um namespace: o clone fica
em um diretório irmão `<cacheDir>.operation-<sufixo aleatório>`, criado
atomicamente. Um cache antigo ou conteúdo do chamador nesse caminho não é
reutilizado, limpo ou sobrescrito. Isso evita também corridas durante o primeiro
clone. Comandos somente leitura em ledger local (`start`, `brief --task-id`,
`task list`, `task resume` sem `--claim` e `task recover`) leem `events.jsonl`
diretamente de um commit imutável via plumbing Git, sem clonar a árvore de
trabalho para `/tmp`.

A pequena cache de medições permanece separada por agente em
`<cacheDir>.measurements/<projeto>-<hash-do-agente>.json`, com substituição
atômica de cada amostra completa. Ela preserva a reutilização por quinze minutos,
mas não contém checkout, eventos nem checkpoints e não participa da transação Git.
Escritas concorrentes usam a última substituição concluída. Interrupção durante
uma escrita pode deixar um arquivo `.tmp`, removível manualmente quando não
houver comandos ativos; ele nunca é lido como amostra.

A revisão capturada não recebe fetch/reset durante a operação. Leituras,
checkpoint, redução e commit usam o mesmo snapshot; o push envia o SHA exato
do commit, sem force. Escritores concorrentes partindo da mesma revisão têm
no máximo um push aceito. Rejeição não gera confirmação de sucesso nem retry
automático. Uma falha de transporte pode ocorrer depois da aceitação remota:
o erro informa o SHA e é necessário consultar o ledger antes de repetir.

O CLI mantém o snapshot até concluir a operação e imprimir o resultado, e
o remove em `finally`, tanto em sucesso quanto em erro. `withLedger(config,
callback)` também aguarda callbacks assíncronos. Falha na remoção produz aviso
com o caminho, sem transformar um push confirmado em falha. A API de baixo
nível `syncLedger(config)` continua síncrona e retorna uma string, mas agora
sempre retorna um caminho privado novo: o chamador deve removê-lo ao terminar,
ou preferir `withLedger`. Não se deve compartilhar esse caminho entre operações.

Interrupções que impedem `finally` (inclusive SIGKILL, encerramento por sinal
ou queda do host) podem deixar clones órfãos. Não há lock, identificação por
PID, coleta automática nem reutilização desses diretórios; portanto um órfão
não bloqueia nem altera operações futuras e reutilização de PID é irrelevante.
Para limpeza manual, primeiro encerre os comandos que usam esse namespace e
remova apenas os diretórios `.operation-*` correspondentes. Não apague snapshots
de operações ativas. Um processo interrompido após o push também pode não ter
exibido confirmação: consulte o histórico remoto antes de tentar novamente.

```jsonc
{
  "tasks": {
    "enabled": true,
    "project": "meu-projeto",
    "ledger": "https://github.com/owner/estado-privado.git",
    "branch": "main",
    "conductor": "@usuario",
    "thresholdPercent": 20,
    "measurementCacheMinutes": 15,
    "staleHours": 72,
    "maxCheckpointBytes": 26214400
  }
}
```

O ledger precisa existir e ter a branch configurada. Caminhos locais com `~/`
são expandidos na leitura, e a variável de ambiente `VIBECORA_LEDGER` sobrescreve
`tasks.ledger` sem editar a configuração versionada. O CLI não inicia agentes,
não consulta recursos sem uma fonte exposta pelo host e não autoriza deploy,
merge ou publicação.

### Evidência histórica de integração

Registros históricos `version: 1`, `mode: reviewed-composition` e método
`reviewed-candidate-manifest-and-composed-file-review` são preservados em
`legacyIntegration`, marcados `legacy-unverified`. Não são provas verificadas
pelo contrato atual. O comando de conclusão continua exigindo a verificação
atual; não produz esse formato histórico. Eventos antigos não são reescritos.
