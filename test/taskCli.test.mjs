import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFile, execFileSync } from 'node:child_process';

import { CLI, runCli, tmpRepoWithRemote } from './helpers.mjs';

const agentArgs = (id) => ['--agent-type', 'codex', '--agent-id', id];

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vah-task-cli-'));
  const bare = path.join(root, 'ledger.git');
  const seed = path.join(root, 'seed');
  fs.mkdirSync(seed);
  git(root, 'init', '--bare', '-b', 'main', bare);
  git(seed, 'init', '-b', 'main');
  git(seed, 'config', 'user.name', 'test');
  git(seed, 'config', 'user.email', 'test@test.invalid');
  fs.writeFileSync(path.join(seed, 'schema-version'), '2\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'push', '-u', 'origin', 'main');

  const consumer = tmpRepoWithRemote();
  const keyFile = path.join(root, 'key');
  fs.writeFileSync(keyFile, `${crypto.randomBytes(32).toString('base64')}\n`, {
    mode: 0o600,
  });
  consumer.write(
    '.agents/handoff.config.json',
    `${JSON.stringify({
      version: 3,
      tasks: {
        enabled: true,
        project: 'chat-vibecora',
        ledger: bare,
        conductor: '@rafaspol',
        cacheDir: path.join(root, 'cache'),
        keyFile,
      },
    })}\n`,
  );
  consumer.git('add', '.agents/handoff.config.json');
  consumer.git('commit', '-qm', 'config task system');
  return {
    root,
    bare,
    consumer,
    cleanup() {
      assert.deepEqual(
        fs.readdirSync(root).filter(name => name.startsWith('cache.operation-')),
        [],
        'task commands must dispose their ledger snapshots, including reads and failures',
      );
      consumer.cleanup();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function propose(repo, id, rank, dependencies = []) {
  return runCli(repo.dir, [
    'task',
    'propose',
    'add',
    '--task-id',
    id,
    '--title',
    `Tarefa ${id}`,
    '--objective',
    `Fazer ${id}`,
    '--done-when',
    `${id} verificada`,
    '--suggested-rank',
    String(rank),
    '--reason',
    'descoberta objetiva',
    ...agentArgs('origin-agent'),
    ...dependencies.flatMap((dependency) => ['--depends-on', dependency]),
    '--json',
  ]);
}

function claimCandidate(fixture) {
  const repo = fixture.consumer;
  const proposal = JSON.parse(propose(repo, 'candidate', 1).out);
  assert.equal(runCli(repo.dir, ['task', 'approve', proposal.proposalId,
    '--approval-ref', 'test:approved', '--approval-summary', 'aprovado no teste']).code, 0);
  assert.equal(runCli(repo.dir, ['task', 'next', ...agentArgs('agent-a'),
    '--quota-remaining', '80']).code, 0);
  return ['task', 'finish', '--task-id', 'candidate', ...agentArgs('agent-a'),
    '--claim-epoch', '1', '--json'];
}

test('ready persists only private ref, repeats safely, recovers after clone deletion', () => {
  const fixture = setup();
  try {
    const args = claimCandidate(fixture);
    const before = git(fixture.consumer.bare, 'show-ref');
    const finished = runCli(fixture.consumer.dir, args);
    assert.equal(finished.code, 0, finished.err);
    const result = JSON.parse(finished.out);
    assert.equal(result.candidate.repository, fixture.consumer.bare);
    assert.equal(git(fixture.consumer.bare, 'rev-parse', result.candidate.ref), result.candidateCommit);
    const list = () => JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
    const count = list().priorities[0].readyAt;
    assert.equal(runCli(fixture.consumer.dir, args).code, 0);
    assert.equal(list().priorities[0].readyAt, count);
    assert.equal(git(fixture.consumer.bare, 'show-ref').split('\n')
      .filter(line => !line.includes('refs/vibecora/')).join('\n'), before);
    const config = fs.readFileSync(path.join(fixture.consumer.dir, '.agents/handoff.config.json'));
    fs.rmSync(fixture.consumer.dir, { recursive: true, force: true });
    const fresh = path.join(fixture.root, 'fresh');
    git(fixture.root, 'clone', fixture.consumer.bare, fresh);
    fs.mkdirSync(path.join(fresh, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(fresh, '.agents/handoff.config.json'), config);
    const recovered = runCli(fresh, ['task', 'recover', '--task-id', 'candidate',
      '--candidate-repository', fixture.consumer.bare, '--json']);
    assert.equal(recovered.code, 0, recovered.err);
    assert.equal(git(fresh, 'rev-parse', 'FETCH_HEAD'), result.candidateCommit);
    assert.equal(runCli(fresh, ['task', 'recover', '--task-id', 'candidate',
      '--candidate-repository', fixture.consumer.bare]).code, 0);
    assert.equal(runCli(fresh, ['task', 'recover', '--task-id', 'candidate',
      '--candidate-repository', fixture.bare]).code, 2);
  } finally { fixture.cleanup(); }
});

test('dirty, stale epoch and denied push never ready or push main/tags', () => {
  const fixture = setup();
  try {
    const args = claimCandidate(fixture);
    const before = git(fixture.consumer.bare, 'show-ref');
    fixture.consumer.write('dirty', 'dirty');
    assert.equal(runCli(fixture.consumer.dir, args).code, 2);
    fs.unlinkSync(path.join(fixture.consumer.dir, 'dirty'));
    const stale = [...args];
    stale[stale.indexOf('--claim-epoch') + 1] = '2';
    assert.equal(runCli(fixture.consumer.dir, stale).code, 2);
    const wrongOwner = [...args];
    wrongOwner[wrongOwner.indexOf('--agent-id') + 1] = 'not-the-owner';
    assert.equal(runCli(fixture.consumer.dir, wrongOwner).code, 2);
    assert.equal(git(fixture.consumer.bare, 'show-ref'), before);
    fs.writeFileSync(path.join(fixture.consumer.bare, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const denied = runCli(fixture.consumer.dir, args);
    assert.equal(denied.code, 2);
    assert.equal(git(fixture.consumer.bare, 'show-ref'), before);
    const board = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
    assert.equal(board.priorities[0].status, 'active');
  } finally { fixture.cleanup(); }
});

test('successful push without surviving remote confirmation never records ready', () => {
  const fixture = setup();
  try {
    const args = claimCandidate(fixture);
    fs.writeFileSync(path.join(fixture.consumer.bare, 'hooks/post-receive'),
      '#!/bin/sh\nwhile read old new ref; do git update-ref -d "$ref"; done\n', { mode: 0o755 });
    const result = runCli(fixture.consumer.dir, args);
    assert.equal(result.code, 2);
    assert.match(result.err, /não confirmado/);
    const board = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
    assert.equal(board.priorities[0].status, 'active');
    assert.equal(board.priorities[0].candidate, undefined);
  } finally { fixture.cleanup(); }
});

test('CLI equivalent integration rejects failures without events then records verified done', () => {
  const fixture = setup();
  try {
    const finish = claimCandidate(fixture);
    const repo = fixture.consumer;
    repo.git('checkout', '-qb', 'candidate');
    repo.write('feature.txt', 'feature\n');
    repo.git('add', '.');
    repo.git('commit', '-qm', 'feature');
    const ready = runCli(repo.dir, finish);
    assert.equal(ready.code, 0, ready.err);
    const candidateCommit = JSON.parse(ready.out).candidateCommit;
    repo.git('checkout', '-q', 'main');
    repo.write('unrelated.txt', 'other\n');
    repo.git('add', '.');
    repo.git('commit', '-qm', 'unrelated');
    const unrelated = repo.git('rev-parse', 'HEAD');
    const args = ['task', 'finish', '--task-id', 'candidate', '--integrated',
      '--integration-main-ref', 'refs/heads/main', '--json'];
    const ledgerBefore = git(fixture.bare, 'rev-parse', 'main');
    for (const extra of [
      [],
      ['--integrated-commit', unrelated],
      ['--integrated-commit', unrelated, '--integration-evidence', 'review:x'],
      ['--integrated-commit', candidateCommit, '--integration-evidence', 'review:x'],
    ]) {
      const failed = runCli(repo.dir, [...args, ...extra]);
      assert.equal(failed.code, 2, failed.out);
      assert.equal(git(fixture.bare, 'rev-parse', 'main'), ledgerBefore);
    }
    repo.git('cherry-pick', candidateCommit);
    const integratedCommit = repo.git('rev-parse', 'HEAD');
    const done = runCli(repo.dir, [...args, '--integrated-commit', integratedCommit,
      '--integration-evidence', 'review:approved']);
    assert.equal(done.code, 0, done.err);
    const integration = JSON.parse(done.out).integration;
    assert.equal(integration.candidateCommit, candidateCommit);
    assert.equal(integration.integratedCommit, integratedCommit);
    assert.equal(integration.mainTip, integratedCommit);
    assert.equal(integration.mode, 'patch-equivalent');
    const board = JSON.parse(runCli(repo.dir, ['task', 'list', '--json']).out);
    assert.deepEqual(board.history[0].integration, integration);
    const projection = JSON.parse(git(fixture.bare, 'show', 'main:projects/chat-vibecora/board.json'));
    assert.deepEqual(projection.history[0].integration, integration);
  } finally { fixture.cleanup(); }
});

test('CLI mantém rascunho fora da fila até aprovação referenciada', () => {
  const fixture = setup();
  const proposed = propose(fixture.consumer, 'task-a', 1);
  assert.equal(proposed.code, 0, proposed.err);
  const proposal = JSON.parse(proposed.out);
  assert.equal(proposal.approvalRequired, true);
  assert.deepEqual(proposal.origin.agent, {
    type: 'codex',
    id: 'origin-agent',
  });

  const before = runCli(fixture.consumer.dir, ['task', 'list', '--json']);
  assert.equal(JSON.parse(before.out).priorities.length, 0);
  assert.equal(JSON.parse(before.out).drafts[0].id, 'task-a');
  assert.equal(JSON.parse(before.out).drafts[0].ageDays, 0);
  assert.equal(
    JSON.parse(before.out).drafts[0].origin.agent.id,
    'origin-agent',
  );
  const human = runCli(fixture.consumer.dir, ['task', 'list']);
  assert.match(human.out, /origem \d{4}-\d{2}-\d{2} · 0d · codex:origin-a/);

  const missing = runCli(fixture.consumer.dir, [
    'task',
    'approve',
    proposal.proposalId,
  ]);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /approval-ref/);

  const approved = runCli(fixture.consumer.dir, [
    'task',
    'approve',
    proposal.proposalId,
    '--approval-ref',
    'thread:approved-by-rafaspol', '--approval-summary', 'aprovado no teste',
    '--json',
  ]);
  assert.equal(approved.code, 0, approved.err);
  const approvedTask = JSON.parse(approved.out).board.priorities[0];
  assert.equal(approvedTask.id, 'task-a');
  assert.ok(approvedTask.queuedAt);
  fixture.cleanup();
});

test('CLI recusa proposta com motivo e referência, e a recusa aparece no task list', () => {
  const fixture = setup();
  const proposal = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);

  const noRef = runCli(fixture.consumer.dir, [
    'task', 'reject', proposal.proposalId, '--reason', 'duplicada',
  ]);
  assert.equal(noRef.code, 2);
  assert.match(noRef.err, /rejection-ref/);
  const noReason = runCli(fixture.consumer.dir, [
    'task', 'reject', proposal.proposalId, '--rejection-ref', 'thread:nao',
  ]);
  assert.equal(noReason.code, 2);
  assert.match(noReason.err, /--reason/);

  const rejected = runCli(fixture.consumer.dir, [
    'task', 'reject', proposal.proposalId,
    '--rejection-ref', 'thread:rejected-by-rafaspol',
    '--reason', 'duplica outra tarefa',
    '--json',
  ]);
  assert.equal(rejected.code, 0, rejected.err);
  assert.equal(JSON.parse(rejected.out).rejection.reason, 'duplica outra tarefa');

  const listed = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
  assert.deepEqual(listed.drafts, []);
  assert.deepEqual(listed.pendingProposals, []);
  assert.equal(listed.history[0].status, 'rejected');
  assert.deepEqual(listed.rejectedProposals[0].rejection.by, '@rafaspol');
  const human = runCli(fixture.consumer.dir, ['task', 'list']);
  assert.match(
    human.out,
    /Recusas:\n  proposal-\d+: add task-a recusada em \d{4}-\d{2}-\d{2} por @rafaspol \(thread:rejected-by-rafaspol\): duplica outra tarefa/,
  );

  const again = runCli(fixture.consumer.dir, [
    'task', 'approve', proposal.proposalId, '--approval-ref', 'thread:mudou-de-ideia', '--approval-summary', 'aprovado no teste',
  ]);
  assert.equal(again.code, 2);
  assert.match(again.err, /já foi decidida/);
  fixture.cleanup();
});

test('task next pula prioridade bloqueada, arma em 20% e não arma em 21%', () => {
  const fixture = setup();
  const taskB = JSON.parse(propose(fixture.consumer, 'task-b', 1).out);
  runCli(fixture.consumer.dir, [
    'task',
    'approve',
    taskB.proposalId,
    '--approval-ref',
    'thread:b', '--approval-summary', 'aprovado no teste',
  ]);
  const taskA = JSON.parse(propose(fixture.consumer, 'task-a', 1, ['task-b']).out);
  runCli(fixture.consumer.dir, [
    'task',
    'approve',
    taskA.proposalId,
    '--approval-ref',
    'thread:a', '--approval-summary', 'aprovado no teste',
  ]);

  const high = runCli(fixture.consumer.dir, [
    'task',
    'next',
    ...agentArgs('agent-a'),
    '--quota-remaining',
    '21',
    '--context-remaining',
    '80',
    '--json',
  ]);
  assert.equal(high.code, 0, high.err);
  assert.equal(JSON.parse(high.out).task.id, 'task-b');
  assert.equal(JSON.parse(high.out).decision.arm, false);

  const ready = runCli(fixture.consumer.dir, [
    'task',
    'finish',
    '--task-id',
    'task-b',
    ...agentArgs('agent-a'),
    '--claim-epoch',
    '1',
    '--json',
  ]);
  assert.equal(ready.code, 0, ready.err);
  const integrate = runCli(fixture.consumer.dir, [
    'task',
    'finish',
    '--task-id',
    'task-b',
    '--integrated',
    '--integration-main-ref', 'refs/heads/main',
  ]);
  assert.equal(integrate.code, 0, integrate.err);
  const history = runCli(fixture.consumer.dir, ['task', 'list']);
  assert.match(history.out, /Histórico:/);
  assert.match(history.out, /task-b — Tarefa task-b \[done\]/);
  assert.match(history.out, /implementada por codex:agent-a/);

  const low = runCli(fixture.consumer.dir, [
    'task',
    'next',
    ...agentArgs('agent-b'),
    '--quota-remaining',
    '20',
    '--context-remaining',
    '80',
    '--json',
  ]);
  assert.equal(low.code, 0, low.err);
  assert.equal(JSON.parse(low.out).task.id, 'task-a');
  assert.equal(JSON.parse(low.out).decision.arm, true);
  assert.ok(JSON.parse(low.out).checkpoint.path.endsWith('/task-a/1.enc'));
  fixture.cleanup();
});

test('medição é reutilizada por quinze minutos sem novo input', () => {
  const fixture = setup();
  const task = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);
  runCli(fixture.consumer.dir, [
    'task',
    'approve',
    task.proposalId,
    '--approval-ref',
    'thread:a', '--approval-summary', 'aprovado no teste',
  ]);
  const first = runCli(fixture.consumer.dir, [
    'task',
    'next',
    ...agentArgs('agent-a'),
    '--quota-remaining',
    '21',
    '--json',
  ]);
  assert.equal(first.code, 0, first.err);
  const cache = path.join(fixture.root, 'cache.measurements');
  const [file, ...others] = fs.readdirSync(cache);
  assert.deepEqual(others, []);
  const measured = JSON.parse(fs.readFileSync(path.join(cache, file), 'utf8'));
  assert.equal(measured.quotaRemainingPercent, 21);
  const secondTask = JSON.parse(propose(fixture.consumer, 'task-b', 2).out);
  runCli(fixture.consumer.dir, [
    'task', 'approve', secondTask.proposalId, '--approval-ref', 'thread:b', '--approval-summary', 'aprovado no teste',
  ]);
  const second = runCli(fixture.consumer.dir, [
    'task', 'next', ...agentArgs('agent-b'), '--json',
  ]);
  assert.equal(second.code, 0, second.err);
  assert.equal(JSON.parse(second.out).measurement.cached, false);
  assert.equal(JSON.parse(second.out).measurement.quotaRemainingPercent, null,
    'quem não informa a cota não herda a de outro agente');
  const thirdTask = JSON.parse(propose(fixture.consumer, 'task-c', 3).out);
  runCli(fixture.consumer.dir, [
    'task', 'approve', thirdTask.proposalId, '--approval-ref', 'thread:c', '--approval-summary', 'aprovado no teste',
  ]);
  const third = JSON.parse(runCli(fixture.consumer.dir, [
    'task', 'next', ...agentArgs('agent-a'), '--json',
  ]).out);
  assert.equal(third.measurement.cached, true);
  assert.equal(third.measurement.quotaRemainingPercent, 21);
  fixture.cleanup();
});

test('adiada continua na fila, bloqueada, e não cobra o condutor', () => {
  const fixture = setup();
  try {
    const { dir } = fixture.consumer;
    const task = (...args) => runCli(dir, ['task', ...args, '--json']);
    const proposal = JSON.parse(propose(fixture.consumer, 'depois', 1).out);
    task('approve', proposal.proposalId, '--approval-ref', 'thread:a', '--approval-summary', 'aprovado no teste');

    const semMotivo = task('block', '--task-id', 'depois', '--code', 'DEFERRED');
    assert.equal(JSON.parse(semMotivo.out).refused.code, 'REASON_REQUIRED');
    assert.equal(JSON.parse(task('list').out).priorities[0].impediment, null, 'a recusa não grava');

    task('block', '--task-id', 'depois', '--code', 'CONDUCTOR', '--reason', 'Adiada em thread:b');
    assert.equal(task('block', '--task-id', 'depois', '--code', 'DEFERRED').code, 0, 'recodificar aproveita o motivo');

    const [item] = JSON.parse(task('list').out).priorities;
    assert.deepEqual([item.status, item.blockers.code, item.blockers.impediment],
      ['approved', 'DEFERRED', 'Adiada em thread:b']);
    const waiting = JSON.parse(task('list', '--waiting', 'conductor').out);
    assert.deepEqual([waiting.tasks, waiting.deferred], [[], ['depois']]);
    const text = runCli(dir, ['task', 'list', '--waiting', 'conductor']).out;
    assert.match(text, /Esperam o condutor: 0/);
    assert.match(text, /Adiadas: 1/);
    assert.notEqual(task('next', ...agentArgs('agent-a')).code, 0);
    assert.equal(JSON.parse(task('claim', '--task-id', 'depois', ...agentArgs('agent-a')).out).refused.code, 'IMPEDED');
  } finally {
    fixture.cleanup();
  }
});

test('nota de passagem vai no comando do titular, com o Git medido, ou nada é gravado', () => {
  const fixture = setup();
  try {
    const repo = fixture.consumer;
    const finishArgs = claimCandidate(fixture);
    const events = () => git(fixture.bare, 'show', 'main:projects/chat-vibecora/events.jsonl').split('\n').map(JSON.parse);
    const note = (value) => {
      const file = path.join(fixture.root, 'nota.json');
      fs.writeFileSync(file, JSON.stringify(value));
      return ['--note', file];
    };
    const task = (id, ...args) => runCli(repo.dir, ['task', ...args, ...agentArgs(id), '--json']);
    const block = ['block', '--task-id', 'candidate', '--code', 'EXTERNAL', '--reason', 'espera'];
    const refusal = (result) => JSON.parse(result.out).refused.code;
    const before = events().length;

    assert.equal(refusal(task('agent-a', ...block, '--claim-epoch', '1', ...note({ done: ['x'] }))), 'NOTE_INVALID');
    assert.equal(refusal(task('agent-a', ...block, '--claim-epoch', '1', '--note', '')), 'NOTE_INVALID');
    assert.equal(refusal(task('agent-a', ...block, '--claim-epoch', '2', ...note({ next: 'x' }))), 'NOT_YOURS');
    assert.equal(refusal(task('agent-a', ...block, ...note({ next: 'x' }))), 'NOT_YOURS');
    assert.equal(refusal(task('agent-b', ...block, '--claim-epoch', '1', ...note({ next: 'x' }))), 'NOT_YOURS');
    assert.equal(refusal(task('agent-a', 'unblock', '--task-id', 'candidate', ...note({ next: 'x' }))), 'NOTE_INVALID');
    assert.equal(events().length, before, 'recusa não grava nada');

    repo.write('rascunho.txt', 'x');
    assert.equal(task('agent-a', 'arm', '--claim-epoch', '1', ...note({ next: 'armar' })).code, 0);
    assert.equal(task('agent-a', ...block, '--claim-epoch', '1', ...note({ next: 'bloquear' })).code, 0);
    fs.rmSync(path.join(repo.dir, 'rascunho.txt'));
    assert.equal(runCli(repo.dir, ['task', 'unblock', '--task-id', 'candidate']).code, 0);
    assert.equal(runCli(repo.dir, [...finishArgs, ...note({ done: ['entregue'] })]).code, 0);
    assert.equal(runCli(repo.dir, [...finishArgs, ...note({ done: ['entregue'] })]).code, 0, 'repetir igual é seguro');
    const other = runCli(repo.dir, [...finishArgs, ...note({ done: ['outra'] })]);
    assert.equal(refusal(other), 'NOTE_INVALID');

    const commit = repo.git('rev-parse', 'HEAD');
    const measured = (clean) => ({ commit, branch: repo.git('branch', '--show-current'), clean });
    assert.deepEqual(events().filter((event) => event.note).map(({ type, note: value }) => [type, value]), [
      ['checkpoint_armed', { next: 'armar', git: measured(false) }],
      ['task_impeded', { next: 'bloquear', git: measured(false) }],
      ['task_ready', { done: ['entregue'], git: measured(true) }],
    ]);
  } finally {
    fixture.cleanup();
  }
});

test('task resume transfere o claim e restaura em worktree isolada', () => {
  const fixture = setup();
  const task = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);
  runCli(fixture.consumer.dir, [
    'task',
    'approve',
    task.proposalId,
    '--approval-ref',
    'thread:a', '--approval-summary', 'aprovado no teste',
  ]);
  fixture.consumer.write('notes/continuar.txt', 'estado preventivo\n');
  const claimed = runCli(fixture.consumer.dir, [
    'task',
    'next',
    ...agentArgs('agent-a'),
    '--quota-remaining',
    '20',
    '--json',
  ]);
  assert.equal(claimed.code, 0, claimed.err);

  const preview = runCli(fixture.consumer.dir, ['task', 'resume', '--json']);
  assert.deepEqual(JSON.parse(preview.out).resumable[0].owner, {
    type: 'codex',
    id: 'agent-a',
  });

  const destination = path.join(fixture.root, 'resumed');
  const resumed = runCli(fixture.consumer.dir, [
    'task',
    'resume',
    '--approval-ref', 'test:transfer', '--approval-summary', 'pode assumir',
    '--claim',
    'task-a',
    ...agentArgs('agent-b'),
    '--destination',
    destination,
    '--json',
  ]);
  assert.equal(resumed.code, 0, resumed.err);
  const result = JSON.parse(resumed.out);
  assert.deepEqual(result.owner, { type: 'codex', id: 'agent-b' });
  assert.equal(result.claimEpoch, 2);
  assert.equal(
    fs.readFileSync(path.join(destination, 'notes/continuar.txt'), 'utf8'),
    'estado preventivo\n',
  );
  fixture.consumer.git('worktree', 'remove', '--force', destination);
  fixture.cleanup();
});

test('proposta nova sem identidade falha antes de escrever no ledger', () => {
  const fixture = setup();
  const env = { ...process.env };
  delete env.VIBECORA_AGENT_TYPE;
  delete env.VIBECORA_AGENT_ID;
  delete env.CODEX_THREAD_ID;
  const result = runCli(
    fixture.consumer.dir,
    [
      'task',
      'propose',
      'add',
      '--task-id',
      'sem-origem',
      '--title',
      'Sem origem',
      '--objective',
      'Não gravar',
      '--done-when',
      'Nunca',
      '--suggested-rank',
      '1',
      '--reason',
      'teste',
    ],
    { env },
  );
  assert.equal(result.code, 2);
  assert.match(result.err, /Identidade do agente indisponível/);
  const list = JSON.parse(
    runCli(fixture.consumer.dir, ['task', 'list', '--json']).out,
  );
  assert.equal(list.drafts.length, 0);
  fixture.cleanup();
});

test('task block e unblock registram impedimento sem mudar a posição', () => {
  const fixture = setup();
  const task = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);
  runCli(fixture.consumer.dir, [
    'task',
    'approve',
    task.proposalId,
    '--approval-ref',
    'thread:a', '--approval-summary', 'aprovado no teste',
  ]);
  const blocked = runCli(fixture.consumer.dir, [
    'task',
    'block',
    '--code', 'EXTERNAL',
    '--task-id',
    'task-a',
    '--reason',
    'aguarda decisão',
  ]);
  assert.equal(blocked.code, 0, blocked.err);
  const during = JSON.parse(
    runCli(fixture.consumer.dir, ['task', 'list', '--json']).out,
  );
  assert.equal(during.priorities[0].rank, 1);
  assert.equal(during.blockedPriorities[0].id, 'task-a');
  const unblocked = runCli(fixture.consumer.dir, [
    'task',
    'unblock',
    '--task-id',
    'task-a',
  ]);
  assert.equal(unblocked.code, 0, unblocked.err);
  const after = JSON.parse(
    runCli(fixture.consumer.dir, ['task', 'list', '--json']).out,
  );
  assert.equal(after.nextExecutable.id, 'task-a');
  fixture.cleanup();
});

test('task list --json lido por pipe sai inteiro acima de 64 KB', () => {
  const fixture = setup();
  const seed = path.join(fixture.root, 'seed');
  const project = path.join(seed, 'projects', 'chat-vibecora');
  fs.mkdirSync(project, { recursive: true });
  const long = 'objetivo longo '.repeat(40);
  const events = Array.from({ length: 200 }, (_, index) => ({
    id: `seed-${index}`,
    type: 'task_drafted',
    at: '2026-09-24T00:00:00Z',
    agent: { type: 'codex', id: 'seed-agent' },
    task: {
      id: `tarefa-${index}`,
      title: `Tarefa ${index}`,
      objective: `${long}${index}`,
      doneWhen: `tarefa-${index} verificada`,
      dependencies: [],
      suggestedRank: 1,
      roadmapRef: null,
    },
    proposal: { id: `proposal-${index}`, kind: 'add', taskId: `tarefa-${index}`, suggestedRank: 1, reason: 'volume' },
  }));
  fs.writeFileSync(
    path.join(project, 'events.jsonl'),
    `${events.map((item) => JSON.stringify(item)).join('\n')}\n`,
  );
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'volume');
  git(seed, 'push', 'origin', 'main');

  const listed = runCli(fixture.consumer.dir, ['task', 'list', '--json']);
  assert.equal(listed.code, 0, listed.err);
  assert.ok(Buffer.byteLength(listed.out) > 65536, `saída de ${Buffer.byteLength(listed.out)} bytes`);
  assert.equal(JSON.parse(listed.out).drafts.length, 200);
  fixture.cleanup();
});

