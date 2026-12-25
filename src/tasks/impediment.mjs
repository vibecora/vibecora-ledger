// Por que uma tarefa não anda. O código é o dado, e é ele que os agentes leem;
// o texto livre só complementa. Acrescente, mas não renomeie nem reaproveite.
export const IMPEDIMENTS = Object.freeze({
  CONDUCTOR: 'espera decisão ou ação do condutor',
  DEPENDENCY: 'depende de outra tarefa',
  ENVIRONMENT: 'falta ambiente, acesso ou aparelho',
  EXTERNAL: 'espera um terceiro',
  DEFERRED: 'adiada por decisão do condutor',
  RELEASED: 'devolvida pelo titular',
});

export const isReleased = (task) =>
  task.status === 'active' && task.impediment?.code === 'RELEASED';

const OPEN = new Set(['approved', 'active', 'ready']);

// Só o que depende do condutor. Impedimento antigo, sem código, sai à parte:
// não dá para saber de quem ele depende, e omitir seria afirmar que não é dele.
// Adiar já é decisão tomada: a adiada não cobra outra.
export function waitingConductor(board) {
  const impeded = Object.values(board.tasks)
    .filter((task) => OPEN.has(task.status) && task.impediment);
  return {
    waiting: 'conductor',
    proposals: Object.values(board.proposals)
      .filter((proposal) => proposal.status === 'pending')
      .map(({ id, kind, taskId }) => ({ id, kind, taskId, title: board.tasks[taskId].title })),
    tasks: impeded.filter((task) => task.impediment.code === 'CONDUCTOR')
      .map(({ id, title, impediment }) => ({ id, title, reason: impediment.reason, since: impediment.at })),
    deferred: impeded.filter((task) => task.impediment.code === 'DEFERRED').map((task) => task.id),
    uncoded: impeded.filter((task) => !task.impediment.code).map((task) => task.id),
  };
}
