# Adoção num projeto

Três caminhos: **começar do zero**, **vir da 0.7** ou **migrar de scripts próprios**.

## Instalação e primeiro uso

Estão no [README](../README.md#do-zero-à-primeira-passagem). O `init` cria, sem
sobrescrever:

| Arquivo | O quê | Versionar? |
|---|---|---|
| `.agents/handoff.config.json` | a configuração | **sim** |
| `.agents/constraints.yaml` | as travas | **sim, e é obrigatório** |
| o ledger | fila, decisões e notas de todos os projetos que o usam | é um repositório próprio; faça cópia de segurança |

O ledger guarda decisões e contexto de trabalho. Se for a um serviço de
hospedagem, use repositório privado.

## Vindo da 0.7 (`vibecora-agent-handoff`)

A 0.7 lê e preserva os campos que a 0.8 acrescenta aos eventos. Para a
configuração do caminho, consulte [como voltar a uma versão anterior](#voltar-a-uma-versão-anterior).
Atualize um projeto por vez.

1. Troque a tag para `v0.8.4`. Scripts que chamam `vibecora-handoff` continuam
   funcionando.
2. Quando quiser deixar o retrato, ponha `"handoff": null` em `files`, apague
   `.agents/handoff.yaml` e `.agents/handoff.input.yaml` e tire `new` e
   `finalize` do fluxo de fechamento. O passado continua no Git, e
   `performance.jsonl` pode ficar como arquivo histórico.
3. Troque a instrução de fechamento: a passagem é `--note` em `task finish`,
   `arm` ou `block`.
4. O que estava em `remaining` vira tarefa ou impedimento na fila.

O retrato em arquivo segue disponível na 0.8 (`init --snapshot`) e sai numa versão
futura.

## Voltar a uma versão anterior

A 0.8.4 mantém o formato dos eventos. Para voltar à 0.8.3 ou à 0.8.2,
preserve o destino da fila antes de trocar a tag.

1. Identifique o ledger em uso. Na 0.8.4, `VIBECORA_LEDGER` tem precedência
   sobre `tasks.ledger`. Anote o caminho absoluto ou a URL Git e confira uma
   tarefa conhecida com `task list --json`.
2. Use uma cópia local de `.agents/handoff.config.json` fora do controle de
   versão. Preencha `tasks.ledger` com esse caminho absoluto ou URL e remova
   `VIBECORA_LEDGER` da sessão de teste. A 0.8.2 ignora a variável e não
   expande `~/`. Na 0.8.3, um caminho relativo pode apontar para outra fila
   durante a escrita.
3. Com a versão anterior, rode `vibecora-ledger task list --config /caminho/config-local.json --json`.
   Verifique o projeto e a tarefa conhecida antes de escrever. Continue usando
   esse arquivo com `--config` em cada comando enquanto precisar da configuração
   local. Se a fila divergir, pare e confira o destino.

Se a configuração já aponta para o mesmo caminho absoluto ou URL e não depende
da variável, use o arquivo existente. A reversão dispensa editar eventos ou
restaurar o repositório do ledger.

## Configuração

A config é mesclada em profundidade sobre os defaults; **listas substituem**, não
se somam. O que a maioria dos projetos ajusta:

- `classify.rules` — o mapeamento caminho → classe. É o que mais varia entre
  projetos: os defaults assumem `src/`, `app/`, `lib/`, `client/`, `server/`,
  `public/`. Regras são **ordenadas**: a primeira que casar decide.
- `classify.unknownClass` — onde cai um caminho que nenhuma regra pegou.
- `git.mainRef` — se sua branch principal não é `main`.
- `files.*` — se você não quer os arquivos em `.agents/`.
- `audit.releaseBaseUrl` (ou `releaseBaseUrlEnv`) — a base de onde o `start` e o
  `audit` leem `GET /api/release`. Sem ela, os dois reportam o estado publicado
  como não consultado, o que **não** bloqueia.

**Se você mudar `files.*`, mude também `classify.rules`.** Os dois lados
precisam concordar: com `files` apontando para um lugar e as regras para outro,
os arquivos do handoff passam a ser classificados por `unknownClass` — em geral
`runtime` — e o `check` começa a reclamar de classe não declarada.

Três chaves são **declarativas**: nenhum comando as lê hoje. `files.friction`,
`files.roadmap` e `platform` existem para o projeto apontar seus arquivos e para
as regras de classificação ficarem coerentes.

## Os scripts no `package.json`

```json
"scripts": {
  "ledger:start": "vibecora-ledger start",
  "ledger:list": "vibecora-ledger task list",
  "ledger:check": "vibecora-ledger check"
}
```

## Escrevendo boas travas

Uma trava é uma decisão que um agente futuro tentaria "consertar". O formato tem
quatro campos, e o terceiro é o que faz ela sobreviver:

```yaml
constraints:
  - id: polaridade-invertida
    resumo: >
      O contraste invertido nesta tela é intencional.
    porque: >
      Foi medido contra as referências e escolhido assim mesmo.
    fonte: "ADR 0007"
```

`resumo` diz o que é. **`porque` diz por que não é bug** — sem ele, a trava não
resiste ao primeiro agente que discordar. `fonte` diz onde verificar.

**Diga na polaridade certa.** Uma trava escrita como "não está armado" vira, na
leitura seguinte, a afirmação de que algo está desarmado — mesmo que ela exista
justamente para dizer o contrário.

O que **não** entra: tarefa. Tarefa vive na fila e termina
quando é feita. Trava não morre; é aposentada:

```yaml
retired:
  - id: polaridade-invertida
    motivo: "as referências mudaram; a inversão deixou de fazer sentido"
    em: 2026-09-08
```

Apagar sem aposentar bloqueia a próxima abertura. É o ponto.

## O arquivo de contexto do projeto

O ledger cobre a abertura e o fechamento da sessão. O que o agente precisa
saber *durante* ela continua no arquivo de contexto do seu projeto —
`AGENTS.md`, `CLAUDE.md`, o equivalente do seu agente. Este pacote não escreve
nem edita esse arquivo: ele é seu.

O que muda ao adotar o ledger é **quanto** esse arquivo precisa carregar. O
estado do projeto sai dele (passa a ser medido pelo `start`), e as decisões que
não podem sumir saem também (vão para o `constraints.yaml`). Sobra a regra que
não se deduz de lugar nenhum — que é bem menos do que costuma estar ali.

- [`docs/context.md`](context.md) — por que enxugar, com a evidência que
  sustenta a decisão, e como cortar sem perder guardrail.
- [`docs/AGENTS.example.md`](AGENTS.example.md) — um modelo para copiar e
  adaptar.

Nada disso é obrigatório para usar a CLI. Os comandos funcionam igual com
um arquivo de contexto de mil linhas.

## Fica no seu projeto (não vem no núcleo)

- sincronização de ROADMAP e o formato de qualquer bloco gerado;
- deploy, smoke, rollback, gates de CI;
- classes de arquivo específicas do repositório (vão na config, não no núcleo).

O ledger não autoriza deploy, publicação nem qualquer ação externa.

## Migrando de scripts próprios

Não apague nada antes de comparar. Rode a abertura e a fila nos dois mecanismos,
para o mesmo estado do repositório, e passe uma tarefa real de um agente a outro
pelo ledger. **Só então** remova os scripts duplicados. Se algo divergir, corrija
na CLI e saia uma versão nova, em vez de remendar no seu projeto.