test('approve grava quem registrou e a base, e a listagem diz que foi declarada', () => {
  const fixture = setup();
  const proposal = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);

  const semResumo = runCli(fixture.consumer.dir, [
    'task', 'approve', proposal.proposalId, '--approval-ref', 'rafaspol:quiz-1',
    ...agentArgs('registrador'),
  ]);
  assert.notEqual(semResumo.code, 0);
  assert.match(semResumo.err, /--approval-summary/);

  const aprovado = runCli(fixture.consumer.dir, [
    'task', 'approve', proposal.proposalId, '--approval-ref', 'rafaspol:quiz-1',
    '--approval-summary', 'Aceito', ...agentArgs('registrador'), '--json',
  ]);
  assert.equal(aprovado.code, 0, aprovado.err);
  const tarefa = JSON.parse(aprovado.out).board.priorities[0];
  assert.equal(tarefa.approval.basis, 'conversation');
  assert.deepEqual(tarefa.approval.recordedBy, { type: 'codex', id: 'registrador' });
  assert.equal(tarefa.approval.summary, 'Aceito');
  assert.equal(tarefa.approval.legacy, false);

  const lista = runCli(fixture.consumer.dir, ['task', 'list']);
  assert.match(lista.out, /task-a .* · aprovação declarada \(conversa; codex:registra\)/);
  fixture.cleanup();
});

