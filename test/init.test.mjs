import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { agentArgs, git, propose, runCli, tmpRepoWithRemote } from './helpers.mjs';

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vah-home-'));
  const env = { ...process.env, XDG_DATA_HOME: dir };
  for (const key of ['VIBECORA_AGENT_TYPE', 'VIBECORA_AGENT_ID', 'CODEX_THREAD_ID']) delete env[key];
  return { dir, env, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const config = (repo) => JSON.parse(repo.read('.agents/handoff.config.json'));

test('init cria o ledger local, e outro clone continua a tarefa', () => {
  const place = home();
  const repo = tmpRepoWithRemote();
  try {
    const created = runCli(repo.dir, ['init', '--project', 'loja'], place);
    assert.equal(created.code, 0, created.err);
    const { tasks, files } = config(repo);
    assert.equal(tasks.ledger, path.join(place.dir, 'vibecora-ledger', 'ledger.git'));
    assert.deepEqual([tasks.project, tasks.conductor, files.handoff], ['loja', 'test', null]);
    assert.equal(repo.exists('.agents/constraints.yaml'), true);
    assert.equal(repo.exists('.agents/handoff.input.yaml'), false);
    repo.git('add', '.agents');
    repo.git('commit', '-qm', 'adota');
    repo.git('push', '-q', 'origin', 'main');

    const { proposalId } = JSON.parse(propose(repo, 'primeira', 1).out);
    runCli(repo.dir, ['task', 'approve', proposalId, '--approval-ref', 'chat:1', '--approval-summary', 'sim']);
    assert.equal(runCli(repo.dir, ['task', 'claim', '--task-id', 'primeira', ...agentArgs('a')]).code, 0);
    const other = path.join(place.dir, 'outro');
    git(place.dir, 'clone', '-q', repo.bare, other);
    const seen = JSON.parse(runCli(other, ['brief', '--task-id', 'primeira', '--json'], place).out);
    assert.deepEqual([seen.situation, seen.owner.agent.id], ['IN_PROGRESS', 'a']);
    assert.equal(runCli(other, ['start'], place).code, 0);
  } finally {
    repo.cleanup();
    place.cleanup();
  }
});

test('init repetido e segundo projeto conservam a fila que já existe', () => {
  const place = home();
  const first = tmpRepoWithRemote();
  const second = tmpRepoWithRemote();
  try {
    const ledger = path.join(place.dir, 'equipe.git');
    const args = (project) => ['init', '--ledger', ledger, '--project', project];
    runCli(first.dir, args('um'), place);
    propose(first, 'x', 1);
    const tip = git(ledger, 'rev-parse', 'main');
    assert.match(runCli(first.dir, args('outro'), place).out, /mantido \(já existe\)/);
    assert.equal(config(first).tasks.project, 'um');
    assert.equal(runCli(second.dir, args('dois'), place).code, 0);
    assert.equal(git(ledger, 'rev-parse', 'main'), tip);
    fs.rmSync(path.join(second.dir, '.agents'), { recursive: true });
    assert.match(runCli(second.dir, args('um'), place).out, /já tem fila/);
  } finally {
    first.cleanup();
    second.cleanup();
    place.cleanup();
  }
});

test('init recusa caminho que não é ledger e nome de projeto inválido, sem criar nada', () => {
  const place = home();
  const repo = tmpRepoWithRemote();
  try {
    fs.writeFileSync(path.join(place.dir, 'arquivo'), 'dado de outra pessoa');
    const refused = runCli(repo.dir, ['init', '--ledger', path.join(place.dir, 'arquivo')], place);
    assert.equal(refused.code, 2);
    assert.match(refused.err, /não é um repositório Git/);
    assert.equal(runCli(repo.dir, ['init', '--project', '../fora'], place).code, 2);
    assert.equal(repo.exists('.agents'), false);
    assert.deepEqual(fs.readdirSync(place.dir), ['arquivo']);
  } finally {
    repo.cleanup();
    place.cleanup();
  }
});

test('init sob HOME grava caminho portável (~/) sem expor o usuário, e VIBECORA_LEDGER sobrescreve na CLI', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vah-portable-home-'));
  const altLedger = path.join(fakeHome, 'alternativo.git');
  const env = { ...process.env, HOME: fakeHome };
  for (const key of ['XDG_DATA_HOME', 'VIBECORA_LEDGER', 'VIBECORA_AGENT_TYPE', 'VIBECORA_AGENT_ID', 'CODEX_THREAD_ID']) {
    delete env[key];
  }
  const repo = tmpRepoWithRemote();
  try {
    const created = runCli(repo.dir, ['init', '--project', 'loja'], { env });
    assert.equal(created.code, 0, created.err);
    const saved = config(repo).tasks.ledger;
    assert.equal(saved, '~/.local/share/vibecora-ledger/ledger.git');
    assert.ok(!saved.includes(fakeHome), 'não grava caminho absoluto do usuário na config versionada');

    // A leitura funciona resolvendo ~/ para HOME.
    const list1 = runCli(repo.dir, ['task', 'list', '--json'], { env });
    assert.equal(list1.code, 0, list1.err);
    assert.equal(JSON.parse(list1.out).project, 'loja');

    // Override por VIBECORA_LEDGER aponta para outro ledger sem editar a config.
    const otherRepo = tmpRepoWithRemote();
    try {
      assert.equal(runCli(otherRepo.dir, ['init', '--project', 'loja', '--ledger', altLedger], { env }).code, 0);
      assert.equal(runCli(otherRepo.dir, ['task', 'propose', 'add', '--task-id', 'so-no-alt', '--title', 'T', '--objective', 'O', '--done-when', 'D', '--suggested-rank', '1', '--reason', 'R', ...agentArgs('a')], { env }).code, 0);
      const viaEnv = runCli(repo.dir, ['task', 'list', '--json'], { env: { ...env, VIBECORA_LEDGER: '~/alternativo.git' } });
      assert.equal(viaEnv.code, 0, viaEnv.err);
      assert.deepEqual(JSON.parse(viaEnv.out).drafts.map((t) => t.id), ['so-no-alt']);
    } finally {
      otherRepo.cleanup();
    }
  } finally {
    repo.cleanup();
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('o nome antigo do comando continua valendo', () => {
  const bin = (name) => execFileSync('node', [new URL(`../bin/${name}.mjs`, import.meta.url).pathname, '--help'], { encoding: 'utf8' });
  assert.equal(bin('vibecora-handoff'), bin('vibecora-ledger'));
  const { bin: names, name } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(name, 'vibecora-ledger');
  assert.deepEqual(Object.keys(names).sort(), ['vibecora-handoff', 'vibecora-ledger']);
});
