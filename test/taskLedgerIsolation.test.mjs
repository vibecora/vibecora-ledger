import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';

import { readBoard, syncLedger, withLedger } from '../src/tasks/ledger.mjs';
import { agentArgs, propose, runCli, taskFixture } from './helpers.mjs';

const ledgerModule = new URL('../src/tasks/ledger.mjs', import.meta.url).href;
const workerSource = `
  import fs from 'node:fs';
  import path from 'node:path';
  import { once } from 'node:events';
  import { execFileSync } from 'node:child_process';
  import { withLedger, newEvent, appendEventsAndPush, readEvents } from ${JSON.stringify(ledgerModule)};
  const config = JSON.parse(process.env.TEST_LEDGER_CONFIG);
  try {
    const result = await withLedger(config, async repo => {
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
      const release = once(process, 'message');
      process.send({ type: 'ready', repo, revision });
      const [command] = await release;
      if (command.action === 'fail') throw new Error('callback failed');
      if (command.action === 'read') {
        return { events: readEvents(repo, 'p'), checkpoint: fs.readFileSync(path.join(repo, 'projects/p/checkpoints/snapshot.enc'), 'utf8') };
      }
      const id = command.id;
      const event = newEvent('task_drafted', {
        agent: { type: 'codex', id },
        task: { id, title: id, objective: id, doneWhen: id, dependencies: [], suggestedRank: 1 },
        proposal: { id: 'proposal-' + id, kind: 'add', taskId: id, suggestedRank: 1, reason: 'test' },
      });
      const sourcePath = path.join(repo, 'payload');
      fs.writeFileSync(sourcePath, id);
      appendEventsAndPush({ repo, project: 'p', events: [event], message: id,
        files: [{ sourcePath, relativePath: 'projects/p/checkpoints/snapshot.enc' }] });
      return { event };
    });
    process.send({ type: 'done', result });
  } catch (error) {
    process.send({ type: 'done', error: error.message, name: error.name });
  } finally {
    process.disconnect();
  }
`;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vah-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ledger = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  git(root, 'init', '--bare', '-b', 'main', ledger);
  fs.mkdirSync(seed);
  git(seed, 'init', '-b', 'main');
  git(seed, 'config', 'user.name', 'test');
  git(seed, 'config', 'user.email', 'test@example.invalid');
  fs.mkdirSync(path.join(seed, 'projects/p/checkpoints'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'projects/p/checkpoints/snapshot.enc'), 'initial');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'seed');
  git(seed, 'remote', 'add', 'origin', ledger);
  git(seed, 'push', 'origin', 'main');
  return { root, ledger, cacheDir: path.join(root, 'cache') };
}

function worker(t, config) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', workerSource], {
    env: { ...process.env, TEST_LEDGER_CONFIG: JSON.stringify(config) },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  const messages = new Map();
  const waiting = new Map();
  child.on('message', message => {
    messages.set(message.type, message);
    waiting.get(message.type)?.resolve(message);
  });
  child.on('exit', code => {
    for (const [type, waiter] of waiting) {
      if (!messages.has(type)) waiter.reject(new Error(`Worker exited ${code}: ${stderr}`));
    }
  });
  return {
    child,
    message(type) {
      if (messages.has(type)) return Promise.resolve(messages.get(type));
      return new Promise((resolve, reject) => waiting.set(type, { resolve, reject }));
    },
    release(command) { child.send(command); return this.message('done'); },
  };
}

