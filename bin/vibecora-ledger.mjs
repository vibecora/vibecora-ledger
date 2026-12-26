#!/usr/bin/env node
import process from 'node:process';

import { loadConfig } from '../src/config.mjs';

const COMMANDS = {
  init: () => import('../src/commands/init.mjs'),
  start: () => import('../src/commands/start.mjs'),
  new: () => import('../src/commands/new.mjs'),
  brief: () => import('../src/commands/brief.mjs'),
  check: () => import('../src/commands/check.mjs'),
  finalize: () => import('../src/commands/finalize.mjs'),
  audit: () => import('../src/commands/audit.mjs'),
  task: () => import('../src/commands/task.mjs'),
};

const USAGE = `vibecora-ledger <comando> [opções]

  init       cria config, travas e o ledger local (não sobrescreve)
             [--project <nome>] [--ledger <caminho|url>] [--conductor <quem>]
             --snapshot: sem ledger, com o retrato em arquivo da 0.7
  start      mede o estado ANTES de a sessão começar; sai 1 se bloqueado,
             e mostra a fila (--task-id: e a tarefa pedida); nada é escrito
  new        regenera o retrato inteiro a partir do Git + entrada (offline)
             --extra-class <c>   classe extra que passos posteriores do fluxo
                                 (ex.: roadmap-sync) vão tocar; repetível
  brief      --task-id <id>: onde a tarefa parou, lido do ledger (--json)
             sem --task-id: visão compacta do retrato, offline
  check      valida o retrato; sem retrato, valida as travas (offline)
  finalize   acrescenta um único run_completed (idempotente, offline)
  audit      reconcilia GitHub, /api/release e a plataforma (rede, só leitura)
  task       fila compartilhada: list|revise|propose|approve|reject|next|claim|arm|resume|finish|recover|block|unblock

Opções gerais:
  --json            saída em JSON (start, brief, check, finalize, task)
  --config <path>   caminho do arquivo de config (default .agents/handoff.config.json)
  --result <r>      finalize: result do run_completed (success|failed|partial|unknown)
  --recorded-at <iso>  new: recorded_at explícito (default: agora, em UTC)
  --agent-type <tipo> --agent-id <id>  identidade para ações de tarefa
  --waiting conductor  task list: só o que espera decisão ou ação do condutor
  --code <CÓDIGO>   task block: CONDUCTOR|DEPENDENCY|ENVIRONMENT|EXTERNAL|DEFERRED|RELEASED
                    (RELEASED devolve a tarefa para outro agente assumir)
  --note <arquivo|->  task arm|block|finish: nota de passagem em JSON
                    (next, done, tests, decisions, discarded, risks, model)
  --without-checkpoint  task claim: assume tarefa parada sem restaurar a cópia salva
  --kind editorial|scope  task revise: obrigatório ao mudar objetivo ou aceite
                    de tarefa aprovada; scope exige --approval-ref
  --integrated --integrated-commit <SHA> --integration-evidence <ref>
                    task finish: verifica patch equivalente integrado
  --integration-main-ref <ref>  main explícito: refs/heads/main ou refs/remotes/origin/main
  -h, --help
`;

const ID_FLAGS = new Set(['--task-id', '--claim']);

function parseArgs(argv) {
  const args = { _: [], json: false, extraClass: [], dependsOn: [] };
  const valueFlags = new Map([
    ['--config', 'config'],
    ['--project', 'project'],
    ['--ledger', 'ledger'],
    ['--conductor', 'conductor'],
    ['--result', 'result'],
    ['--recorded-at', 'recordedAt'],
    ['--kind', 'kind'],
    ['--proposal-id', 'proposalId'],
    ['--task-id', 'taskId'],
    ['--title', 'title'],
    ['--objective', 'objective'],
    ['--done-when', 'doneWhen'],
    ['--suggested-rank', 'suggestedRank'],
    ['--roadmap-ref', 'roadmapRef'],
    ['--reason', 'reason'],
    ['--code', 'code'],
    ['--note', 'note'],
    ['--waiting', 'waiting'],
    ['--consequence', 'consequence'],
    ['--approval-ref', 'approvalRef'],
    ['--approval-summary', 'approvalSummary'],
    ['--rejection-ref', 'rejectionRef'],
    ['--owner', 'owner'],
    ['--agent-type', 'agentType'],
    ['--agent-id', 'agentId'],
    ['--claim-epoch', 'claimEpoch'],
    ['--quota-remaining', 'quotaRemaining'],
    ['--context-remaining', 'contextRemaining'],
    ['--measured-at', 'measuredAt'],
    ['--measurement-source', 'measurementSource'],
    ['--claim', 'claim'],
    ['--destination', 'destination'],
    ['--candidate-repository', 'candidateRepository'],
    ['--integrated-commit', 'integratedCommit'],
    ['--integration-evidence', 'integrationEvidence'],
    ['--integration-main-ref', 'integrationMainRef'],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--snapshot') args.snapshot = true;
    else if (a === '--integrated') args.integrated = true;
    else if (a === '--without-checkpoint') args.withoutCheckpoint = true;
    else if (a === '-h' || a === '--help') args.help = true;
    else if (a === '--extra-class') args.extraClass.push(argv[++i]);
    else if (a === '--depends-on') args.dependsOn.push(argv[++i]);
    // Id não começa com hífen: a opção seguinte não é o valor que faltou.
    else if (ID_FLAGS.has(a) && argv[i + 1]?.startsWith('-')) args[valueFlags.get(a)] = '';
    else if (valueFlags.has(a)) args[valueFlags.get(a)] = argv[++i];
    else args._.push(a);
  }
  return args;
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  const args = parseArgs(rest);

  const askedForHelp = !cmd || cmd === '-h' || cmd === '--help' || args.help;
  const unknownCmd = cmd && !askedForHelp && !COMMANDS[cmd];
  if (askedForHelp || unknownCmd) {
    (unknownCmd ? console.error : console.log)(USAGE);
    return unknownCmd ? 1 : 0;
  }

  const cwd = process.cwd();
  let configInfo;
  try {
    configInfo = loadConfig(cwd, args.config);
  } catch (e) {
    console.error(String(e.message));
    return 2;
  }

  const mod = await COMMANDS[cmd]();
  const code = await mod.run(args, {
    cwd,
    config: configInfo.config,
    configInfo,
  });
  return typeof code === 'number' ? code : 0;
}

// Em pipe, stdout e stderr são assíncronos no Node: `process.exit` direto
// mata o processo com o buffer ainda por esvaziar, e quem lê `task list
// --json | …` recebia os primeiros 64 KB. Sair só depois de os dois streams
// confirmarem a escrita; um leitor que já fechou (EPIPE, `| head`) não prende
// a saída.
function exitAfterFlush(code) {
  let pending = 2;
  const done = () => {
    pending -= 1;
    if (pending === 0) process.exit(code);
  };
  for (const stream of [process.stdout, process.stderr]) {
    stream.once('error', () => process.exit(code));
    stream.write('', done);
  }
}

main().then(
  (code) => exitAfterFlush(code),
  (err) => {
    console.error(err?.stack || String(err));
    exitAfterFlush(2);
  },
);
