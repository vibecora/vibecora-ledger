import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';

import { SITUATIONS, taskBriefing } from '../src/tasks/briefing.mjs';
import { reduceTaskEvents } from '../src/tasks/reducer.mjs';
import { agentArgs, envWithoutGh, git, propose, runCli, taskFixture } from './helpers.mjs';

const approve = (dir, id) => runCli(dir, ['task', 'approve', id, '--approval-ref', 'thread:x', '--approval-summary', 'aprovado no teste']);

// Ana salva uma cópia, testa mais uma coisa que fica só na árvore dela, bate num
// bloqueio do condutor e a sessão acaba. Bia abre outro clone, sem a conversa.
function anaStops({ withCopy }) {
  const fixture = taskFixture();
  const ana = fixture.consumer;
  for (const [id, rank] of [['alerta', 1], ['vizinha', 2]]) {
    assert.equal(approve(ana.dir, JSON.parse(propose(ana, id, rank).out).proposalId).code, 0);
  }
  ana.git('push', '-q', 'origin', 'main');
  const note = (value) => {
    const file = path.join(fixture.root, 'nota.json');
    fs.writeFileSync(file, JSON.stringify(value));
    return ['--note', file];
  };
  const as = (dir, id, ...args) => runCli(dir, ['task', ...args, ...agentArgs(id), '--json']);
  assert.equal(as(ana.dir, 'ana', 'claim', '--task-id', 'alerta').code, 0);
  ana.write('src/alerta.mjs', 'export const v = 1;\n');
  if (withCopy) assert.equal(as(ana.dir, 'ana', 'arm', '--claim-epoch', '1', ...note({ next: 'testar com a tela apagada' })).code, 0);
  ana.write('src/alerta.mjs', 'export const v = 2;\n');
  assert.equal(as(ana.dir, 'ana', 'block', '--task-id', 'alerta', '--code', 'CONDUCTOR', '--reason', 'precisa do aparelho',
    '--claim-epoch', '1', ...note({
      next: 'repetir no aparelho',
      done: ['v2 passa no emulador'],
      discarded: [{ what: 'atraso de rede', why: 'não reproduz' }],
    })).code, 0);
  assert.equal(as(ana.dir, 'caio', 'claim', '--task-id', 'vizinha', '--reason', 'independente').code, 0);
  assert.equal(as(ana.dir, 'caio', 'block', '--task-id', 'vizinha', '--code', 'EXTERNAL', '--claim-epoch', '1',
    ...note({ next: 'segredo da vizinha' })).code, 0);

  const bia = path.join(fixture.root, 'bia');
  git(fixture.root, 'clone', '-q', ana.bare, bia);
  git(bia, 'config', 'user.name', 'bia');
  git(bia, 'config', 'user.email', 'bia@test.invalid');
  fs.mkdirSync(path.join(bia, '.agents'), { recursive: true });
  return { fixture, ana, bia, as, note, brief: (dir) => JSON.parse(runCli(dir, ['brief', '--task-id', 'alerta', '--json']).out) };
}