for (const shared of [true, false]) {
  test(`multiprocess writer/writer and reader/writer (${shared ? 'same' : 'distinct'} cache)`, { timeout: 30_000 }, async t => {
    const config = fixture(t);
    // Existing caller-owned cache content must never be reused or erased.
    fs.mkdirSync(config.cacheDir);
    fs.writeFileSync(path.join(config.cacheDir, 'keep'), 'caller data');
    const a = worker(t, config);
    const b = worker(t, { ...config, cacheDir: shared ? config.cacheDir : path.join(config.root, 'other') });
    const reader = worker(t, { ...config, cacheDir: shared ? config.cacheDir : path.join(config.root, 'reader') });
    const snapshots = await Promise.all([a.message('ready'), b.message('ready'), reader.message('ready')]);
    assert.equal(new Set(snapshots.map(item => item.repo)).size, 3);
    assert.equal(new Set(snapshots.map(item => item.revision)).size, 1);
    const outcomes = await Promise.all([
      a.release({ action: 'write', id: 'writer-a' }),
      b.release({ action: 'write', id: 'writer-b' }),
    ]);
    const winner = outcomes.find(item => !item.error);
    assert.equal(outcomes.filter(item => !item.error).length, 1);
    assert.equal(outcomes.find(item => item.error).name, 'LedgerConflictError');
    const read = await reader.release({ action: 'read' });
    assert.deepEqual(read.result, { events: [], checkpoint: 'initial' });
    const confirmed = JSON.parse(git(config.root, '--git-dir', config.ledger, 'show', 'main:projects/p/events.jsonl'));
    assert.deepEqual(confirmed, winner.result.event);
    assert.equal(git(config.root, '--git-dir', config.ledger, 'show', 'main:projects/p/checkpoints/snapshot.enc'), confirmed.task.id);
    for (const snapshot of snapshots) assert.equal(fs.existsSync(snapshot.repo), false);
    assert.equal(fs.readFileSync(path.join(config.cacheDir, 'keep'), 'utf8'), 'caller data');
  });
}

test('multiprocess initial clones, callback failure, rejection and interrupted orphan', { timeout: 30_000 }, async t => {
  const config = fixture(t);
  const a = worker(t, config);
  const b = worker(t, config);
  const [first, second] = await Promise.all([a.message('ready'), b.message('ready')]);
  assert.notEqual(first.repo, second.repo);
  assert.equal(fs.existsSync(config.cacheDir), false);
  const failed = await a.release({ action: 'fail' });
  assert.match(failed.error, /callback failed/);
  assert.equal(fs.existsSync(first.repo), false);
  const survivor = worker(t, config);
  const survivorSnapshot = await survivor.message('ready');
  const exited = once(b.child, 'exit');
  b.child.kill('SIGKILL');
  await exited;
  assert.equal(fs.existsSync(second.repo), true);
  assert.equal((await survivor.release({ action: 'read' })).result.checkpoint, 'initial');
  assert.equal(fs.existsSync(survivorSnapshot.repo), false);
  const next = worker(t, config);
  const nextSnapshot = await next.message('ready');
  assert.notEqual(nextSnapshot.repo, second.repo);
  assert.equal((await next.release({ action: 'read' })).result.checkpoint, 'initial');
  assert.equal(fs.existsSync(nextSnapshot.repo), false);
  // Explicit server rejection must never return a successful confirmation.
  fs.writeFileSync(path.join(config.ledger, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const rejected = worker(t, config);
  const rejectedSnapshot = await rejected.message('ready');
  assert.equal((await rejected.release({ action: 'write', id: 'rejected' })).name, 'LedgerConflictError');
  assert.equal(fs.existsSync(rejectedSnapshot.repo), false);
  assert.equal(git(config.root, '--git-dir', config.ledger, 'log', '--format=%s', 'main'), 'seed');
});

test('syncLedger remains synchronous/string-returning; failed clone and async lifecycle clean up', async t => {
  const config = fixture(t);
  const repo = syncLedger(config);
  assert.equal(typeof repo, 'string');
  fs.rmSync(repo, { recursive: true, force: true });
  assert.throws(() => syncLedger({ ...config, branch: 'missing' }));
  assert.equal(fs.readdirSync(config.root).some(name => name.startsWith('cache.operation-')), false);
  let snapshot;
  await assert.rejects(withLedger(config, async repo => {
    snapshot = repo;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fs.existsSync(repo), true);
    throw new Error('async failure');
  }), /async failure/);
  assert.equal(fs.existsSync(snapshot), false);
});

test('cleanup failure warns without replacing a successful operation result', async t => {
  const config = fixture(t);
  const remove = fs.rmSync;
  const log = console.error;
  const warnings = [];
  let snapshot;
  try {
    console.error = message => warnings.push(message);
    const result = await withLedger(config, async repo => {
      snapshot = repo;
      fs.rmSync = (target, options) => {
        if (target === repo) throw new Error('cleanup denied');
        return remove(target, options);
      };
      return { confirmed: true };
    });
    assert.deepEqual(result, { confirmed: true });
    assert.match(warnings[0], /cleanup denied/);
    assert.ok(warnings[0].includes(snapshot));
  } finally {
    fs.rmSync = remove;
    console.error = log;
  }
});
// Um `git` à frente do PATH que falha nos primeiros clones, deixando sobras.
function failingClones(t, root, failures) {
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'clones.log');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = clone ]; then
  echo clone >> '${log}'
  if [ "$(wc -l < '${log}')" -le ${failures} ]; then
    for destination; do :; done
    mkdir -p "$destination/.git" && echo parcial > "$destination/.git/tmp_pack"
    echo "fatal: failed to copy file to 'pack': No such file or directory" >&2
    exit 128
  fi
