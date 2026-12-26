import { shortAgentRef } from './agentIdentity.mjs';
import { approvalNote } from './approvalProvenance.mjs';
import { isReleased, waitingConductor } from './impediment.mjs';
import { boardView, revisionSummary, taskBlockers } from './reducer.mjs';
import { checkpointOrigin, isStale } from './takeover.mjs';

// O que o próximo agente pode fazer com a tarefa agora. O código é o dado:
// acrescente, mas não renomeie nem reaproveite.
export const SITUATIONS = Object.freeze({
  PROPOSED: 'proposta, sem aprovação',
  EXECUTABLE: 'aprovada e livre para assumir',
  IN_PROGRESS: 'em execução pelo titular',
  TAKEABLE: 'parada ou devolvida; outro agente pode assumir',
  WAITING_CONDUCTOR: 'espera decisão ou ação do condutor',
  WAITING_DEPENDENCY: 'espera outra tarefa',
  WAITING_ENVIRONMENT: 'espera ambiente, acesso ou aparelho',
  WAITING_EXTERNAL: 'espera um terceiro',
  DEFERRED: 'adiada pelo condutor; só volta com decisão nova',
  BLOCKED: 'bloqueada por impedimento antigo, sem código',
  READY: 'entregue, aguardando integração',
  CLOSED: 'encerrada',
});

const BY_CODE = {
  CONDUCTOR: 'WAITING_CONDUCTOR',
  DEPENDENCY: 'WAITING_DEPENDENCY',
  ENVIRONMENT: 'WAITING_ENVIRONMENT',
  EXTERNAL: 'WAITING_EXTERNAL',
  DEFERRED: 'DEFERRED',
};

function situationOf(task, blockers, clock) {
  if (task.status === 'draft') return 'PROPOSED';
  if (task.status === 'ready') return 'READY';
  if (!['approved', 'active'].includes(task.status)) return 'CLOSED';
  if (isReleased(task)) return 'TAKEABLE';
  if (task.impediment) return BY_CODE[task.impediment.code] || 'BLOCKED';
  if (blockers.dependencies.length) return 'WAITING_DEPENDENCY';
  if (task.status === 'approved') return 'EXECUTABLE';
  return isStale(task, clock) ? 'TAKEABLE' : 'IN_PROGRESS';
}

export const GAPS = Object.freeze({
  NONE: 'o que a nota descreve está salvo',
  DIRTY_TREE: 'a árvore tinha mudança que não foi salva depois da última cópia',
  COMMIT_MISSING: 'o commit da nota não está neste clone',
  UNKNOWN: 'não dá para saber se o que a nota descreve foi salvo',
});

// O relato pode ir além do material. Dizer a diferença é o que impede o
// sucessor de dar por recuperado o que só existia na árvore do anterior.
function gapOf(last, checkpoint, commitExists) {
  if (!last) return null;
  const sameClaim = checkpoint?.claimEpoch === last.claimEpoch;
  if (sameClaim && (last.on === 'checkpoint_armed' || checkpoint.epoch > last.checkpointEpoch)) {
    return 'NONE';
  }
  const measured = last.note.git;
  if (!measured) return 'UNKNOWN';
  if (!measured.clean) return 'DIRTY_TREE';
  if (!commitExists) return 'UNKNOWN';
  return commitExists(measured.commit) ? 'NONE' : 'COMMIT_MISSING';
}

export function taskBriefing(board, taskId, { now, staleHours, commitExists } = {}) {
  const task = board.tasks[taskId];
  if (!task) return null;
  const blockers = taskBlockers(board, task);
  const notes = board.notes[taskId] || [];
  const lastNote = notes.at(-1) || null;
  return {
    situation: situationOf(task, blockers, { now, staleHours }),
    task: {
      id: task.id, title: task.title, objective: task.objective, doneWhen: task.doneWhen,
      status: task.status, roadmapRef: task.roadmapRef || null,
    },
    approval: task.approval || null,
    lastRevision: task.lastRevision || null,
    owner: task.owner
      ? { agent: task.owner, claimEpoch: task.claimEpoch, claimedAt: task.claimedAt, lastActivityAt: task.lastActivityAt }
      : null,
    claims: task.claims,
    blockers: { ...blockers, since: task.impediment?.at || null },
    lastNote,
    notes,
    // O relato fala do aceite que existia quando foi escrito.
    revisedAfterNote: Boolean(lastNote) && (task.lastRevision?.at || null) !== lastNote.revisedAt,
    material: {
      checkpoint: task.checkpoint ? { ...task.checkpoint, from: checkpointOrigin(task) } : null,
      candidateCommit: task.candidateCommit || null,
      gap: gapOf(lastNote, task.checkpoint, commitExists),
    },
  };
}