for (const withCopy of [true, false]) {
  test(`outro agente continua pelo ledger, sem a conversa, ${withCopy ? 'com' : 'sem'} cópia salva`, () => {
    const { fixture, ana, bia, as, note, brief } = anaStops({ withCopy });
    try {
      const seen = brief(bia);
      assert.equal(seen.situation, 'WAITING_CONDUCTOR');
      assert.equal(seen.task.doneWhen, 'alerta verificada');
      assert.equal(seen.owner.agent.id, 'ana');
      assert.equal(seen.lastNote.note.next, 'repetir no aparelho');
      assert.equal(seen.material.gap, 'DIRTY_TREE', 'a segunda alteração só existia na árvore de Ana');
      assert.equal(Boolean(seen.material.checkpoint), withCopy);
      assert.doesNotMatch(JSON.stringify(seen), /vizinha/);
      const text = runCli(bia, ['brief', '--task-id', 'alerta']).out;
      for (const expected of [/precisa do aparelho/, /repetir no aparelho/, /atraso de rede/, /não foi salva/, /onde: branch \S+, commit [0-9a-f]{7} \(medido\)/]) assert.match(text, expected);

      assert.equal(JSON.parse(as(bia, 'bia', 'claim', '--task-id', 'alerta').out).refused.code, 'OWNER_ACTIVE');
      assert.equal(as(bia, 'bia', 'unblock', '--task-id', 'alerta').code, 0);
      const approval = ['--approval-ref', 'thread:y', '--approval-summary', 'o condutor passou a tarefa para Bia'];
      let work = bia;
      if (withCopy) {
        const resumed = as(bia, 'bia', 'resume', '--claim', 'alerta', ...approval);
        assert.equal(resumed.code, 0, resumed.err);
        work = JSON.parse(resumed.out).destination;
        assert.equal(fs.readFileSync(path.join(work, 'src/alerta.mjs'), 'utf8'), 'export const v = 1;\n');
      } else {
        assert.equal(as(bia, 'bia', 'claim', '--task-id', 'alerta', ...approval).code, 0);
        fs.mkdirSync(path.join(work, 'src'), { recursive: true });
      }

      const late = as(ana.dir, 'ana', 'block', '--task-id', 'alerta', '--code', 'EXTERNAL', '--claim-epoch', '1', ...note({ next: 'tarde demais' }));
      assert.equal(JSON.parse(late.out).refused.code, 'NOT_YOURS');

      fs.writeFileSync(path.join(work, 'src/alerta.mjs'), 'export const v = 2;\n');
      git(work, 'add', 'src/alerta.mjs');
      git(work, 'commit', '-qm', 'alerta');
      const finished = as(work, 'bia', 'finish', '--task-id', 'alerta', '--claim-epoch', '2',
        ...note({ done: ['repetido no aparelho'], tests: [{ command: 'npm test', result: 'pass' }] }));
      assert.equal(finished.code, 0, finished.err);
      const after = brief(work);
      assert.deepEqual([after.situation, after.owner.agent.id, after.material.gap], ['READY', 'bia', 'NONE']);
      assert.deepEqual(after.notes.map((item) => item.claimEpoch), withCopy ? [1, 1, 2] : [1, 2]);
    } finally {
      fixture.cleanup();
    }
  });
}

test('a situação da tarefa sai do estado, do código e das dependências', () => {
  const now = '2026-12-10T00:00:00Z';
  const task = (fields) => ({ id: 't', dependencies: [], claims: [], impediment: null, lastActivityAt: now, ...fields });
  const situation = (fields, tasks = {}) =>
    taskBriefing({ notes: {}, tasks: { ...tasks, t: task(fields) } }, 't', { now, staleHours: 72 }).situation;
  const code = (value) => ({ status: 'approved', impediment: { reason: 'x', at: now, code: value } });
  assert.equal(situation({ status: 'draft' }), 'PROPOSED');
  assert.equal(situation({ status: 'approved' }), 'EXECUTABLE');
  assert.equal(situation({ status: 'approved', dependencies: ['d'] }, { d: { status: 'ready' } }), 'WAITING_DEPENDENCY');
  assert.equal(situation(code('CONDUCTOR')), 'WAITING_CONDUCTOR');
  assert.equal(situation(code('EXTERNAL')), 'WAITING_EXTERNAL');
  assert.equal(situation(code('ENVIRONMENT')), 'WAITING_ENVIRONMENT');
  assert.equal(situation(code('DEPENDENCY')), 'WAITING_DEPENDENCY');
  assert.equal(situation(code('DEFERRED')), 'DEFERRED');
  assert.equal(situation(code(undefined)), 'BLOCKED');
  assert.equal(situation({ status: 'active' }), 'IN_PROGRESS');
  assert.equal(situation({ status: 'active', lastActivityAt: '2026-12-01T00:00:00Z' }), 'TAKEABLE');
  assert.equal(situation({ ...code('RELEASED'), status: 'active' }), 'TAKEABLE');
  assert.equal(situation({ status: 'ready' }), 'READY');
  assert.equal(situation({ status: 'done' }), 'CLOSED');
  assert.equal(new Set(Object.keys(SITUATIONS)).size, 12);
});

