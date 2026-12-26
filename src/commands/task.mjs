import { revisionKind, taskRevision } from '../tasks/revision.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

import {
  captureCheckpoint,
  loadCheckpointKey,
  restoreCheckpoint,
} from '../tasks/checkpoint.mjs';
import {
  appendEventsAndPush,
  currentBoard,
  ledgerCacheDir,
  newEvent,
  readBoard,
  relativeCheckpointPath,
  withLedger,
} from '../tasks/ledger.mjs';
import { boardView, proposalImpact, taskBlockers, rejectionSummary, revisionSummary } from '../tasks/reducer.mjs';
import { IMPEDIMENTS, isReleased, waitingConductor } from '../tasks/impediment.mjs';
import { taskConfig } from '../config.mjs';
import { parseTerms } from '../forbiddenTerms.mjs';
import { parseNote } from '../tasks/note.mjs';
import { REFUSALS, TaskRefusal } from '../tasks/refusal.mjs';
import { checkpointOrigin, takeoverRecord } from '../tasks/takeover.mjs';
import { approvalNote, approvalProvenance } from '../tasks/approvalProvenance.mjs';
import { measurementFile, readMeasurement, resourceDecision } from '../tasks/measurements.mjs';
import { persistCandidate, recoverCandidate } from '../tasks/candidate.mjs';
import { verifyIntegration } from '../tasks/integration.mjs';
import {
  agentRef,
  resolveAgentIdentity,
  sameAgent,
  shortAgentRef,
} from '../tasks/agentIdentity.mjs';

const ACTIONS = new Set([
  'list',
  'revise',
  'propose',
  'approve',
  'reject',
  'next',
  'claim',
  'arm',
  'resume',
  'finish',
  'recover',
  'block',
  'unblock',
]);

function required(value, label) {
  if (value == null || value === '') throw new Error(`${label} é obrigatório.`);
  return value;
}

// Opção sem valor não é opção ausente: numa automação, a variável vazia faria a
// CLI escolher a tarefa no lugar de quem chamou.
function requireGivenIds(args) {
  for (const [key, flag] of [['taskId', '--task-id'], ['claim', '--claim']]) {
    if (Object.hasOwn(args, key) && !args[key]?.trim()) {
      throw new TaskRefusal('ID_REQUIRED', `${flag} veio sem valor; informe o id ou retire a opção.`);
    }
  }
}

// A identidade de quem registra uma aprovação, quando informada. Ausência não
// é erro aqui (o condutor pode rodar o comando), mas identidade pela metade
// continua sendo.
function optionalAgent(args, env = process.env) {
  const informada = [args.agentType, args.agentId, env.VIBECORA_AGENT_TYPE,
    env.VIBECORA_AGENT_ID, env.CODEX_THREAD_ID].some((v) => v != null && v !== '');
  return informada ? resolveAgentIdentity(args, env) : null;
}