export function formatBriefing(briefing) {
  const { task, owner, blockers, material, lastNote } = briefing;
  const lines = [
    `── tarefa ${task.id} ──`,
    `  ${task.title}`,
    `  situação: ${briefing.situation} — ${SITUATIONS[briefing.situation]}`,
    `  objetivo: ${task.objective}`,
    `  pronto quando: ${task.doneWhen}`,
  ];
  const add = (label, value) => { if (value) lines.push(`  ${label}: ${value}`); };
  add('plano', task.roadmapRef);
  add('aprovação', briefing.approval && (approvalNote(briefing.approval) || briefing.approval.ref));
  add('última revisão', briefing.lastRevision && revisionSummary(briefing.lastRevision));
  add('titular', owner && `${shortAgentRef(owner.agent)}, época ${owner.claimEpoch}, ativo em ${owner.lastActivityAt}`);
  add('depende de', blockers.dependencies.join(', '));
  add('impedimento', blockers.impediment && `${blockers.code || 'sem código'}: ${blockers.impediment} (desde ${blockers.since})`);
  add('cópia salva', material.checkpoint &&
    `${material.checkpoint.at}, por ${shortAgentRef(material.checkpoint.from.agent)}, commit ${material.checkpoint.headSha?.slice(0, 7) || '—'}`);
  add('entrega', material.candidateCommit);
  if (!lastNote) {
    lines.push('', '  Sem nota de passagem.');
    return lines.join('\n');
  }
  const { note } = lastNote;
  lines.push('', `── nota de ${shortAgentRef(lastNote.agent)}, época ${lastNote.claimEpoch}, ${lastNote.at} (relato, não medição) ──`);
  if (briefing.revisedAfterNote) lines.push('  ATENÇÃO: a tarefa foi revisada depois desta nota; confira o que ela dá por pronto.');
  if (material.gap !== 'NONE') {
    const recoverHint = material.gap === 'COMMIT_MISSING' && task.status === 'ready' &&
      material.candidateCommit && material.candidateCommit === note.git?.commit
      ? ' (salvo como candidato; use task recover)'
      : '';
    lines.push(`  ATENÇÃO: ${GAPS[material.gap]}${recoverHint}.`);
  }
  if (note.git?.commit) add('onde', `branch ${note.git.branch || '(solta)'}, commit ${note.git.commit.slice(0, 7)} (medido)`);
  add('próximo passo', note.next);
  const list = (label, items, format = (item) => item) => {
    if (items?.length) lines.push(`  ${label}:`, ...items.map((item) => `    - ${format(item)}`));
  };
  const reasoned = ({ what, why }) => `${what} — ${why}`;
  list('feito', note.done);
  list('testes', note.tests, ({ command, result }) => `[${result}] ${command}`);
  list('decisões', note.decisions, reasoned);
  list('descartado', note.discarded, reasoned);
  list('riscos', note.risks);
  if (briefing.notes.length > 1) lines.push(`  notas anteriores: ${briefing.notes.length - 1} (em --json)`);
  return lines.join('\n');
}

// A fila em poucas linhas, para a abertura; a lista inteira é `task list`.
export function queueSummary(board, { now, staleHours } = {}) {
  const view = boardView(board, { now, staleHours });
  const waiting = waitingConductor(board);
  return {
    next: view.nextExecutable && { id: view.nextExecutable.id, title: view.nextExecutable.title },
    active: view.priorities.filter((task) => task.status === 'active').map((task) => ({
      id: task.id, title: task.title, owner: task.owner,
      situation: situationOf(task, task.blockers, { now, staleHours }),
    })),
    ready: view.priorities.filter((task) => task.status === 'ready').map(({ id }) => id),
    waitingConductor: { proposals: waiting.proposals.length, tasks: waiting.tasks.length },
    deferred: waiting.deferred.length,
    blocked: view.blockedPriorities.length,
  };
}

export function formatQueueSummary(queue) {
  const { proposals, tasks } = queue.waitingConductor;
  return [
    '── fila ──',
    `  Próxima executável: ${queue.next ? `${queue.next.id} — ${queue.next.title}` : 'nenhuma'}`,
    ...queue.active.map((task) => `  ${task.situation} ${task.id} · ${shortAgentRef(task.owner)}`),
    ...(queue.ready.length ? [`  Aguardam integração: ${queue.ready.length}`] : []),
    `  Esperam o condutor: ${proposals} proposta(s), ${tasks} tarefa(s) · adiadas: ${queue.deferred} · bloqueadas: ${queue.blocked}`,
    '  Para continuar uma tarefa: brief --task-id <id>. A lista inteira: task list.',
  ].join('\n');
}