test('revisão posterior à nota avisa que o relato fala de outro aceite', () => {
  const A = { type: 'codex', id: 'a' };
  let n = 0;
  const event = (type, fields) => ({ id: `e${n += 1}`, type, at: `2026-12-01T00:00:0${n}Z`, ...fields });
  const events = [
    event('task_drafted', { agent: A, task: { id: 't', title: 'T', objective: 'o', doneWhen: 'antes', dependencies: [] },
      proposal: { id: 'p', taskId: 't', suggestedRank: 1 } }),
    event('proposal_approved', { proposalId: 'p', approvedBy: '@x', approvalRef: 'r' }),
    event('task_claimed', { taskId: 't', agent: A, claimEpoch: 1 }),
    event('task_impeded', { taskId: 't', agent: A, code: 'EXTERNAL', reason: 'x', note: { next: 'n', git: { commit: 'c', clean: true } } }),
  ];
  const brief = (list, options) => taskBriefing(reduceTaskEvents(list), 't', { now: '2026-12-01T01:00:00Z', staleHours: 72, ...options });
  assert.equal(brief(events).revisedAfterNote, false);
  assert.equal(brief(events, { commitExists: () => true }).material.gap, 'NONE');
  assert.equal(brief(events, { commitExists: () => false }).material.gap, 'COMMIT_MISSING');
  const revised = [...events, event('task_revised', { taskId: 't', agent: A, reason: 'r', patch: { doneWhen: 'depois' } })];
  assert.equal(brief(revised).revisedAfterNote, true);
  assert.equal(brief(revised).task.doneWhen, 'depois');
});

test('checkpoint de outra época não apaga a lacuna de uma nota anterior', () => {
  const A = { type: 'codex', id: 'ana' };
  const B = { type: 'codex', id: 'bia' };
  let n = 0;
  const event = (type, fields) => ({ id: `e${n += 1}`, type, at: `2026-12-01T00:00:0${n}Z`, ...fields });
  const base = [
    event('task_drafted', { agent: A, task: { id: 't', title: 'T', objective: 'o', doneWhen: 'd', dependencies: [] },
      proposal: { id: 'p', taskId: 't', suggestedRank: 1 } }),
    event('proposal_approved', { proposalId: 'p', approvedBy: '@x', approvalRef: 'r' }),
    event('task_claimed', { taskId: 't', agent: A, claimEpoch: 1 }),
    event('task_impeded', { taskId: 't', agent: A, code: 'RELEASED', reason: 'devolvida',
      note: { next: 'continuar', git: { commit: 'c1', branch: 'main', clean: false } } }),
  ];
  const gapOf = (list) => taskBriefing(reduceTaskEvents(list), 't', { now: '2026-12-01T01:00:00Z', staleHours: 72 }).material.gap;

  assert.equal(gapOf(base), 'DIRTY_TREE');

  // Simétrico positivo: checkpoint posterior da MESMA época salva a árvore da nota.
  const sameEpoch = [
    ...base,
    event('checkpoint_armed', { taskId: 't', checkpoint: { epoch: 1, claimEpoch: 1, path: 'projects/p/checkpoints/t/1.enc' } }),
  ];
  assert.equal(gapOf(sameEpoch), 'NONE');

  // Negativo: outro agente assume (época 2) e arma checkpoint (ex.: cota baixa ou arm sem nota);
  // a cópia é da árvore de Bia, não da árvore suja de Ana.
  const nextEpoch = [
    ...base,
    event('task_impediment_cleared', { taskId: 't', agent: B }),
    event('checkpoint_armed', { taskId: 't', checkpoint: { epoch: 2, claimEpoch: 2, path: 'projects/p/checkpoints/t/2.enc' } }),
    event('task_claimed', { taskId: 't', agent: B, claimEpoch: 2 }),
  ];
  assert.equal(gapOf(nextEpoch), 'DIRTY_TREE');
});

