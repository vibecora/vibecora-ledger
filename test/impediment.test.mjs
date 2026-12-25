import assert from 'node:assert/strict';
import test from 'node:test';

import { waitingConductor } from '../src/tasks/impediment.mjs';

test('impedimento antigo sem código aparece à parte, nunca some nem vira do condutor', () => {
  const task = (id, status, impediment) => [id, { id, title: id, status, impediment }];
  const result = waitingConductor({ proposals: {}, tasks: Object.fromEntries([
    task('antigo', 'active', { reason: 'x', at: '2026-10-01T00:00:00Z' }),
    task('dele', 'approved', { reason: 'y', at: '2026-10-01T00:00:00Z', code: 'CONDUCTOR' }),
    task('encerrado', 'removed', { reason: 'z', at: '2026-10-01T00:00:00Z', code: 'CONDUCTOR' }),
    task('livre', 'approved', null),
    task('adiada', 'approved', { reason: 'w', at: '2026-10-01T00:00:00Z', code: 'DEFERRED' }),
  ]) });
  assert.deepEqual(result.uncoded, ['antigo']);
  assert.deepEqual(result.tasks.map(({ id }) => id), ['dele']);
  assert.deepEqual(result.deferred, ['adiada'], 'adiar já é decisão tomada: não cobra outra');
});