fi
exec '${real}' "$@"
`, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previous}`;
  t.after(() => { process.env.PATH = previous; });
  return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
}

test('ledger local compactado durante a cópia é lido na segunda tentativa', async t => {
  const config = fixture(t);
  const clones = failingClones(t, config.root, 1);
  const read = await withLedger(config, async repo =>
    fs.readFileSync(path.join(repo, 'projects/p/checkpoints/snapshot.enc'), 'utf8'));
  assert.equal(read, 'initial');
  assert.equal(clones(), 2);
});

test('falha que persiste sai como erro depois de uma repetição, sem sobras', t => {
  const config = fixture(t);
  const clones = failingClones(t, config.root, 99);
  assert.throws(() => syncLedger(config), /failed to copy file/);
  assert.equal(clones(), 2);
  assert.equal(fs.readdirSync(config.root).some(name => name.startsWith('cache.operation-')), false);
});

test('ledger remoto ou inexistente não é repetido', t => {
  const config = fixture(t);
  const clones = failingClones(t, config.root, 99);
  assert.throws(() => syncLedger({ ...config, ledger: `file://${config.ledger}` }), /failed to copy file/);
  assert.equal(clones(), 1);
  assert.throws(() => syncLedger({ ...config, ledger: path.join(config.root, 'nada.git') }));
  assert.equal(clones(), 2);
});

test('readBoard em ledger local lê sem clonar, bate com clone remoto e recusa pasta comum', async t => {
  const config = fixture(t);
  const a = worker(t, config);
  await a.message('ready');
  assert.equal((await a.release({ action: 'write', id: 'tarefa-plumbing' })).error, undefined);

  // Equivalência com ledger remoto (file://) após compactação (git gc).
  git(config.root, '--git-dir', config.ledger, 'gc', '--quiet');
  const fromClone = await readBoard({ ...config, ledger: `file://${config.ledger}`, project: 'p' });

  // Mesmo com todo `git clone` quebrado, readBoard local lê via plumbing sem clonar nada.
  const clones = failingClones(t, config.root, 99);
  const localBoard = await readBoard({ ...config, project: 'p' });
  const emptyProject = await readBoard({ ...config, project: 'outro-vazio' });
  assert.equal(clones(), 0);
  assert.equal(localBoard.tasks['tarefa-plumbing'].title, 'tarefa-plumbing');
  assert.equal(emptyProject.eventCount, 0);
  assert.deepEqual(localBoard, fromClone);

  // Repositório local não-bare também é lido; pasta comum dentro dele não sobe para o repo pai.
  const nonBare = await readBoard({ ledger: path.join(config.root, 'seed'), project: 'p' });
  assert.equal(nonBare.eventCount, 0);
  const plainDir = path.join(config.root, 'seed', 'subpasta-nao-git');
  fs.mkdirSync(plainDir, { recursive: true });
  await assert.rejects(readBoard({ ledger: plainDir, project: 'p' }));
  await assert.rejects(readBoard({ ledger: path.join(config.root, 'inexistente.git'), project: 'p' }));
});