// Projeto sem retrato: `files.handoff` nulo.
function withoutSnapshot(fixture) {
  const repo = fixture.consumer;
  const config = JSON.parse(repo.read('.agents/handoff.config.json'));
  config.files = { handoff: null };
  repo.write('.agents/handoff.config.json', JSON.stringify(config));
  repo.write('.agents/constraints.yaml', 'version: 1\nconstraints:\n  - id: trava-a\n    resumo: "decisão medida que parece defeito"\n    porque: "foi escolhida assim mesmo"\nretired: []\n');
  repo.git('add', '.agents');
  repo.git('commit', '-qm', 'sem retrato');
  repo.git('push', '-q', 'origin', 'main');
  return repo;
}

test('start sem retrato mostra a fila numa leitura só do ledger, e a tarefa pedida', () => {
  const fixture = taskFixture();
  try {
    const repo = withoutSnapshot(fixture);
    approve(repo.dir, JSON.parse(propose(repo, 'primeira', 1).out).proposalId);
    const shim = path.join(fixture.root, 'bin');
    const log = path.join(fixture.root, 'git.log');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const base = envWithoutGh();
    const env = { ...base, PATH: `${shim}${path.delimiter}${base.PATH}` };

    const text = runCli(repo.dir, ['start', '--task-id', 'primeira'], { env });
    assert.equal(text.code, 0, text.err);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'clone').length, 0);
    assert.match(text.out, /Próxima executável: primeira/);
    assert.match(text.out, /primeira verificada/);
    assert.doesNotMatch(text.out, /retrato/i);
    assert.ok(text.out.indexOf('LIVRE') < text.out.indexOf('Próxima executável'));

    const json = JSON.parse(runCli(repo.dir, ['start', '--json'], { env }).out);
    assert.equal(json.ledger.read, true);
    assert.equal(json.ledger.queue.next.id, 'primeira');
    assert.equal(json.detectors.snapshot_stale.fired, false);

    // Via protocolo remoto (file://), o start usa clone isolado (1 só) e devolve o mesmo resultado.
    fs.writeFileSync(log, '');
    const remoteJson = JSON.parse(runCli(repo.dir, ['start', '--task-id', 'primeira', '--json'], {
      env: { ...env, VIBECORA_LEDGER: `file://${fixture.bare}` },
    }).out);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'clone').length, 1);
    const localJson = JSON.parse(runCli(repo.dir, ['start', '--task-id', 'primeira', '--json'], { env }).out);
    assert.deepEqual(localJson.ledger, remoteJson.ledger);

    const away = path.join(fixture.root, 'outro');
    git(fixture.root, 'clone', '-q', git(repo.dir, 'remote', 'get-url', 'origin'), away);
    git(away, 'config', 'user.name', 'x');
    git(away, 'config', 'user.email', 'x@test.invalid');
    git(away, 'commit', '-q', '--allow-empty', '-m', 'trabalho alheio');
    git(away, 'push', '-q', 'origin', 'HEAD:refs/heads/alheia');
    const blocked = runCli(repo.dir, ['start', '--task-id', 'primeira'], { env });
    assert.equal(blocked.code, 1);
    assert.doesNotMatch(blocked.out, /Próxima executável/);
    assert.match(blocked.out, /primeira verificada/);

    const blockedJsonWithTask = runCli(repo.dir, ['start', '--task-id', 'primeira', '--json'], { env });
    assert.equal(blockedJsonWithTask.code, 1);
    const parsedBlockedWithTask = JSON.parse(blockedJsonWithTask.out);
    assert.equal(parsedBlockedWithTask.ledger.queue, undefined);
    assert.equal(parsedBlockedWithTask.ledger.briefing.task.id, 'primeira');

    // Bloqueado sem --task-id: não clona o ledger e não oferece fila em texto nem em --json.
    fs.writeFileSync(log, '');
    const blockedNoTask = runCli(repo.dir, ['start'], { env });
    assert.equal(blockedNoTask.code, 1);
    assert.match(blockedNoTask.out, /A fila aparece quando a abertura estiver livre/);
    assert.doesNotMatch(blockedNoTask.out, /Próxima executável/);
    const blockedNoTaskJson = runCli(repo.dir, ['start', '--json'], { env });
    assert.equal(blockedNoTaskJson.code, 1);
    assert.equal(JSON.parse(blockedNoTaskJson.out).ledger, undefined);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'clone').length, 0);
  } finally {
    fixture.cleanup();
  }
});