test('approve por documento confere o arquivo no ledger e não ressalva', () => {
  const fixture = setup();
  const proposal = JSON.parse(propose(fixture.consumer, 'task-a', 1).out);

  const ausente = runCli(fixture.consumer.dir, [
    'task', 'approve', proposal.proposalId,
    '--approval-ref', 'ledger:projects/chat-vibecora/approvals/a.md', '--approval-summary', 'aprovado no teste',
  ]);
  assert.notEqual(ausente.code, 0);
  assert.match(ausente.err, /não existe no ledger/);

  // O documento entra no ledger como qualquer registro do condutor.
  const seed = path.join(fixture.root, 'seed');
  git(seed, 'pull', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(seed, 'projects/chat-vibecora/approvals'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'projects/chat-vibecora/approvals/a.md'), 'aprovado\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'aprovação');
  git(seed, 'push', '-q', 'origin', 'main');

  const aprovado = runCli(fixture.consumer.dir, [
    'task', 'approve', proposal.proposalId,
    '--approval-ref', 'ledger:projects/chat-vibecora/approvals/a.md', '--approval-summary', 'aprovado no teste', '--json',
  ]);
  assert.equal(aprovado.code, 0, aprovado.err);
  const tarefa = JSON.parse(aprovado.out).board.priorities[0];
  assert.equal(tarefa.approval.basis, 'document');
  assert.equal(tarefa.approval.recordedBy, null);

  const lista = runCli(fixture.consumer.dir, ['task', 'list']);
  assert.doesNotMatch(lista.out, /aprovação declarada/);
  fixture.cleanup();
});

test('revise real em ledger isolado: gate de leitores, texto vigente e append-only', () => {
  const fixture = setup();
  try {
    const repo = fixture.consumer;
    claimCandidate(fixture);
    const ledgerHead = () => git(fixture.bare, 'rev-parse', 'main');
    const events = () => git(fixture.bare, 'show', 'main:projects/chat-vibecora/events.jsonl');
    const original = events();
    const before = ledgerHead();
    const args = ['task', 'revise', '--task-id', 'candidate', '--objective', 'Objetivo vigente',
      '--kind', 'editorial', '--reason', 'Esclarecimento autorizado', ...agentArgs('agent-a'), '--json'];
    const blocked = runCli(repo.dir, args);
    assert.equal(blocked.code, 2);
    assert.match(blocked.err, /todos os leitores/);
    assert.equal(ledgerHead(), before);
    const config = JSON.parse(repo.read('.agents/handoff.config.json'));
    config.tasks.revisionsEnabled = true;
    repo.write('.agents/handoff.config.json', JSON.stringify(config));
    const wrong = [...args]; wrong[wrong.indexOf('--agent-id') + 1] = 'agent-b';
    assert.equal(runCli(repo.dir, wrong).code, 2);
    assert.equal(ledgerHead(), before);
    const result = runCli(repo.dir, args);
    assert.equal(result.code, 0, result.err);
    const changed = JSON.parse(result.out).task;
    assert.equal(changed.objective, 'Objetivo vigente');
    assert.equal(changed.doneWhen, 'candidate verificada');
    assert.equal(changed.owner.id, 'agent-a');
    assert.equal(changed.status, 'active');
    assert.equal(changed.claimEpoch, 1);
    assert.ok(events().startsWith(original + '\n'));
    assert.equal(events().split('\n').length, original.split('\n').length + 1);
    const list = runCli(repo.dir, ['task', 'list', '--json']);
    assert.equal(JSON.parse(list.out).priorities[0].objective, 'Objetivo vigente');
    assert.match(runCli(repo.dir, ['task', 'list']).out, /Objetivo vigente/);
    assert.match(git(fixture.bare, 'show', 'main:projects/chat-vibecora/BOARD.md'), /Objetivo vigente/);
    const revisedHead = ledgerHead();
    assert.equal(runCli(repo.dir, args).code, 2); // não gera revisão vazia
    assert.equal(ledgerHead(), revisedHead);
  } finally { fixture.cleanup(); }
});

test('revise de tarefa autorizada declara o tipo, e escopo exige aprovação', () => {
  const fixture = setup();
  try {
    const repo = fixture.consumer;
    const config = JSON.parse(repo.read('.agents/handoff.config.json'));
    config.tasks.revisionsEnabled = true;
    repo.write('.agents/handoff.config.json', JSON.stringify(config));
    const ledgerHead = () => git(fixture.bare, 'rev-parse', 'main');
    const revise = (...extra) => runCli(repo.dir, ['task', 'revise', '--task-id', 'candidate',
      '--reason', 'motivo', ...agentArgs('agent-a'), '--json', ...extra]);
    const last = (result) => {
      assert.equal(result.code, 0, result.err);
      return JSON.parse(result.out).task.lastRevision;
    };

    const { proposalId } = JSON.parse(propose(repo, 'candidate', 1).out);
    assert.equal(last(revise('--objective', 'Rascunho livre')).kind, undefined);
    assert.equal(runCli(repo.dir, ['task', 'approve', proposalId,
      '--approval-ref', 'test:ok', '--approval-summary', 'aprovado']).code, 0);

    const before = ledgerHead();
    for (const [extra, message] of [
      [['--objective', 'Outro'], /exige --kind/],
      [['--done-when', 'Outro'], /exige --kind/],
      [['--objective', 'Outro', '--approval-ref', 'test:x', '--approval-summary', 'sim'], /exige --kind/],
      [['--objective', 'Outro', '--kind', 'scope'], /exige --approval-ref/],
      [['--title', 'Outro', '--kind', 'scope'], /exige --approval-ref/],
      [['--objective', 'Outro', '--kind', 'escopo'], /Tipo de revisão inválido/],
    ]) {
      const refused = revise(...extra);
      assert.equal(refused.code, 2, extra.join(' '));
      assert.match(refused.err, message);
    }
    assert.equal(ledgerHead(), before);

    assert.equal(last(revise('--title', 'Só o título')).kind, undefined);
    assert.equal(last(revise('--objective', 'Mais claro', '--kind', 'editorial')).kind, 'editorial');
    assert.match(runCli(repo.dir, ['task', 'list']).out, /Última revisão: editorial · .*codex:agent-a/);
    const scoped = last(revise('--done-when', 'Critério maior', '--kind', 'scope',
      '--approval-ref', 'test:scope', '--approval-summary', 'ampliar o critério'));
    assert.equal(scoped.kind, 'scope');
    assert.equal(scoped.approval.ref, 'test:scope');
    assert.match(git(fixture.bare, 'show', 'main:projects/chat-vibecora/BOARD.md'), /Última revisão: scope/);
  } finally { fixture.cleanup(); }
});

function approvedQueue(fixture, ...tasks) {
  for (const [index, [id, dependencies]] of tasks.entries()) {
    const { proposalId } = JSON.parse(propose(fixture.consumer, id, index + 1, dependencies).out);
    assert.equal(runCli(fixture.consumer.dir, ['task', 'approve', proposalId,
      '--approval-ref', 'test:ok', '--approval-summary', 'aprovado']).code, 0);
  }
}

function setTasks(fixture, values) {
  const config = JSON.parse(fixture.consumer.read('.agents/handoff.config.json'));
  Object.assign(config.tasks, values);
  fixture.consumer.write('.agents/handoff.config.json', JSON.stringify(config));
}

const taskAs = (fixture, agent, ...args) =>
  runCli(fixture.consumer.dir, ['task', ...args, ...agentArgs(agent), '--json']);

test('claim por id escolhe ou recusa com código, sem mudar a fila', () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['primeira'], ['segunda'], ['presa', ['primeira']], ['impedida']);
    assert.equal(taskAs(fixture, 'a', 'block', '--task-id', 'impedida', '--code', 'CONDUCTOR', '--reason', 'falta algo').code, 0);
    const head = () => git(fixture.bare, 'rev-parse', 'main');
    const before = head();
    for (const [code, ...args] of [
      ['USE_CLAIM', 'next', '--task-id', 'segunda'],
      ['NOT_FOUND', 'claim', '--task-id', 'nenhuma'],
      ['DEPENDENCY', 'claim', '--task-id', 'presa'],
      ['IMPEDED', 'claim', '--task-id', 'impedida'],
      ['REASON_REQUIRED', 'claim', '--task-id', 'segunda'],
    ]) {
      const refused = taskAs(fixture, 'a', ...args);
      assert.equal(refused.code, 2);
      assert.equal(JSON.parse(refused.out).refused.code, code);
    }
    assert.equal(head(), before);

    const claimed = taskAs(fixture, 'a', 'claim', '--task-id', 'segunda', '--reason', 'não usa o aparelho');
    assert.equal(claimed.code, 0, claimed.err);
    const result = JSON.parse(claimed.out);
    assert.deepEqual(result.choice, { reason: 'não usa o aparelho', ahead: 'primeira' });
    assert.equal(result.task.status, 'active');
    assert.equal(result.task.owner.id, 'a');
    const list = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
    assert.deepEqual(list.priorities.map((task) => task.id), ['primeira', 'segunda', 'presa', 'impedida']);
    assert.equal(JSON.parse(taskAs(fixture, 'a', 'claim', '--task-id', 'segunda').out).refused.code, 'ALREADY_YOURS');
    assert.equal(taskAs(fixture, 'b', 'claim', '--task-id', 'primeira').code, 0); // a primeira dispensa motivo
  } finally { fixture.cleanup(); }
});

