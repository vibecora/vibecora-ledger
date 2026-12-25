import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_NOTE_BYTES, parseNote } from '../src/tasks/note.mjs';
import { boardProjection, boardView, reduceTaskEvents } from '../src/tasks/reducer.mjs';

const full = {
  next: 'testar no aparelho',
  model: 'modelo-x',
  done: ['alerta dispara no emulador'],
  tests: [{ command: 'npm test', result: 'pass' }],
  decisions: [{ what: 'usar o relógio do servidor', why: 'o do aparelho atrasa' }],
  discarded: [{ what: 'atraso de rede', why: 'o ensaio local não reproduz' }],
  risks: ['sem prova com a tela apagada'],
};
const refused = (value, options) => {
  try {
    parseNote(typeof value === 'string' ? value : JSON.stringify(value), options);
  } catch (error) {
    assert.equal(error.code, 'NOTE_INVALID');
    return error.message;
  }
  return assert.fail('a nota deveria ser recusada');
};

test('nota completa passa inteira; a de entrega dispensa o próximo passo', () => {
  assert.deepEqual(parseNote(JSON.stringify(full), { nextRequired: true }), full);
  assert.deepEqual(parseNote('{"done":["x"]}'), { done: ['x'] });
});

test('nota inválida é recusada dizendo o campo', () => {
  assert.match(refused('{'), /JSON/);
  assert.match(refused([]), /objeto/);
  assert.match(refused({}), /vazia/);
  assert.match(refused({ done: ['x'] }, { nextRequired: true }), /next/);
  assert.match(refused({ next: ' ' }), /next/);
  assert.match(refused({ pendencias: ['x'] }), /pendencias/);
  assert.match(refused({ done: 'x' }), /done/);
  assert.match(refused({ tests: [{ command: 'npm test', result: 'ok' }] }), /tests/);
  assert.match(refused({ decisions: [{ what: 'x' }] }), /decisions/);
  assert.match(refused({ next: 'x'.repeat(MAX_NOTE_BYTES) }), /bytes/);
});

test('termo proibido recusa a nota sem repetir o termo', () => {
  const message = refused(full, { forbiddenTerms: ['APARELHO'] });
  assert.doesNotMatch(message, /aparelho/i);
});

test('as notas ficam por época, sobrevivem à recodificação e não entram no quadro', () => {
  const A = { type: 'codex', id: 'a' };
  const B = { type: 'claude', id: 'b' };
  let n = 0;
  const event = (type, fields) => ({ id: `e${n += 1}`, type, at: `2026-12-01T00:00:0${n}Z`, ...fields });
  const events = [
    event('task_drafted', { agent: A, task: { id: 't', title: 'T', objective: 'o', doneWhen: 'd', dependencies: [] },
      proposal: { id: 'p', taskId: 't', suggestedRank: 1 } }),
    event('proposal_approved', { proposalId: 'p', approvedBy: '@x', approvalRef: 'r' }),
    event('task_claimed', { taskId: 't', agent: A, claimEpoch: 1 }),
    event('checkpoint_armed', { taskId: 't', checkpoint: { epoch: 1, claimEpoch: 1 }, note: { next: 'um' } }),
    event('task_impeded', { taskId: 't', agent: A, code: 'CONDUCTOR', reason: 'x', note: { next: 'dois' } }),
    event('task_impeded', { taskId: 't', agent: B, code: 'EXTERNAL', reason: 'x' }),
    event('task_claimed', { taskId: 't', agent: B, claimEpoch: 2 }),
    event('task_ready', { taskId: 't', agent: B, claimEpoch: 2, candidateCommit: 'c', note: { done: ['três'] } }),
  ];
  const board = reduceTaskEvents(events);
  assert.deepEqual(board.notes.t.map(({ claimEpoch, agent, on, note }) => [claimEpoch, agent.id, on, note.next || note.done]), [
    [1, 'a', 'checkpoint_armed', 'um'], [1, 'a', 'task_impeded', 'dois'], [2, 'b', 'task_ready', ['três']],
  ]);
  for (const view of [boardView(board), boardProjection(board)]) assert.doesNotMatch(JSON.stringify(view), /"note/);
});