test('start e brief recusam --task-id vazio com ID_REQUIRED antes de clonar o ledger', () => {
  const fixture = taskFixture();
  try {
    const repo = withoutSnapshot(fixture);
    const shim = path.join(fixture.root, 'bin');
    const log = path.join(fixture.root, 'git.log');
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.mkdirSync(shim);
    fs.writeFileSync(log, '');
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const base = envWithoutGh();
    const env = { ...base, PATH: `${shim}${path.delimiter}${base.PATH}` };

    for (const argv of [
      ['start', '--task-id', ''],
      ['start', '--task-id', '   ', '--json'],
      ['start', '--task-id', '--json'],
      ['brief', '--task-id', ''],
      ['brief', '--task-id', '   ', '--json'],
      ['brief', '--task-id', '--json'],
    ]) {
      const result = runCli(repo.dir, argv, { env });
      assert.equal(result.code, 2, argv.join(' '));
      assert.match(result.err, /^ID_REQUIRED:/);
      if (argv.includes('--json')) {
        assert.equal(JSON.parse(result.out).refused.code, 'ID_REQUIRED');
      }
    }
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((line) => line === 'clone').length, 0);
  } finally {
    fixture.cleanup();
  }
});

test('brief de tarefa READY vista de outro clone indica task recover quando falta o commit local', () => {
  const { fixture, ana, bia, as, note } = anaStops({ withCopy: false });
  try {
    assert.equal(as(ana.dir, 'ana', 'unblock', '--task-id', 'alerta').code, 0);
    ana.git('add', 'src/alerta.mjs');
    ana.git('commit', '-qm', 'entrega alerta');
    const finished = as(ana.dir, 'ana', 'finish', '--task-id', 'alerta', '--claim-epoch', '1',
      ...note({ done: ['entregue'] }));
    assert.equal(finished.code, 0, finished.err);
    const text = runCli(bia, ['brief', '--task-id', 'alerta']).out;
    assert.match(text, /o commit da nota não está neste clone \(salvo como candidato; use task recover\)\./);
  } finally {
    fixture.cleanup();
  }
});

test('sem acesso ao ledger, a abertura mede o resto e diz que é parcial', () => {
  const fixture = taskFixture();
  try {
    const repo = withoutSnapshot(fixture);
    fs.renameSync(fixture.bare, `${fixture.bare}.fora`);
    const result = runCli(repo.dir, ['start'], { env: envWithoutGh() });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /PARCIAL/);
    const json = JSON.parse(runCli(repo.dir, ['start', '--json'], { env: envWithoutGh() }).out);
    assert.equal(json.ledger.read, false);
  } finally {
    fixture.cleanup();
  }
});

test('check sem retrato confere as travas, offline; new e finalize dizem que não se aplicam', () => {
  const fixture = taskFixture();
  try {
    const repo = withoutSnapshot(fixture);
    fs.renameSync(fixture.bare, `${fixture.bare}.fora`);
    assert.equal(runCli(repo.dir, ['check']).code, 0);
    assert.deepEqual(JSON.parse(runCli(repo.dir, ['check', '--json']).out), { ok: true, errors: [] });
    for (const command of ['new', 'finalize', 'brief']) {
      const result = runCli(repo.dir, [command]);
      assert.notEqual(result.code, 0);
      assert.match(result.err, /não usa retrato/);
    }
    assert.equal(runCli(repo.dir, ['audit'], { env: envWithoutGh() }).code, 0);
    repo.write('.agents/constraints.yaml', 'version: 1\nconstraints: []\nretired: []\n');
    repo.git('commit', '-qam', 'apaga a trava');
    const dropped = runCli(repo.dir, ['check']);
    assert.equal(dropped.code, 1);
    assert.match(dropped.err, /trava-a/);
  } finally {
    fixture.cleanup();
  }
});
