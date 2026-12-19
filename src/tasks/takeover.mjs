import { shortAgentRef } from './agentIdentity.mjs';
import { isReleased } from './impediment.mjs';
import { TaskRefusal } from './refusal.mjs';

// Parada = ativa, sem impedimento e sem evento próprio há `staleHours`. Quem
// espera o condutor tem impedimento registrado, e não é abandono. Instante
// ausente, inválido ou no futuro nunca libera a tarefa.
export function isStale(task, { now, staleHours }) {
  if (task.status !== 'active' || task.impediment) return false;
  const elapsed = new Date(now).getTime() - Date.parse(task.lastActivityAt);
  return elapsed >= 0 && Number.isFinite(staleHours) && staleHours >= 0 &&
    elapsed >= staleHours * 3_600_000;
}

// De que claim veio a cópia salva. `current` falso = trabalho de titular
// anterior, sem o que o atual fez depois.
export function checkpointOrigin(task) {
  if (!task.checkpoint) return null;
  const { claimEpoch } = task.checkpoint;
  return {
    claimEpoch,
    agent: task.claims.find((claim) => claim.claimEpoch === claimEpoch)?.agent || null,
    current: claimEpoch === task.claimEpoch,
  };
}

// O fundamento para tirar a tarefa de outro titular: aprovação citada,
// devolução pelo titular ou abandono medido. `material` diz o que o sucessor recebe.
export function takeoverRecord(task, { now, staleHours, approval, material }) {
  const released = isReleased(task);
  if (!approval && !released && !isStale(task, { now, staleHours })) {
    throw new TaskRefusal('OWNER_ACTIVE',
      `${task.id} está com ${shortAgentRef(task.owner)} e não está parada; cite --approval-ref para assumir.`);
  }
  return {
    basis: approval ? 'approval' : released ? 'released' : 'stale',
    from: { agent: task.owner, claimEpoch: task.claimEpoch },
    lastActivityAt: task.lastActivityAt,
    material,
    ...(approval ? { approval } : {}),
  };
}