test('tarefa de outro só é assumida se parada ou com aprovação, e a perda fica registrada', () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['tarefa']);
    assert.equal(taskAs(fixture, 'a', 'next', '--quota-remaining', '80').code, 0);
    const take = (agent, ...extra) => taskAs(fixture, agent, 'claim', '--task-id', 'tarefa', ...extra);
    const code = (result) => JSON.parse(result.out).refused?.code;

    assert.equal(code(take('b')), 'OWNER_ACTIVE');
    const approved = JSON.parse(take('b', '--approval-ref', 'test:troca', '--approval-summary', 'b assume').out);
    assert.equal(approved.claimEpoch, 2);
    assert.equal(approved.takeover.basis, 'approval');
    assert.equal(approved.takeover.material, 'none');
    assert.deepEqual(approved.takeover.from, { agent: { type: 'codex', id: 'a' }, claimEpoch: 1 });

    setTasks(fixture, { staleHours: 0 });
    assert.match(runCli(fixture.consumer.dir, ['task', 'list']).out, /parada desde/);
    const stale = JSON.parse(take('c').out);
    assert.equal(stale.takeover.basis, 'stale');
    assert.equal(stale.task.owner.id, 'c');

    // Esperar o condutor não é abandono.
    assert.equal(taskAs(fixture, 'c', 'block', '--task-id', 'tarefa', '--code', 'CONDUCTOR', '--reason', 'espera').code, 0);
    assert.equal(code(take('d')), 'OWNER_ACTIVE');
    assert.equal(taskAs(fixture, 'c', 'unblock', '--task-id', 'tarefa').code, 0);

    assert.equal(taskAs(fixture, 'c', 'arm', '--claim-epoch', '3').code, 0);
    assert.equal(code(take('d')), 'USE_RESUME');
    assert.equal(JSON.parse(take('d', '--without-checkpoint').out).takeover.material, 'discarded');
    const [item] = JSON.parse(runCli(fixture.consumer.dir, ['task', 'resume', '--json']).out).resumable;
    assert.deepEqual(item.checkpointFrom, { claimEpoch: 3, agent: { type: 'codex', id: 'c' }, current: false });

    setTasks(fixture, { staleHours: 72 });
    const resumed = taskAs(fixture, 'e', 'resume', '--claim', 'tarefa',
      '--destination', path.join(fixture.root, 'nao-criada'));
    assert.equal(code(resumed), 'OWNER_ACTIVE');
    assert.equal(fs.existsSync(path.join(fixture.root, 'nao-criada')), false);
  } finally { fixture.cleanup(); }
});

