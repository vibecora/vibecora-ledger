import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_CONFIG, expandHomePath, portableLocalPath, usesSnapshot } from '../config.mjs';
import { defaultLedgerPath, ensureLocalLedger, hasQueue } from '../tasks/setup.mjs';
import { isLocalGitRemoteUrl } from './start.mjs';

const INPUT_TEMPLATE = `# Entrada do handoff v3. O agente edita SÓ este arquivo com a narrativa do
# fechamento; \`vibecora-ledger new\` deriva o resto do Git (recorded_at,
# branch, code.commit, code.state, change_class) e sobrescreve o retrato inteiro.
# NUNCA edite o handoff.yaml à mão.

run_id: "exemplo-2026-01-01-agente"
task_class: "exemplo"
operation: "implement" # analyze|diagnose|implement|review|test|refactor|document|other

agent_runtime:
  agent: "Agente"
  model: "modelo"
  environment: "local"

delivery:
  task: >
    Uma frase: o que esta sessão entregou.
  completed:
    - "Item concluído e verificado."

# code_state é inferido do Git quando omitido:
# code_state: "local_commit" # working_tree|local_commit|pushed_branch|merged_main

release_intent: "not_requested" # not_requested|requested|authorized

tests:
  ran:
    - "npm test"
  result: "pass" # pass|fail|partial|not_run

roadmap:
  status: "not_applicable" # updated|not_applicable
  reason: "Sem mudança de produto." # obrigatório se not_applicable
  # sections: ["Seção alterada"]   # obrigatório se updated

decisions: []
risks: []
assumptions: []
remaining: []

context:
  - claim: "Afirmação factual sobre o estado."
    basis: "verified" # verified|observed|assumed|unknown
    evidence: "Como sei disso."

# change_class extra a unir ao derivado do diff (raro):
# change_class: [process]
`;

const CONSTRAINTS_TEMPLATE = `# Travas: decisões que valem além de uma tarefa.
#
# A tarefa encerra e a nota dela sai de vista. Uma decisão cara que more só ali
# some junto. Aqui ela fica fora do ciclo. Acrescentar é livre; REMOVER exige mover o id
# para \`retired\` com o motivo. O \`vibecora-ledger start\` compara os ids daqui
# com os que já existiram no histórico Git DESTE arquivo e bloqueia a abertura
# quando um sumiu sem aposentadoria.
#
# COMMITE ESTE ARQUIVO. Enquanto ele não estiver no histórico, não há com o que
# comparar e o detector fica inerte.
#
# O que entra: decisão medida que um agente futuro tentaria "consertar", peça
# que parece morta e não está, dívida com dono e sem prazo.
# O que NÃO entra: tarefa. Tarefa vive na fila e termina quando é feita.

version: 1

constraints: []
# Exemplo do formato:
#   - id: polaridade-invertida        # slug kebab-case, único
#     resumo: >                       # o que é, dito na polaridade correta
#       O contraste invertido nesta tela é intencional.
#     porque: >                       # por que NÃO é bug — é isto que faz a
#       Foi medido contra a referência e escolhido assim   # trava sobreviver a
#       mesmo assim.                                       # quem discordar dela
#     fonte: "ADR 0007"               # onde verificar

# Travas removidas de propósito. Mover para cá é o que distingue uma decisão de
# um apagamento — e é o que o detector \`constraint_dropped\` procura.
retired: []
#   - id: polaridade-invertida
#     motivo: "a referência mudou; a inversão deixou de fazer sentido"
#     em: 2026-01-01
`;

function gitUserName(cwd) {
  try {
    return execFileSync('git', ['config', 'user.name'], { cwd, encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

// Só o que difere do padrão: a config completa envelhece no repositório alheio.
function ledgerConfig(args, cwd) {
  const project = args.project ?? path.basename(cwd).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '');
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(project)) {
    throw new Error(`Nome de projeto inválido: ${project || 'vazio'}. Informe --project.`);
  }
  const given = args.ledger ?? defaultLedgerPath();
  if (!given) throw new Error('--ledger veio sem valor.');
  const expanded = expandHomePath(given);
  const local = isLocalGitRemoteUrl(expanded) && !expanded.startsWith('file://');
  const resolved = local ? path.resolve(cwd, expanded) : expanded;
  const notes = [];
  if (local) {
    notes.push(`${ensureLocalLedger(resolved) ? 'criado' : 'mantido (já existe)'}: ${resolved}`);
    if (hasQueue(resolved, project)) notes.push(`atenção: o projeto "${project}" já tem fila nesse ledger; se não for este, use outro --project.`);
  }
  const ledger = local ? portableLocalPath(resolved) : resolved;
  return {
    notes,
    config: {
      version: 3,
      files: { handoff: null },
      tasks: { enabled: true, revisionsEnabled: true, project, ledger, branch: 'main', conductor: args.conductor ?? gitUserName(cwd) },
    },
  };
}

export function run(args, { cwd = process.cwd(), config, configInfo }) {
  const created = [];
  const skipped = [];
  const notes = [];
  const write = (file, content) => {
    if (fs.existsSync(file)) return skipped.push(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return created.push(file);
  };

  let effective = config;
  if (!configInfo.exists && !args.snapshot) {
    try {
      const setup = ledgerConfig(args, cwd);
      effective = { ...config, files: { ...config.files, ...setup.config.files } };
      notes.push(...setup.notes);
      write(configInfo.path, `${JSON.stringify(setup.config, null, 2)}\n`);
    } catch (error) {
      console.error(`init: ${error.message}`);
      return 2;
    }
  } else write(configInfo.path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);

  if (usesSnapshot(effective)) write(path.resolve(cwd, effective.files.input), INPUT_TEMPLATE);

  // Sem este arquivo no histórico, o detector `constraint_dropped` não tem com
  // o que comparar e fica inerte para sempre — um detector morto em silêncio é
  // pior que um ausente. Criá-lo vazio é o que torna o mecanismo descobrível.
  if (effective.files.constraints) write(path.resolve(cwd, effective.files.constraints), CONSTRAINTS_TEMPLATE);

  for (const note of notes) console.log(note);
  for (const f of created) console.log(`criado: ${f}`);
  for (const f of skipped) console.log(`mantido (já existe): ${f}`);
  return 0;
}
