# vibecora-ledger

[![CI](https://github.com/vibecora/vibecora-ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/vibecora/vibecora-ledger/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-informational)
![Licença](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)

**O que faz:** guarda, num repositório Git que é seu, a fila de tarefas dos seus
agentes de código, o que você aprovou e onde cada trabalho parou. Outro agente
continua sem ter visto a conversa — Claude Code, Codex, Cursor, ou você.

CLI em Node, sem build, sem servidor, uma dependência de runtime.

> Até a 0.7 esta ferramenta se chamava `vibecora-agent-handoff`. O comando
> `vibecora-handoff` continua funcionando.

## O problema

| Falha | O que o ledger faz |
|---|---|
| O resumo escrito à mão envelhece e é lido como estado atual | Mede o Git na hora e separa medição de relato |
| Cada agente guarda a própria lista do que falta | Uma fila só; ela muda com a sua aprovação |
| A sessão acaba no meio e o trabalho some | A tarefa guarda a nota, a cópia recuperável e a diferença entre as duas |
| "Pronto" quer dizer coisas diferentes | `ready` é entregue; `done` exige prova no Git de que entrou na main |

## Como funciona

```
          eventos, só acréscimo (events.jsonl no ledger)
                            │
        ┌───────────────────┼───────────────────┐
      fila              passagem            histórico
   o que fazer       como continuar       o que aconteceu
   task list        brief --task-id       task list --json
```

As três visões são calculadas dos mesmos eventos. Ninguém edita a fila nem o
resumo. A precedência é **medição ao vivo > travas versionadas > relato**.

## Instalação

```bash
npm i -D github:vibecora/vibecora-ledger#v0.8.4
```

Node ≥ 20 e Git. `gh` é opcional: sem ele, PRs abertas não são lidas e a saída
diz isso. Distribuição por tag do GitHub, sem npm; atualizar é trocar a tag.

## Do zero à primeira passagem

```bash
npx vibecora-ledger init
git add .agents && git commit -m "adota o vibecora-ledger"
```

O `init` cria a configuração, o arquivo de travas e o ledger, em
`~/.local/share/vibecora-ledger/ledger.git`. Vários projetos podem usar o mesmo.
Para outro lugar, use `--ledger <caminho ou URL Git>`; numa URL, o repositório
já precisa ter a branch `main`.

**1. O agente propõe e você aprova.** Nada entra na fila sem isso.

```bash
npx vibecora-ledger task propose add --task-id corrigir-login --proposal-id p-login \
  --title "Corrigir login" --objective "Restaurar o login" --done-when "Login funciona no celular" \
  --suggested-rank 1 --reason "Falha reproduzida" --agent-type claude --agent-id ana
npx vibecora-ledger task approve p-login --approval-ref "conversa:2026-01-10" \
  --approval-summary "Pode corrigir" --agent-type claude --agent-id ana
```

**2. Um agente assume, trabalha e para no meio,** deixando a nota.

```bash
npx vibecora-ledger task claim --task-id corrigir-login --agent-type claude --agent-id ana
echo '{"next":"testar no celular","done":["corrigido no navegador"]}' |
  npx vibecora-ledger task block --task-id corrigir-login --code RELEASED \
  --claim-epoch 1 --agent-type claude --agent-id ana --note -
```

**3. Outro agente abre, vê onde parou e continua.**

```bash
npx vibecora-ledger start --task-id corrigir-login
npx vibecora-ledger task claim --task-id corrigir-login --agent-type codex --agent-id bia
```

**4. Entrega com prova.** Com a árvore limpa e um `origin` configurado:

```bash
npx vibecora-ledger task finish --task-id corrigir-login --claim-epoch 2 --agent-type codex --agent-id bia
# depois de integrar na main
npx vibecora-ledger task finish --task-id corrigir-login --integrated
```

`--agent-id` identifica a sessão. Pode vir de `VIBECORA_AGENT_TYPE` e
`VIBECORA_AGENT_ID`; no Codex, `CODEX_THREAD_ID` é detectado.

## Comandos

| Comando | Faz | Escreve |
|---|---|---|
| `init` | cria config, travas e o ledger local; não sobrescreve | projeto e ledger |
| `start` | mede o clone, dá o veredito e mostra a fila; sai 1 se bloqueado | — |
| `brief --task-id` | onde a tarefa parou e o que dá para fazer | — |
| `check` | confere as travas, offline; sai 1 se inconsistente | — |
| `audit` | compara com GitHub, release e plataforma; é relatório, sai 0 | — |
| `task list` | fila, bloqueios, rascunhos e histórico | — |
| `task list --waiting conductor` | só o que espera uma decisão sua | — |
| `task propose` / `approve` / `reject` | propõe mudança na fila; registra a sua decisão | ledger |
| `task next` / `claim` | assume a próxima, ou escolhe por id | ledger |
| `task arm` / `resume` | salva cópia cifrada do trabalho; restaura noutra worktree | ledger |
| `task block` / `unblock` | registra ou limpa o que impede, com código | ledger |
| `task revise` | muda título, objetivo ou aceite, com histórico | ledger |
| `task finish` | registra a entrega; com `--integrated`, a prova na main | ledger |

`--json` em todos os de leitura. Saída 2 é "não deu para rodar" ou recusa.
Contrato completo, códigos e nota de passagem em [`docs/tasks.md`](docs/tasks.md).

## Detectores da abertura

| Detector | Bloqueia | Dispara quando |
|---|---|---|
| `queue_hidden` | **sim** | há PR aberta, ou branch no remoto ausente do clone |
| `snapshot_stale` | **sim** | o commit do retrato divergiu da linha publicada (só com retrato) |
| `constraint_dropped` | **sim** | uma trava sumiu do arquivo sem ir para `retired` |
| `production_unverified` | não | o estado publicado não foi consultado |
| `remote_ahead` | não | o remoto está à frente do clone |

Três decisões de desenho, cada uma com teste simétrico e mutação:

- **`remote_ahead` não bloqueia.** Remoto à frente é o estado normal de quem não
  deu `pull`; um alarme que dispara sempre é contornado por reflexo.
- **Ancestralidade é bidirecional.** Retrato *à frente* do publicado é trabalho
  local não pushado, não divergência. Só `diverged` bloqueia; `null` (não medido)
  também não.
- **Retrato ausente informa; retrato sem commit bloqueia.** Projeto recém-adotado
  não é retrato quebrado.

**Regra de desligamento:** se um bloqueio atrapalhar duas vezes sem razão,
desligue-o e deixe só o relatório — não recalibre. Detector que vira ritual de
contorno não mede nada.

## Travas (`constraints.yaml`)

Decisões que valem além de uma tarefa. Versionadas no projeto, junto do código.

```yaml
version: 1
constraints:
  - id: polaridade-invertida        # kebab-case, único
    resumo: >                       # o que é
      O contraste invertido nesta tela é intencional.
    porque: >                       # por que não é bug
      Medido contra as referências e escolhido assim mesmo.
    fonte: "ADR 0007"               # onde verificar
retired: []                         # { id, motivo, em } — remover exige passar por aqui
```

Acrescentar é livre. Remover sem aposentar bloqueia a próxima abertura.
Tarefa não entra aqui: ela vive na fila.

**Commite o `constraints.yaml`.** O detector compara o arquivo com os ids que já
existiram no histórico Git dele; sem commit, fica inerte.

## Configuração

`.agents/handoff.config.json`, mesclada em profundidade sobre os defaults;
**listas substituem**. O que o `init` grava:

```json
{
  "version": 3,
  "files": { "handoff": null },
  "tasks": {
    "enabled": true,
    "revisionsEnabled": true,
    "project": "loja",
    "ledger": "~/.local/share/vibecora-ledger/ledger.git",
    "branch": "main",
    "conductor": "Ana"
  }
}
```

- `tasks.ledger` expande `~/` no momento da leitura, e `VIBECORA_LEDGER` sobrescreve o
  valor configurado naquela máquina ou sessão. A partir da 0.8.4, um caminho
  relativo em qualquer dos dois parte do diretório em que você executa a CLI.
  Se houver agentes em diretórios distintos, use o mesmo caminho absoluto.
  [Como voltar a uma versão anterior](docs/adoption.md#voltar-a-uma-versão-anterior).
- `conductor` é quem aprova. A CLI registra a decisão; não prova quem a tomou.
- `git.mainRef`, se a sua branch principal não é `main`.
- `audit.releaseBaseUrl`, a base de `GET /api/release`.

### Consultas externas na abertura

`start.externalSources` controla somente as consultas de PRs (`gh`) e de
`/api/release` na abertura:

| Valor | Comportamento |
|---|---|
| `auto` (padrão) | consulta com `origin` de rede; dispensa com caminho local, `file://` ou sem `origin` |
| `always` | habilita as consultas mesmo com `origin` local ou ausente |
| `never` | dispensa as consultas, inclusive com `origin` de rede |

```json
{ "start": { "externalSources": "auto" } }
```

O relatório informa a política e se as consultas foram habilitadas. Uma fonte
habilitada ainda pode estar indisponível; `external_read` não comprova que a
Produção foi verificada. A medição do `origin` continua ativa em todos os modos:
`never` não torna offline um `origin` de rede. `audit` é uma operação explícita
separada e não muda com esta configuração.

### Cópia vendorizada rastreável

Para incorporar a ferramenta sem depender de rede na instalação, copie os
arquivos distribuídos de uma tag/commit revisado, sem alterações locais. Guarde
fora da pasta copiada a URL, versão, commit de origem, lista de arquivos e seus
hashes. Confira esses hashes no gate do consumidor e rode os testes da ferramenta
e da integração antes de atualizar. Mudanças genéricas devem voltar ao projeto
público e resultar numa versão nova; não mantenha implementações diferentes com
o mesmo número de versão.

## Limites

- **O ledger não autoriza deploy nem publicação.** Isso fica no seu projeto.
- **A CLI não inventa medição.** Cota e contexto que o host não informa ficam
  `unknown`.
- **Nada verifica a qualidade da nota.** O mecanismo protege o que é verificável:
  commits, branches, ids, ancestralidade.
- **O `audit` assume a plataforma Quave One** e um `GET /api/release`. Em outra,
  a fonte sai como indisponível.
- Sem npm, tudo em português, sem promessa de suporte.

## Proteção de informação

`npm run check:forbidden` varre arquivos **e histórico de commits** contra a
lista em `HANDOFF_FORBIDDEN_TERMS` (não versionada). Serve a quem **extrai** uma
ferramenta de um projeto privado — nome, domínio, identificadores de ambiente de
produtos ainda não lançados. Sem a variável definida, ele não protege nada e diz
isso.

## Documentação

| Arquivo | Para quê |
|---|---|
| [`docs/tasks.md`](docs/tasks.md) | fila, aprovação, nota de passagem, cópia e integração |
| [`docs/adoption.md`](docs/adoption.md) | adotar num projeto ou vir da 0.7 |
| [`docs/diagnostics.md`](docs/diagnostics.md) | um comando reprovou e você quer saber por quê |
| [`docs/context.md`](docs/context.md) | enxugar o `AGENTS.md` do seu projeto, e a evidência disso |
| [`docs/AGENTS.example.md`](docs/AGENTS.example.md) | um modelo de `AGENTS.md` para copiar |
| [`docs/schema.md`](docs/schema.md) | contrato do retrato em arquivo, para quem ainda o usa |
| [`docs/quave-one.md`](docs/quave-one.md) | o adaptador de plataforma do `audit` |
| [`CHANGELOG.md`](CHANGELOG.md) | o que mudou entre as tags |

## Testes

```bash
npm test
```

`node --test` puro, zero devDependencies. Os testes de comando rodam a CLI de
verdade contra repositórios Git temporários, sem tocar a rede.

## Licença

[MIT](LICENSE). Construído por um vibecoder para manter consistência entre
agentes diferentes; publicado porque pode servir a mais alguém.

---

Feito com erva-mate por Vibecora.