test('dois pedidos simultâneos pela tarefa parada deixam um titular só', async () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['tarefa']);
    assert.equal(taskAs(fixture, 'a', 'next', '--quota-remaining', '80').code, 0);
    setTasks(fixture, { staleHours: 1 });
    const take = (agent) => new Promise((resolve) => {
      execFile('node', [CLI, 'task', 'claim', '--task-id', 'tarefa', ...agentArgs(agent),
        '--approval-ref', 'test:x', '--approval-summary', 'sim', '--json'],
      { cwd: fixture.consumer.dir }, (error) => resolve(error ? error.code : 0));
    });
    const codes = await Promise.all([take('b'), take('c')]);
    const events = git(fixture.bare, 'show', 'main:projects/chat-vibecora/events.jsonl')
      .split('\n').map((line) => JSON.parse(line)).filter((event) => event.type === 'task_claimed');
    // Cada sucesso é uma época própria; quem perdeu a corrida recebe conflito.
    assert.deepEqual(events.map((event) => event.claimEpoch), events.map((_, index) => index + 1));
    assert.equal(events.length, 1 + codes.filter((code) => code === 0).length);
    assert.ok(codes.includes(0));
  } finally { fixture.cleanup(); }
});

test('impedimento exige código da lista, e a lista do condutor mostra só o que é dele', () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['decidir'], ['aparelho'], ['livre']);
    assert.equal(propose(fixture.consumer, 'nova', 4).code, 0);
    const refused = (...args) => JSON.parse(taskAs(fixture, 'a', 'block', '--task-id', 'decidir', ...args).out).refused.code;
    assert.equal(refused('--reason', 'só texto'), 'CODE_REQUIRED');
    assert.equal(refused('--code', 'toString'), 'CODE_REQUIRED');
    assert.equal(refused('--code', 'RELEASED'), 'NOT_YOURS');

    assert.equal(taskAs(fixture, 'a', 'block', '--task-id', 'decidir', '--code', 'CONDUCTOR', '--reason', 'escolher o preço').code, 0);
    assert.equal(taskAs(fixture, 'a', 'block', '--task-id', 'aparelho', '--code', 'ENVIRONMENT').code, 0);
    const waiting = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--waiting', 'conductor', '--json']).out);
    assert.deepEqual(waiting.tasks.map(({ id, reason }) => [id, reason]), [['decidir', 'escolher o preço']]);
    assert.deepEqual(waiting.proposals.map(({ taskId }) => taskId), ['nova']);
    assert.deepEqual(waiting.uncoded, []);
    const text = runCli(fixture.consumer.dir, ['task', 'list', '--waiting', 'conductor']).out;
    assert.match(text, /Esperam o condutor: 2/);
    assert.doesNotMatch(text, /aparelho|livre/);
    assert.match(runCli(fixture.consumer.dir, ['task', 'list']).out, /ENVIRONMENT: falta ambiente/);

    // Trocar o código conserva o texto que já estava lá.
    const recoded = JSON.parse(taskAs(fixture, 'a', 'block', '--task-id', 'decidir', '--code', 'EXTERNAL').out);
    assert.deepEqual([recoded.code, recoded.reason], ['EXTERNAL', 'escolher o preço']);
    assert.equal(JSON.parse(taskAs(fixture, 'a', 'block', '--task-id', 'nenhuma', '--code', 'EXTERNAL').out).refused.code, 'INVALID');
  } finally { fixture.cleanup(); }
});

