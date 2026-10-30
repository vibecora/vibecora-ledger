import { normalizeAgentIdentity, sameAgent } from './agentIdentity.mjs';

const FIELDS = new Set(['title', 'objective', 'doneWhen']);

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