function integer(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${label} precisa ser inteiro positivo.`);
  }
  return parsed;
}

function print(value, json) {
  if (json) console.log(JSON.stringify(value, null, 2));
  else console.log(value);
}

function originSummary(task) {
  if (!task.origin) return 'origem pendente';
  const age = task.ageDays == null ? 'idade desconhecida' : `${task.ageDays}d`;
  return `${task.origin.at.slice(0, 10)} · ${age} · ${shortAgentRef(task.origin.agent)}`;
}

function formatList(board, { now = new Date(), staleHours } = {}) {
  const view = boardView(board, { now, staleHours });
  const impediment = ({ blockers }) =>
    blockers.impediment && `${blockers.code ? `${blockers.code}: ` : ''}${blockers.impediment}`;
  const lines = [`TAREFAS — ${view.project}`, ''];
  lines.push('Fila aprovada:');
  if (view.priorities.length === 0) lines.push('  vazia');
  for (const task of view.priorities) {
    const blocker = task.blockers.blocked
      ? ` · bloqueada por ${[
          ...task.blockers.dependencies,
          impediment(task),
        ].filter(Boolean).join(', ')}`
      : '';
    const note = approvalNote(task.approval);
    lines.push(
      `  ${task.rank}. ${task.id} — ${task.title} [${task.status}] · origem ${originSummary(task)}${task.owner ? ` · atual ${shortAgentRef(task.owner)}` : ''}${task.stale ? ` · parada desde ${task.lastActivityAt.slice(0, 10)}` : ''}${note ? ` · ${note}` : ''}${blocker}`,
    );
  }
  for (const task of view.priorities.filter(task => task.lastRevision)) {
    lines.push(`  ${task.id}: objetivo vigente: ${task.objective}`, `  Conclusão: ${task.doneWhen}`, `  Última revisão: ${revisionSummary(task.lastRevision)}`);
  }
  lines.push(
    '',
    `Próxima executável: ${view.nextExecutable ? `${view.nextExecutable.id} — ${view.nextExecutable.title}` : 'nenhuma'}`,
    '',
    'Prioridades bloqueadas:',
  );
  if (view.blockedPriorities.length === 0) lines.push('  nenhuma');
  for (const task of view.blockedPriorities) {
    lines.push(
      `  ${task.rank}. ${task.id} — ${[
        ...task.blockers.dependencies.map((id) => `depende de ${id}`),
        impediment(task),
      ].filter(Boolean).join('; ')}`,
    );
  }
  if (view.takeable.length) {
    lines.push('', 'Podem ser assumidas (task resume --claim com cópia; task claim sem):');
    for (const { id, basis, checkpoint } of view.takeable) {
      lines.push(`  ${id} — ${basis === 'released' ? 'devolvida' : 'parada'}, ${checkpoint ? 'com' : 'sem'} cópia`);
    }
  }
  lines.push('', 'Mudanças sugeridas:');
  if (view.suggestedChanges.length === 0) lines.push('  sem mudança sugerida');
  for (const proposal of view.suggestedChanges) {
    const impact = proposal.impact;
    const movement =
      proposal.kind === 'remove'
        ? `remove da posição ${impact.currentRank}; promove ${impact.promoted.join(', ') || 'ninguém'}`
        : `posição sugerida ${impact.suggestedRank} (efetiva agora ${impact.effectiveRank}); desloca ${impact.displaced.join(', ') || 'ninguém'}`;
    lines.push(`  ${proposal.id}: ${proposal.kind} ${proposal.taskId} — ${movement}`);
  }
  lines.push(
    '',
    'Rascunhos aguardando aprovação:',
  );
  if (view.drafts.length === 0) lines.push('  nenhum');
  for (const task of view.drafts) {
    lines.push(`  ${task.id} — ${task.title} · posição sugerida ${task.suggestedRank} · origem ${originSummary(task)}`);
  }
  lines.push('', 'Histórico:');
  if (view.history.length === 0) lines.push('  vazio');
  for (const task of view.history) {
    lines.push(`  ${task.id} — ${task.title} [${task.status}] · origem ${originSummary(task)}${task.implementedBy ? ` · implementada por ${shortAgentRef(task.implementedBy)}` : ''}`);
  }
  lines.push('', 'Recusas:');
  if (view.rejectedProposals.length === 0) lines.push('  nenhuma');
  for (const proposal of view.rejectedProposals) {
    lines.push(`  ${proposal.id}: ${rejectionSummary(proposal)}`);
  }
  return lines.join('\n');
}

function formatWaiting({ proposals, tasks, deferred, uncoded }) {
  const lines = [`Esperam o condutor: ${proposals.length + tasks.length}`];
  for (const { id, kind, title } of proposals) lines.push(`  decidir ${id}: ${kind} — ${title}`);
  for (const { id, reason, since } of tasks) lines.push(`  ${id} (${since.slice(0, 10)}): ${reason}`);
  if (deferred.length) lines.push(`Adiadas: ${deferred.length}`);
  if (uncoded.length) lines.push(`Impedimento antigo sem código: ${uncoded.join(', ')}`);
  return lines.join('\n');
}

function append({ repo, tasks, events, files, message }) {
  return appendEventsAndPush({
    repo,
    project: tasks.project,
    events,
    files,
    message,
    branch: tasks.branch || 'main',
  });
}

function proposedTask(args) {
  const id = required(args.taskId, '--task-id');
  if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(id) || id.includes('..')) {
    throw new Error('--task-id precisa ser um identificador seguro e estável.');
  }
  return {
    id,
    title: required(args.title, '--title'),
    objective: required(args.objective, '--objective'),
    doneWhen: required(args.doneWhen, '--done-when'),
    dependencies: args.dependsOn || [],
    suggestedRank: integer(args.suggestedRank, '--suggested-rank'),
    roadmapRef: args.roadmapRef || null,
  };
}

function propose(args, repo, tasks) {
  const kind = args._[1] || args.kind;
  if (!['add', 'remove', 'reorder'].includes(kind)) {
    throw new Error('Use task propose add|remove|reorder.');
  }
  const board = currentBoard(repo, tasks.project);
  const proposalId = args.proposalId || `proposal-${Date.now()}`;
  let event;
  let proposal;

  if (kind === 'add') {
    const task = proposedTask(args);
    const agent = resolveAgentIdentity(args);
    proposal = {
      id: proposalId,
      kind,
      taskId: task.id,
      suggestedRank: task.suggestedRank,
      reason: required(args.reason, '--reason'),
    };
    event = newEvent('task_drafted', { agent, task, proposal });
  } else {
    proposal = {
      id: proposalId,
      kind,
      taskId: required(args.taskId, '--task-id'),
      reason: required(args.reason, '--reason'),
      ...(kind === 'remove'
        ? { consequence: required(args.consequence, '--consequence') }
        : { suggestedRank: integer(args.suggestedRank, '--suggested-rank') }),
    };
    event = newEvent('proposal_created', { proposal });
  }
  const impact = proposalImpact(board, proposal);
  append({
    repo,
    tasks,
    events: [event],
    message: `task: propõe ${kind} ${proposal.taskId}`,
  });
  return {
    proposalId,
    kind,
    taskId: proposal.taskId,
    impact,
    approvalRequired: true,
    ...(event.agent ? { origin: { at: event.at, agent: event.agent } } : {}),
    message: `Peça aprovação de ${tasks.conductor || 'quem conduz o projeto'} para ${proposalId}; a fila vigente não mudou.`,
  };
}

function approve(args, repo, tasks) {
  const proposalId = required(args._[1] || args.proposalId, 'proposal id');
  const board = currentBoard(repo, tasks.project);
  const proposal = board.proposals[proposalId];
  if (!proposal) throw new Error(`Proposta inexistente: ${proposalId}.`);
  const impact = proposalImpact(board, proposal);
  const approvalRef = required(args.approvalRef, '--approval-ref');
  // Quem registra, quando se sabe. Sem identidade a aprovação continua
  // possível, mas sai "registrante não identificado" — nunca como se fosse do
  // condutor.
  const event = newEvent('proposal_approved', {
    proposalId,
    approvedBy: required(tasks.conductor, 'tasks.conductor'),
    approvalRef,
    ...approvalProvenance({
      ref: approvalRef,
      summary: args.approvalSummary,
      recordedBy: optionalAgent(args),
      ledgerRoot: repo,
      delegationRefs: tasks.delegationRefs || [],
    }),
  });
  const next = append({
    repo,
    tasks,
    events: [event],
    message: `task: aprova ${proposal.kind} ${proposal.taskId}`,
  });
  return { proposalId, impact, board: boardView(next) };
}

// Registra a recusa do condutor, como `approve` registra o sim: o agente não
// recusa por conta própria, e a referência aponta onde a decisão foi tomada.
function reject(args, repo, tasks) {
  const proposalId = required(args._[1] || args.proposalId, 'proposal id');
  const board = currentBoard(repo, tasks.project);
  const proposal = board.proposals[proposalId];
  if (!proposal) throw new Error(`Proposta inexistente: ${proposalId}.`);
  if (proposal.status !== 'pending') {
    throw new Error(`A proposta ${proposalId} já foi decidida.`);
  }
  const event = newEvent('proposal_rejected', {
    proposalId,
    rejectedBy: required(tasks.conductor, 'tasks.conductor'),
    rejectionRef: required(args.rejectionRef, '--rejection-ref'),
    reason: required(args.reason, '--reason'),
  });
  const next = append({
    repo,
    tasks,
    events: [event],
    message: `task: recusa ${proposal.kind} ${proposal.taskId}`,
  });
  return { proposalId, rejection: next.proposals[proposalId].rejection, board: boardView(next) };
}

// Aprovação citada junto de outra operação (revisar, assumir).
function citedApproval(args, agent, repo, tasks) {
  if (!args.approvalRef) return null;
  return {
    ref: args.approvalRef,
    ...approvalProvenance({ ref: args.approvalRef, summary: args.approvalSummary,
      recordedBy: agent, ledgerRoot: repo, delegationRefs: tasks.delegationRefs || [] }),
  };
}

function revise(args, repo, tasks) {
  if (tasks.revisionsEnabled !== true) {
    throw new Error('Revisões desativadas: atualize todos os leitores do ledger antes de configurar tasks.revisionsEnabled=true.');
  }
  const taskId = required(args.taskId, '--task-id');
  const task = currentBoard(repo, tasks.project).tasks[taskId];
  const agent = resolveAgentIdentity(args);
  const patch = Object.fromEntries(['title', 'objective', 'doneWhen']
    .filter(key => args[key] !== undefined).map(key => [key, args[key]]));
  const reason = required(args.reason, '--reason');
  const { changes } = taskRevision(task, { patch, reason, agent });
  const kind = revisionKind(task, { changes, kind: args.kind, approvalRef: args.approvalRef });
  const approval = citedApproval(args, agent, repo, tasks);
  const event = newEvent('task_revised', { taskId, patch, reason, agent,
    ...(kind ? { kind } : {}),
    ...(approval ? { approval } : {}) });
  const next = append({ repo, tasks, events: [event], message: `task: revisa ${taskId}` });
  return { taskId, task: next.tasks[taskId] };
}

function checkpointTemp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vah-arm-'));
  return { root, file: path.join(root, 'checkpoint.enc') };
}

function makeCheckpoint({ cwd, tasks, task, epoch, claimEpoch, mainRef = 'main' }) {
  const temp = checkpointTemp();
  try {
    const key = loadCheckpointKey({
      keyEnv: tasks.keyEnv,
      keyFile: tasks.keyFile,
    });
    const checkpoint = captureCheckpoint({
      cwd,
      outputPath: temp.file,
      key,
      maxBytes: tasks.maxCheckpointBytes,
      mainRef,
    });
    const relativePath = relativeCheckpointPath(tasks.project, task.id, epoch);
    return {
      event: newEvent('checkpoint_armed', {
        taskId: task.id,
        checkpoint: {
          ...checkpoint,
          epoch,
          claimEpoch,
          path: relativePath,
        },
      }),
      file: { sourcePath: temp.file, relativePath },
      cleanup: () => fs.rmSync(temp.root, { recursive: true, force: true }),
    };
  } catch (error) {
    fs.rmSync(temp.root, { recursive: true, force: true });
    throw error;
  }
}

function nextTask(args, ctx, repo, tasks) {
  if (args.taskId) {
    throw new TaskRefusal('USE_CLAIM', 'next segue a ordem da fila; para escolher, use task claim --task-id.');
  }
  const task = boardView(currentBoard(repo, tasks.project)).nextExecutable;
  if (!task) throw new Error('Nenhuma tarefa aprovada e executável.');
  return claimTask(args, ctx, repo, tasks, task, resolveAgentIdentity(args));
}

// Escolha por id. Fora da ordem, o motivo fica no claim e a fila não muda.
function claimById(args, ctx, repo, tasks) {
  const taskId = required(args.taskId, '--task-id');
  const board = currentBoard(repo, tasks.project);
  const task = board.tasks[taskId];
  if (!task) throw new TaskRefusal('NOT_FOUND', `Tarefa inexistente: ${taskId}.`);
  const agent = resolveAgentIdentity(args);

  if (task.status === 'active') {
    if (sameAgent(task.owner, agent)) {
      throw new TaskRefusal('ALREADY_YOURS', `${taskId} já está com você, época ${task.claimEpoch}.`);
    }
    const takeover = takeoverRecord(task, {
      now: new Date(), staleHours: tasks.staleHours,
      approval: citedApproval(args, agent, repo, tasks),
      material: task.checkpoint ? 'discarded' : 'none',
    });
    if (task.checkpoint && !args.withoutCheckpoint) {
      throw new TaskRefusal('USE_RESUME',
        `${taskId} tem checkpoint: use task resume --claim ${taskId}, ou --without-checkpoint para descartá-lo.`);
    }
    return claimTask(args, ctx, repo, tasks, task, agent, { takeover });
  }

  if (task.status !== 'approved') {
    throw new TaskRefusal('NOT_CLAIMABLE', `${taskId} está em ${task.status}.`);
  }
  const { dependencies, impediment } = taskBlockers(board, task);
  if (dependencies.length) {
    throw new TaskRefusal('DEPENDENCY', `${taskId} depende de ${dependencies.join(', ')}.`);
  }
  if (impediment) throw new TaskRefusal('IMPEDED', `${taskId} está impedida: ${impediment}`);
  const first = boardView(board).nextExecutable;
  if (first.id === taskId) return claimTask(args, ctx, repo, tasks, task, agent);
  if (!args.reason) {
    throw new TaskRefusal('REASON_REQUIRED', `${first.id} vem antes na fila; diga em --reason por que ${taskId}.`);
  }
  return claimTask(args, ctx, repo, tasks, task, agent, {
    choice: { reason: args.reason, ahead: first.id },
  });
}

// Assumir a tarefa devolvida encerra a devolução.
function reclaimEvents(task, agent) {
  return isReleased(task) ? [newEvent('task_impediment_cleared', { taskId: task.id, agent })] : [];
}

function claimTask(args, ctx, repo, tasks, task, agent, record = {}) {
  const measurement = readMeasurement({
    args,
    cacheFile: path.join(`${ledgerCacheDir(tasks)}.measurements`, measurementFile(tasks.project, agent)),
    cacheMinutes: tasks.measurementCacheMinutes,
  });
  const decision = resourceDecision(measurement, tasks.thresholdPercent);
  const claimEpoch = task.claimEpoch + 1;
  const events = reclaimEvents(task, agent);
  const files = [];
  let armed = null;
  if (decision.arm) {
    const epoch = Math.max(claimEpoch, (task.checkpoint?.epoch || 0) + 1);
    armed = makeCheckpoint({ cwd: ctx.cwd, tasks, task, epoch, claimEpoch, mainRef: ctx.config?.git?.mainRef || 'main' });
    events.push(armed.event);
    files.push(armed.file);
  }
  events.push(
    newEvent('task_claimed', {
      taskId: task.id,
      agent,
      claimEpoch,
      measurement: { ...measurement, decision },
      ...record,
    }),
  );
  let board;
  try {
    board = append({
      repo,
      tasks,
      events,
      files,
      message: `task: reivindica ${task.id} por ${agentRef(agent)}`,
    });
  } finally {
    armed?.cleanup();
  }
  return { task: board.tasks[task.id], owner: agent, claimEpoch, measurement, decision, ...record, checkpoint: armed?.event.checkpoint || null };
}

// A nota lida e o Git medido. Só o titular, na época vigente, fala pela tarefa.
function readNote(args, ctx, task, agent, { nextRequired } = {}) {
  if (args.note === undefined) return null;
  if (task.status !== 'active' || !sameAgent(task.owner, agent) || Number(args.claimEpoch) !== task.claimEpoch) {
    throw new TaskRefusal('NOT_YOURS', `Só o titular de ${task.id}, com --claim-epoch vigente, deixa nota.`);
  }
  return {
    ...givenNote(args, nextRequired),
    git: { commit: head(ctx.cwd), branch: currentBranch(ctx.cwd), clean: isClean(ctx.cwd) },
  };
}

function givenNote(args, nextRequired) {
  if (!args.note) throw new TaskRefusal('NOTE_INVALID', '--note veio sem valor; informe o arquivo ou -.');
  let raw;
  try {
    raw = fs.readFileSync(args.note === '-' ? 0 : args.note, 'utf8');
  } catch (error) {
    throw new TaskRefusal('NOTE_INVALID', `Não consegui ler a nota: ${error.message}`);
  }
  return parseNote(raw, { nextRequired, forbiddenTerms: parseTerms(process.env.HANDOFF_FORBIDDEN_TERMS) });
}

function findActive(board, args, agent) {
  if (args.taskId) return board.tasks[args.taskId];
  const active = Object.values(board.tasks).filter(
    (task) => task.status === 'active' && sameAgent(task.owner, agent),
  );
  if (active.length !== 1) {
    throw new Error('Informe --task-id; não há exatamente uma tarefa ativa compatível.');
  }
  return active[0];
}

function arm(args, ctx, repo, tasks) {
  const board = currentBoard(repo, tasks.project);
  const agent = resolveAgentIdentity(args);
  const task = findActive(board, args, agent);
  if (!task || task.status !== 'active') throw new Error('Tarefa ativa não encontrada.');
  const claimEpoch = integer(args.claimEpoch, '--claim-epoch');
  if (!sameAgent(task.owner, agent) || task.claimEpoch !== claimEpoch) {
    throw new Error('Responsável ou época de claim divergente.');
  }
  const note = readNote(args, ctx, task, agent, { nextRequired: true });
  const epoch = (task.checkpoint?.epoch || 0) + 1;
  const armed = makeCheckpoint({ cwd: ctx.cwd, tasks, task, epoch, claimEpoch, mainRef: ctx.config?.git?.mainRef || 'main' });
  try {
    append({
      repo,
      tasks,
      events: [{ ...armed.event, ...(note ? { note } : {}) }],
      files: [armed.file],
      message: `task: arma checkpoint ${task.id}/${epoch}`,
    });
  } finally {
    armed.cleanup();
  }
  return { taskId: task.id, checkpoint: armed.event.checkpoint };
}

function resumable(board) {
  return Object.values(board.tasks)
    .filter((task) => task.status === 'active' && task.checkpoint)
    .map((task) => ({
      id: task.id,
      title: task.title,
      owner: task.owner,
      claimEpoch: task.claimEpoch,
      checkpoint: task.checkpoint,
      checkpointFrom: checkpointOrigin(task),
      objective: task.objective,
      doneWhen: task.doneWhen,
    }));
}

function setImpediment(args, ctx, repo, tasks, blocked) {
  const taskId = required(args.taskId, '--task-id');
  const board = currentBoard(repo, tasks.project);
  const task = board.tasks[taskId];
  if (!task) throw new Error(`Tarefa inexistente: ${taskId}.`);
  const agent = optionalAgent(args);
  if (blocked && !Object.hasOwn(IMPEDIMENTS, args.code || '')) {
    throw new TaskRefusal('CODE_REQUIRED', `Informe --code ${Object.keys(IMPEDIMENTS).join('|')}.`);
  }
  // Adiar tira a tarefa da lista do condutor: sem dizer qual decisão, ela sumiria.
  if (blocked && args.code === 'DEFERRED' && !args.reason && !task.impediment) {
    throw new TaskRefusal('REASON_REQUIRED', `Diga em --reason quando o condutor adiou ${taskId} e o que a faz voltar.`);
  }
  if (blocked && args.code === 'RELEASED' &&
      !(task.status === 'active' && sameAgent(task.owner, agent))) {
    throw new TaskRefusal('NOT_YOURS', `Só o titular devolve ${taskId}.`);
  }
  // Devolver não resolve o que prende a tarefa: a devolução tomaria o lugar do
  // impedimento, e o claim seguinte a encerraria sem ninguém ter decidido.
  if (blocked && args.code === 'RELEASED' && task.impediment && !isReleased(task)) {
    throw new TaskRefusal('IMPEDED',
      `${taskId} ainda tem impedimento (${task.impediment.code || 'sem código'}: ${task.impediment.reason}). Devolva depois de task unblock; até lá, outro agente só assume com --approval-ref, e o impedimento continua.`);
  }
  const note = readNote(args, ctx, task, agent, { nextRequired: true });
  const event = newEvent(blocked ? 'task_impeded' : 'task_impediment_cleared', {
    taskId,
    // O texto sempre existe: leitores 0.6.0 não conhecem o código.
    ...(blocked ? {
      code: args.code,
      reason: args.reason || task.impediment?.reason || IMPEDIMENTS[args.code],
    } : {}),
    ...(agent ? { agent } : {}),
    ...(note ? { note } : {}),
  });
  append({
    repo,
    tasks,
    events: [event],
    message: `task: ${blocked ? 'registra' : 'limpa'} impedimento ${taskId}`,
  });
  return {
    taskId,
    blocked,
    code: event.code || null,
    reason: event.reason || null,
  };
}

function resume(args, ctx, repo, tasks) {
  const board = currentBoard(repo, tasks.project);
  if (!args.claim) return { resumable: resumable(board) };
  const task = board.tasks[args.claim];
  if (!task || task.status !== 'active' || !task.checkpoint) {
    throw new Error(`Tarefa ${args.claim} não pode ser retomada.`);
  }
  const agent = resolveAgentIdentity(args);
  const takeover = sameAgent(task.owner, agent) ? null : takeoverRecord(task, {
    now: new Date(), staleHours: tasks.staleHours,
    approval: citedApproval(args, agent, repo, tasks), material: 'checkpoint',
  });
  const checkpointFrom = checkpointOrigin(task);
  const claimEpoch = task.claimEpoch + 1;
  const checkpointPath = path.join(repo, task.checkpoint.path);
  const destination = path.resolve(
    args.destination || path.join(path.dirname(ctx.cwd), `${task.id}-resume-${claimEpoch}`),
  );
  const branch = `task/${task.id}-resume-${claimEpoch}`;
  const restored = restoreCheckpoint({
    cwd: ctx.cwd,
    checkpointPath,
    destination,
    branch,
    key: loadCheckpointKey({ keyEnv: tasks.keyEnv, keyFile: tasks.keyFile }),
  });
  try {
    append({
      repo,
      tasks,
      events: [
        ...reclaimEvents(task, agent),
        newEvent('task_claimed', {
          taskId: task.id,
          agent,
          claimEpoch,
          measurement: null,
          ...(takeover ? { takeover } : {}),
        }),
      ],
      message: `task: transfere ${task.id} para ${agentRef(agent)}`,
    });
    return { taskId: task.id, owner: agent, claimEpoch, checkpointFrom, ...(takeover ? { takeover } : {}), ...restored };
  } catch (error) {
    execFileSync('git', ['worktree', 'remove', '--force', destination], {
      cwd: ctx.cwd,
      stdio: 'ignore',
    });
    execFileSync('git', ['branch', '-D', branch], { cwd: ctx.cwd, stdio: 'ignore' });
    throw error;
  }
}

function head(cwd) {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
}

function currentBranch(cwd) {
  return execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8' }).trim() || null;
}

function isClean(cwd) {
  return !execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }).trim();
}

function mergeBase(cwd, sha, ref) {
  try {
    return execFileSync('git', ['merge-base', sha, ref], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
}

function finish(args, ctx, repo, tasks) {
  const board = currentBoard(repo, tasks.project);
  const taskId = required(args.taskId, '--task-id');
  const task = board.tasks[taskId];
  if (!task) throw new Error(`Tarefa inexistente: ${taskId}.`);
  if (!args.integrated && (args.integratedCommit || args.integrationEvidence || args.integrationMainRef)) {
    throw new Error('Opções de integração exigem --integrated.');
  }
  if (args.integrated) {
    if (task.status !== 'ready') throw new Error('Somente tarefa ready pode virar done.');
    const integration = verifyIntegration({
      cwd: ctx.cwd, task, project: tasks.project,
      mainBranch: ctx.config.git?.mainRef || 'main',
      mainRef: args.integrationMainRef, integratedCommit: args.integratedCommit,
      evidenceRef: args.integrationEvidence,
    });
    append({
      repo,
      tasks,
      events: [newEvent('task_done', { taskId: task.id, integration })],
      message: `task: conclui ${task.id}`,
    });
    return { taskId: task.id, status: 'done', candidateCommit: task.candidateCommit, integration };
  }
  const agent = resolveAgentIdentity(args);
  const claimEpoch = integer(args.claimEpoch, '--claim-epoch');
  if (!isClean(ctx.cwd)) throw new Error('A árvore precisa estar limpa antes de task finish.');
  const candidateCommit = head(ctx.cwd);
  if (task.status === 'ready' && sameAgent(task.owner, agent) &&
      task.claimEpoch === claimEpoch && task.candidateCommit === candidateCommit && task.candidate) {
    const last = board.notes[taskId]?.at(-1);
    if (args.note !== undefined && !isDeepStrictEqual({ ...givenNote(args), git: last?.note.git }, last?.note)) {
      throw new TaskRefusal('NOTE_INVALID', `${taskId} já está pronta; esta nota não foi gravada.`);
    }
    const candidate = persistCandidate({
      cwd: ctx.cwd, repository: task.candidate.repository,
      project: tasks.project, taskId, commit: candidateCommit,
    });
    return { taskId, status: 'ready', candidateCommit, candidate };
  }
  const note = readNote(args, ctx, task, agent);
  if (task.status === 'active' && !sameAgent(task.owner, agent)) {
    const claim = task.claims.find(
      (item) => sameAgent(item.agent, agent) && item.claimEpoch === claimEpoch,
    );
    if (!claim || claimEpoch >= task.claimEpoch) {
      throw new Error('O resultado não corresponde a um claim anterior desta tarefa.');
    }
    const ref = ctx.config.git?.mainRef || 'main';
    const base = mergeBase(ctx.cwd, candidateCommit, ref) ||
      mergeBase(ctx.cwd, candidateCommit, `origin/${ref}`);
    append({
      repo,
      tasks,
      events: [
        newEvent('task_alternate_candidate', {
          taskId: task.id,
          agent,
          claimEpoch,
          candidateCommit,
          mergeBase: base,
        }),
      ],
      message: `task: registra candidato alternativo ${task.id}/${claimEpoch}`,
    });
    return {
      taskId: task.id,
      status: 'alternate',
      owner: agent,
      claimEpoch,
      candidateCommit,
      mergeBase: base,
    };
  }
  if (
    task.status !== 'active' ||
    !sameAgent(task.owner, agent) ||
    task.claimEpoch !== claimEpoch
  ) {
    throw new Error('Somente o responsável atual pode marcar a tarefa como ready.');
  }
  const candidate = persistCandidate({
    cwd: ctx.cwd, repository: args.candidateRepository,
    project: tasks.project, taskId, commit: candidateCommit,
  });
  append({
    repo,
    tasks,
    events: [
      newEvent('task_ready', {
        taskId: task.id,
        agent,
        claimEpoch,
        candidateCommit,
        candidate,
        ...(note ? { note } : {}),
      }),
    ],
    message: `task: deixa ${task.id} pronta`,
  });
  return { taskId: task.id, status: 'ready', candidateCommit, candidate };
}

export async function run(args, ctx) {
  const action = args._[0];
  if (!ACTIONS.has(action)) {
    console.error(
      'Use vibecora-ledger task list|revise|propose|approve|reject|next|claim|arm|resume|finish|recover|block|unblock.',
    );
    return 2;
  }
  try {
    if (args.waiting !== undefined && (action !== 'list' || args.waiting !== 'conductor')) {
      throw new Error('Use task list --waiting conductor.');
    }
    requireGivenIds(args);
    if (args.note !== undefined && (!['arm', 'block', 'finish'].includes(action) || args.integrated)) {
      throw new TaskRefusal('NOTE_INVALID', '--note vai em task arm, block ou finish (sem --integrated).');
    }
    const tasks = taskConfig(ctx.config, process.env, ctx.cwd);
    const now = new Date();
    if (args.waiting) {
      const result = waitingConductor(await readBoard(tasks));
      print(args.json ? result : formatWaiting(result), args.json);
      return 0;
    }
    if (action === 'list') {
      const board = await readBoard(tasks);
      print(
        args.json
          ? boardView(board, { now, staleHours: tasks.staleHours })
          : formatList(board, { now, staleHours: tasks.staleHours }),
        args.json,
      );
      return 0;
    }
    if (action === 'resume' && !args.claim) {
      print({ resumable: resumable(await readBoard(tasks)) }, args.json);
      return 0;
    }
    if (action === 'recover') {
      const taskId = required(args.taskId, '--task-id');
      const task = (await readBoard(tasks)).tasks[taskId];
      if (!task) throw new Error(`Tarefa inexistente: ${taskId}.`);
      const result = recoverCandidate({
        cwd: ctx.cwd, candidate: task.candidate, project: tasks.project, taskId,
        commit: task.candidateCommit,
        repository: required(args.candidateRepository, '--candidate-repository'),
      });
      print(result, args.json);
      return 0;
    }
    return await withLedger(tasks, async (repo) => {
      let result;
      if (action === 'revise') result = revise(args, repo, tasks);
      else if (action === 'propose') result = propose(args, repo, tasks);
      else if (action === 'approve') result = approve(args, repo, tasks);
      else if (action === 'reject') result = reject(args, repo, tasks);
      else if (action === 'next') result = nextTask(args, ctx, repo, tasks);
      else if (action === 'claim') result = claimById(args, ctx, repo, tasks);
      else if (action === 'arm') result = arm(args, ctx, repo, tasks);
      else if (action === 'resume') result = resume(args, ctx, repo, tasks);
      else if (action === 'finish') result = finish(args, ctx, repo, tasks);
      else result = setImpediment(args, ctx, repo, tasks, action === 'block');

      print(result, args.json);
      return 0;
    });
  } catch (error) {
    const conflict = error.name === 'LedgerConflictError';
    const refusal = error instanceof TaskRefusal;
    const code = refusal ? error.code : conflict ? REFUSALS.CONFLICT : REFUSALS.INVALID;
    console.error(refusal ? `${code}: ${error.message}` : error.message);
    if (args.json) print({ refused: { code, message: error.message } }, true);
    return conflict ? 1 : 2;
  }
}