test('titular devolve a tarefa e outro assume na hora, sem aprovação nem espera', () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['tarefa']);
    assert.equal(taskAs(fixture, 'a', 'next', '--quota-remaining', '80').code, 0);
    const release = (agent) => taskAs(fixture, agent, 'block', '--task-id', 'tarefa', '--code', 'RELEASED', '--reason', 'cota');
    assert.equal(JSON.parse(release('b').out).refused.code, 'NOT_YOURS');
    assert.equal(release('a').code, 0);
    const list = () => JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out);
    assert.deepEqual(list().takeable, [{ id: 'tarefa', basis: 'released', checkpoint: false }]);
    const taken = JSON.parse(taskAs(fixture, 'b', 'claim', '--task-id', 'tarefa').out);
    assert.equal(taken.takeover.basis, 'released');
    assert.equal(taken.task.owner.id, 'b');
    assert.equal(taken.task.impediment, null);
    assert.deepEqual(list().takeable, []);
  } finally { fixture.cleanup(); }
});

for (const withCheckpoint of [false, true]) {
  test(`impedimento sobrevive à devolução e à troca de titular, ${withCheckpoint ? 'com' : 'sem'} checkpoint`, () => {
    const fixture = setup();
    try {
      approvedQueue(fixture, ['tarefa']);
      assert.equal(taskAs(fixture, 'a', 'next', '--quota-remaining', '80').code, 0);
      if (withCheckpoint) {
        assert.equal(taskAs(fixture, 'a', 'arm', '--task-id', 'tarefa', '--claim-epoch', '1').code, 0);
      }
      const block = (code, ...reason) => taskAs(fixture, 'a', 'block', '--task-id', 'tarefa', '--code', code, ...reason);
      const waiting = () => JSON.parse(runCli(fixture.consumer.dir,
        ['task', 'list', '--waiting', 'conductor', '--json']).out).tasks.map(({ reason }) => reason);
      const head = () => git(fixture.bare, 'rev-parse', 'main');

      for (const code of ['DEPENDENCY', 'ENVIRONMENT', 'EXTERNAL', 'CONDUCTOR']) {
        assert.equal(block(code, '--reason', 'decidir o preço').code, 0);
        const before = head();
        assert.equal(JSON.parse(block('RELEASED').out).refused.code, 'IMPEDED');
        assert.equal(head(), before);
      }
      assert.deepEqual(waiting(), ['decidir o preço']);

      const take = withCheckpoint
        ? ['resume', '--claim', 'tarefa', '--destination', path.join(fixture.root, 'b')]
        : ['claim', '--task-id', 'tarefa'];
      assert.equal(JSON.parse(taskAs(fixture, 'b', ...take).out).refused.code, 'OWNER_ACTIVE');
      const taken = taskAs(fixture, 'b', ...take, '--approval-ref', 'test:troca', '--approval-summary', 'trocar o titular');
      assert.equal(taken.code, 0, taken.err);
      const [task] = JSON.parse(runCli(fixture.consumer.dir, ['task', 'list', '--json']).out).priorities;
      assert.equal(task.owner.id, 'b');
      assert.equal(task.blockers.blocked, true);
      assert.deepEqual(waiting(), ['decidir o preço']);

      // Decidido, o novo titular pode devolver; repetir a devolução é inócuo.
      const asB = (...args) => taskAs(fixture, 'b', ...args, '--task-id', 'tarefa');
      assert.equal(asB('unblock').code, 0);
      assert.equal(asB('block', '--code', 'RELEASED').code, 0);
      assert.equal(asB('block', '--code', 'RELEASED').code, 0);
      assert.deepEqual(waiting(), []);
    } finally { fixture.cleanup(); }
  });
}

