import assert from 'node:assert/strict';
import test from 'node:test';

import { reduceTaskEvents } from '../src/tasks/reducer.mjs';
import { checkpointOrigin, isStale } from '../src/tasks/takeover.mjs';

const A = { type: 'codex', id: 'a' };
const B = { type: 'claude', id: 'b' };
let sequence = 0;
const event = (type, at, fields) => ({ id: `e${sequence += 1}`, type, at, ...fields });
const base = [
  event('task_drafted', '2026-12-01T00:00:00Z', { agent: A,
    task: { id: 't', title: 'T', objective: 'o', doneWhen: 'd', dependencies: [] },
    proposal: { id: 'p', taskId: 't', suggestedRank: 1 } }),
  event('proposal_approved', '2026-12-01T00:00:00Z', { proposalId: 'p', approvedBy: '@x', approvalRef: 'r' }),
];
const claim = (agent, claimEpoch, at) => event('task_claimed', at, { taskId: 't', agent, claimEpoch });
const armed = (epoch, at, extra = {}) => event('checkpoint_armed', at, { taskId: 't', checkpoint: { epoch, ...extra } });

test('parada exige prazo vencido sem evento, sem impedimento e com relógio coerente', () => {
  const task = { status: 'active', impediment: null, lastActivityAt: '2026-12-10T00:00:00Z' };
  const at = (now, fields = {}, staleHours = 72) => isStale({ ...task, ...fields }, { now, staleHours });
  assert.equal(at('2026-12-12T23:59:59Z'), false);
  assert.equal(at('2026-12-13T00:00:00Z'), true);
  assert.equal(at('2026-12-30T00:00:00Z', { impediment: { reason: 'espera' } }), false);
  assert.equal(at('2026-12-30T00:00:00Z', { status: 'ready' }), false);
  assert.equal(at('2026-12-01T00:00:00Z', {}, 0), false); // evento no futuro
  assert.equal(at('2026-12-30T00:00:00Z', { lastActivityAt: undefined }), false);
  assert.equal(at('2026-12-30T00:00:00Z', {}, null), false); // prazo não configurado
});

test('checkpoint conta como atividade; registrar origem não', () => {
  const board = reduceTaskEvents([...base, claim(A, 1, '2026-12-02T00:00:00Z'), armed(1, '2026-12-05T00:00:00Z')]);
  assert.equal(board.tasks.t.lastActivityAt, '2026-12-05T00:00:00Z');
});

test('a origem do checkpoint é derivada do histórico antigo e nunca vira progresso do sucessor', () => {
  const beforeClaim = reduceTaskEvents([...base, armed(1, '2026-12-02T00:00:00Z'), claim(A, 1, '2026-12-02T00:00:00Z')]);
  assert.deepEqual(checkpointOrigin(beforeClaim.tasks.t), { claimEpoch: 1, agent: A, current: true });
  const during = [...base, claim(A, 1, '2026-12-02T00:00:00Z'), armed(5, '2026-12-03T00:00:00Z')];
  assert.deepEqual(checkpointOrigin(reduceTaskEvents(during).tasks.t), { claimEpoch: 1, agent: A, current: true });
  const passed = reduceTaskEvents([...during, claim(B, 2, '2026-12-04T00:00:00Z')]);
  assert.deepEqual(checkpointOrigin(passed.tasks.t), { claimEpoch: 1, agent: A, current: false });
});

test('devolução gravada pela 0.7.0 sobre outro impedimento continua legível', () => {
  const impeded = (code) => event('task_impeded', '2026-12-20T00:00:00Z', { taskId: 't', agent: A, code, reason: code });
  const history = [...base, claim(A, 1, '2026-12-19T00:00:00Z'), impeded('CONDUCTOR'), impeded('RELEASED')];
  assert.equal(reduceTaskEvents(history).tasks.t.impediment.code, 'RELEASED');
  const taken = reduceTaskEvents([...history,
    event('task_impediment_cleared', '2026-12-21T00:00:00Z', { taskId: 't', agent: B }), claim(B, 2, '2026-12-21T00:00:00Z')]);
  assert.deepEqual([taken.tasks.t.owner, taken.tasks.t.impediment], [B, null]);
});