test('comandos CLI só de leitura (list, waiting, brief, resume) não clonam ledger local e batem com file://', t => {
  const fx = taskFixture();
  t.after(() => fx.cleanup());
  const repo = fx.consumer;
  const proposalId = JSON.parse(propose(repo, 't-read', 1).out).proposalId;
  assert.equal(runCli(repo.dir, ['task', 'approve', proposalId, '--approval-ref', 'thread:r', '--approval-summary', 'ok']).code, 0);
  assert.equal(runCli(repo.dir, ['task', 'claim', '--task-id', 't-read', ...agentArgs('ana')]).code, 0);

  const shim = path.join(fx.root, 'bin');
  const log = path.join(fx.root, 'git.log');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(shim);
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const envLocal = { ...process.env, PATH: `${shim}${path.delimiter}${process.env.PATH}` };
  for (const key of ['VIBECORA_AGENT_TYPE', 'VIBECORA_AGENT_ID', 'CODEX_THREAD_ID', 'VIBECORA_LEDGER']) delete envLocal[key];
  const envRemote = { ...envLocal, VIBECORA_LEDGER: `file://${fx.bare}` };

  for (const argv of [
    ['task', 'list', '--json'],
    ['task', 'list', '--waiting', 'conductor', '--json'],
    ['brief', '--task-id', 't-read', '--json'],
    ['task', 'resume', '--json'],
  ]) {
    fs.writeFileSync(log, '');
    const localRes = runCli(repo.dir, argv, { env: envLocal });
    assert.equal(localRes.code, 0, `${argv.join(' ')}: ${localRes.err}`);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter((l) => l === 'clone').length, 0, `${argv.join(' ')} não deve clonar`);
    const remoteRes = runCli(repo.dir, argv, { env: envRemote });
    assert.equal(remoteRes.code, 0, remoteRes.err);
    assert.deepEqual(JSON.parse(localRes.out), JSON.parse(remoteRes.out), argv.join(' '));
  }
});

for (const override of [false, true]) {
  test(`ledger relativo via ${override ? 'VIBECORA_LEDGER' : 'tasks.ledger'} lê e grava no projeto mesmo com homônimo no cache`, t => {
    const { consumer, bare, cleanup } = taskFixture();
    t.after(cleanup);
    const relative = './ledger.git';
    git(consumer.dir, 'clone', '--bare', bare, relative);
    const original = git(bare, 'rev-parse', 'main');
    const env = { ...process.env, VIBECORA_LEDGER: override ? relative : '' };
    if (!override) {
      const file = '.agents/handoff.config.json';
      const config = JSON.parse(fs.readFileSync(path.join(consumer.dir, file), 'utf8'));
      config.tasks.ledger = relative;
      consumer.write(file, JSON.stringify(config));
    }
    const write = runCli(consumer.dir, [
      'task', 'propose', 'add', '--task-id', 'local', '--title', 'Local',
      '--objective', 'Gravar', '--done-when', 'Lido', '--suggested-rank', '1',
      '--reason', 'Teste', ...agentArgs('writer'),
    ], { env });
    assert.equal(write.code, 0, write.err);
    assert.equal(git(bare, 'rev-parse', 'main'), original, 'a fila junto ao cache deve ficar intacta');
    const read = runCli(consumer.dir, ['task', 'list', '--json'], { env });
    assert.equal(read.code, 0, read.err);
    assert.deepEqual(JSON.parse(read.out).drafts.map(task => task.id), ['local']);
  });
}
