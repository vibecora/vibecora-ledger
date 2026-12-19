import { normalizeAgentIdentity, sameAgent } from './agentIdentity.mjs';

const FIELDS = new Set(['title', 'objective', 'doneWhen']);
const SCOPE_FIELDS = ['objective', 'doneWhen'];
const AUTHORIZED = new Set(['approved', 'active']);

// O nome é o valor persistido; nunca renomeie nem reaproveite um código.
export const REVISION_KINDS = Object.freeze({ EDITORIAL: 'editorial', SCOPE: 'scope' });

// Regra só da escrita: a reprodução aceita revisões antigas, que não têm tipo.
// O agente declara o tipo; a CLI garante que ele não fique implícito e que
// mudança de escopo cite a aprovação.
export function revisionKind(task, { changes, kind, approvalRef }) {
  if (kind !== undefined && !Object.values(REVISION_KINDS).includes(kind)) {
    throw new Error(`Tipo de revisão inválido: use --kind ${Object.values(REVISION_KINDS).join('|')}.`);
  }
  if (!AUTHORIZED.has(task.status)) return kind;
  if (kind === undefined && SCOPE_FIELDS.some((field) => field in changes)) {
    throw new Error('Mudar objetivo ou critério de tarefa aprovada exige --kind editorial|scope.');
  }
  if (kind === REVISION_KINDS.SCOPE && !approvalRef) {
    throw new Error('Revisão de escopo exige --approval-ref; a autorização vigente não a cobre.');
  }
  return kind;
}

// Também validado na reprodução do ledger: não depende apenas da CLI.
export function taskRevision(task, { patch, reason, agent }) {
  if (!task) throw new Error('Tarefa inexistente.');
  if (!['draft', 'approved', 'active'].includes(task.status)) {
    throw new Error(`Não revise tarefa em ${task.status}; preserve o aceite encerrado.`);
  }
  const author = normalizeAgentIdentity(agent);
  if (task.status === 'active' && !sameAgent(task.owner, author)) {
    throw new Error('Tarefa ativa de outro agente; coordene a passagem antes de revisar.');
  }
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('Revisão exige motivo.');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Patch inválido.');
  const entries = Object.entries(patch);
  if (!entries.length || entries.some(([key, value]) =>
    !FIELDS.has(key) || typeof value !== 'string' || !value.trim())) {
    throw new Error('Revise somente título, objetivo ou critério, com texto não vazio.');
  }
  const changes = Object.fromEntries(entries.filter(([key, value]) => task[key] !== value)
    .map(([key, value]) => [key, { before: task[key], after: value }]));
  if (!Object.keys(changes).length) throw new Error('Revisão sem alteração.');
  return { agent: author, reason: reason.trim(), changes };
}