test('id vazio, em branco ou sem valor é recusado antes de tocar o ledger', () => {
  const fixture = setup();
  try {
    approvedQueue(fixture, ['primeira'], ['segunda']);
    const head = () => git(fixture.bare, 'rev-parse', 'main');
    const refuses = (args) => {
      const before = head();
      const result = runCli(fixture.consumer.dir, ['task', ...args]);
      assert.equal(result.code, 2, JSON.stringify(args));
      assert.equal(JSON.parse(result.out).refused.code, 'ID_REQUIRED', JSON.stringify(args));
      assert.equal(head(), before);
    };
    const who = [...agentArgs('a'), '--json'];
    for (const action of ['next', 'claim']) {
      for (const value of ['', '  ']) refuses([action, '--task-id', value, ...who]);
      refuses([action, '--task-id', ...who]); // seguido de outra opção
      refuses([action, ...who, '--task-id']); // no fim da linha
    }

    // Sem a opção, next segue a fila; com id válido, claim escolhe.
    assert.equal(JSON.parse(taskAs(fixture, 'a', 'next', '--quota-remaining', '80').out).task.id, 'primeira');
    assert.equal(JSON.parse(taskAs(fixture, 'b', 'claim', '--task-id', 'segunda').out).task.id, 'segunda');
    refuses(['arm', '--task-id', '', '--claim-epoch', '1', ...who]); // não cai na única ativa do agente
    refuses(['resume', '--claim', '', ...who]);
  } finally { fixture.cleanup(); }
});

test('sem condutor configurado, aprovar pede a definição e nada é gravado', () => {
  const fixture = setup();
  try {
    const { proposalId } = JSON.parse(propose(fixture.consumer, 'tarefa', 1).out);
    const before = git(fixture.bare, 'rev-parse', 'main');
    setTasks(fixture, { conductor: null });
    const refused = runCli(fixture.consumer.dir, ['task', 'approve', proposalId,
      '--approval-ref', 'test:ok', '--approval-summary', 'sim']);
    assert.equal(refused.code, 2);
    assert.match(refused.err, /tasks\.conductor/);
    assert.equal(git(fixture.bare, 'rev-parse', 'main'), before);
  } finally { fixture.cleanup(); }
});
