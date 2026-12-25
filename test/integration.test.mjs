import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpRepoWithRemote } from './helpers.mjs';
import { verifyIntegration } from '../src/tasks/integration.mjs';
import { persistCandidate } from '../src/tasks/candidate.mjs';

function fixture() {
  const repo = tmpRepoWithRemote();
  const base = repo.git('rev-parse', 'HEAD');
  repo.git('checkout', '-qb', 'candidate');
  repo.write('feature.txt', 'verified feature\n');
  repo.git('add', '.');
  repo.git('commit', '-qm', 'feature');
  const commit = repo.git('rev-parse', 'HEAD');
  const candidate = persistCandidate({ cwd: repo.dir, project: 'p', taskId: 't', commit });
  const task = { id: 't', candidateCommit: commit, candidate };
  const verify = (options = {}) => verifyIntegration({
    cwd: repo.dir, project: 'p', task, mainRef: 'refs/heads/main', ...options,
  });
  return { repo, base, commit, task, verify };
}
function advanceMain(repo) {
  repo.git('checkout', '-q', 'main');
  repo.write('independent.txt', 'new base\n');
  repo.git('add', '.');
  repo.git('commit', '-qm', 'advance main');
}

test('ancestry records exact chosen main tip; legacy works without recoverability metadata', () => {
  const f = fixture();
  try {
    f.repo.git('checkout', '-q', 'main');
    f.repo.git('merge', '--ff-only', f.commit);
    const result = f.verify();
    assert.equal(result.mode, 'ancestry');
    assert.equal(result.mainTip, f.commit);
    assert.equal(result.integratedCommit, f.commit);
    assert.match(result.patchHash, /^[a-f0-9]{40}$/);
    const legacy = f.verify({ task: { id: 't', candidateCommit: f.commit } });
    assert.equal(legacy.mode, 'ancestry');
    assert.equal(legacy.candidate, undefined);
    assert.throws(() => f.verify({ mainRef: undefined }), /divergem/);
    assert.throws(() => f.verify({ mainRef: f.commit }), /main\/repositório/);
    assert.throws(() => f.verify({ mainBranch: 'main^{commit}' }), /nome de branch/);
  } finally { f.repo.cleanup(); }
});

for (const method of ['cherry-pick', 'rebase']) {
  test(`${method} with identical patch verifies independently and preserves evidence`, () => {
    const f = fixture();
    try {
      advanceMain(f.repo);
      if (method === 'cherry-pick') f.repo.git('cherry-pick', f.commit);
      else {
        f.repo.git('checkout', '-q', 'candidate');
        f.repo.git('rebase', 'main');
        f.repo.git('checkout', '-q', 'main');
        f.repo.git('merge', '--ff-only', 'candidate');
      }
      const integratedCommit = f.repo.git('rev-parse', 'HEAD');
      assert.notEqual(integratedCommit, f.commit);
      assert.throws(() => f.verify(), /não é ancestral/);
      const result = f.verify({ integratedCommit, evidenceRef: 'review:verified' });
      assert.equal(result.mode, 'patch-equivalent');
      assert.equal(result.integratedCommit, integratedCommit);
      assert.equal(result.candidateCommit, f.commit);
      assert.equal(result.evidenceRef, 'review:verified');
      f.repo.git('config', 'diff.external', 'false');
      assert.deepEqual(f.verify({ integratedCommit, evidenceRef: 'review:verified' }), result);
      assert.throws(() => f.verify({ integratedCommit }), /evidence/);
    } finally { f.repo.cleanup(); }
  });
}

test('unrelated, empty, merge, root, off-main and unsafe commits cannot certify equivalence', () => {
  const f = fixture();
  try {
    advanceMain(f.repo);
    const unrelated = f.repo.git('rev-parse', 'HEAD');
    const verify = integratedCommit => f.verify({ integratedCommit, evidenceRef: 'review:test' });
    assert.throws(() => verify(unrelated), /não são equivalentes/);
    assert.throws(() => verify(f.commit), /não é ancestral/);
    assert.throws(() => verify('--help'), /SHA completo/);
    f.repo.git('commit', '--allow-empty', '-qm', 'empty');
    assert.throws(() => verify(f.repo.git('rev-parse', 'HEAD')), /diff vazio/);
    f.repo.git('merge', '--no-ff', '-m', 'merge candidate', 'candidate');
    assert.throws(() => verify(f.repo.git('rev-parse', 'HEAD')), /exatamente um pai/);
    assert.throws(() => verify(f.base), /exatamente um pai/);
    const merge = f.repo.git('rev-parse', 'HEAD');
    assert.throws(() => f.verify({ task: { id: 't', candidateCommit: merge },
      integratedCommit: merge, evidenceRef: 'review:test' }), /exatamente um pai/);
    assert.throws(() => f.verify({ task: { id: 't', candidateCommit: f.base },
      integratedCommit: unrelated, evidenceRef: 'review:test' }), /exatamente um pai/);
  } finally { f.repo.cleanup(); }
});

test('candidate repository binding rejects unrelated remotes and push-only matches', () => {
  const f = fixture();
  const other = tmpRepoWithRemote();
  try {
    f.repo.git('remote', 'set-url', 'origin', other.bare);
    f.repo.git('remote', 'set-url', '--push', 'origin', f.repo.bare);
    assert.throws(() => f.verify(), /remote correspondente/);
    f.repo.git('remote', 'add', 'saved', f.repo.bare);
    assert.throws(() => f.verify({ mainRef: 'refs/remotes/origin/main' }), /main\/repositório/);
    assert.throws(() => f.verify({ task: { ...f.task,
      candidate: { ...f.task.candidate, project: 'wrong' } } }), /divergente/);
  } finally { f.repo.cleanup(); other.cleanup(); }
});

test('entrega de vários commits só conclui inteira: commit a commit ou squash fiel', () => {
  const f = fixture();
  try {
    const { git, write } = f.repo;
    const first = f.commit;
    write('second.txt', 'second part\n');
    git('add', '.');
    git('commit', '-qm', 'second');
    const last = git('rev-parse', 'HEAD');
    const task = { id: 't', candidateCommit: last }; // legado, sem metadado algum
    const verify = () => f.verify({ task, integratedCommit: git('rev-parse', 'main'), evidenceRef: 'review:x' });
    const incomplete = { code: 'INCOMPLETE_DELIVERY', message: /1 de 2 commits/ };

    advanceMain(f.repo);
    const clean = git('rev-parse', 'HEAD');
    git('cherry-pick', last);
    assert.throws(verify, incomplete); // só B de A+B
    git('reset', '-q', '--hard', clean);
    git('cherry-pick', first, last);
    assert.deepEqual(verify().coverage, { kind: 'commits', commits: 2 });

    git('reset', '-q', '--hard', clean);
    git('merge', '--squash', 'candidate');
    git('commit', '-qm', 'squash');
    const squash = verify();
    assert.equal(squash.mode, 'patch-equivalent');
    assert.deepEqual(squash.coverage, { kind: 'squash', commits: 2 });

    git('reset', '-q', '--hard', clean); // squash sem a primeira parte
    git('merge', '--squash', 'candidate');
    git('rm', '-qf', 'feature.txt');
    git('commit', '-qm', 'squash parcial');
    assert.throws(verify, incomplete);

    git('reset', '-q', '--hard', clean);
    git('merge', '--no-ff', '-qm', 'merge', first); // A por merge, B por cherry-pick
    git('cherry-pick', last);
    assert.deepEqual(verify().coverage, { kind: 'single', commits: 1 });
  } finally { f.repo.cleanup(); }
});

test('merge dentro da entrega não é certificado commit a commit', () => {
  const f = fixture();
  try {
    const { git, write } = f.repo;
    git('checkout', '-qb', 'side', f.base);
    write('side.txt', 'side\n');
    git('add', '.');
    git('commit', '-qm', 'side');
    const side = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'candidate');
    git('merge', '--no-ff', '-qm', 'merge side', 'side');
    write('last.txt', 'last\n');
    git('add', '.');
    git('commit', '-qm', 'last');
    const last = git('rev-parse', 'HEAD');
    advanceMain(f.repo);
    git('cherry-pick', f.commit, side, last);
    assert.throws(() => f.verify({ task: { id: 't', candidateCommit: last },
      integratedCommit: git('rev-parse', 'HEAD'), evidenceRef: 'review:x' }), { code: 'INCOMPLETE_DELIVERY' });
  } finally { f.repo.cleanup(); }
});

test('patch revertido na main não conta como entregue; reaplicado, volta a contar', () => {
  const f = fixture();
  try {
    const { git, write } = f.repo;
    const A = f.commit;
    write('second.txt', 'second part\n');
    git('add', '.');
    git('commit', '-qm', 'second');
    const B = git('rev-parse', 'HEAD');
    const verify = (candidateCommit, integratedCommit = git('rev-parse', 'main')) => () => f.verify({
      task: { id: 't', candidateCommit }, integratedCommit, evidenceRef: 'review:x' });
    const revert = () => { git('revert', '--no-edit', 'HEAD'); return git('rev-parse', 'HEAD'); };
    const reverted = (...pairs) => (error) => {
      assert.equal(error.code, 'INCOMPLETE_DELIVERY');
      assert.match(error.message, new RegExp(`reverteu ${pairs.length} commit`));
      for (const [commit, by] of pairs) {
        assert.ok(error.message.includes(`${commit.slice(0, 12)} desfeito por ${by.slice(0, 12)}`), error.message);
      }
      return true;
    };
    advanceMain(f.repo);
    const clean = git('rev-parse', 'HEAD');
    const restart = () => git('reset', '-q', '--hard', clean);

    git('cherry-pick', A); // A aplicado, A revertido, só B integrado
    const undoA = revert();
    git('cherry-pick', B);
    assert.throws(verify(B), reverted([A, undoA]));
    git('cherry-pick', A); // A de volta; informar o último ou o de B dá no mesmo
    const pickB = git('rev-parse', 'HEAD~1');
    assert.deepEqual(verify(B, pickB)().coverage, { kind: 'commits', commits: 2 });

    restart(); // a reversão vem depois do commit informado
    git('cherry-pick', A, B);
    const integrated = git('rev-parse', 'HEAD');
    const undoB = revert();
    assert.throws(verify(B, integrated), reverted([B, undoB]));

    restart(); // entrega de um commit só
    git('cherry-pick', A);
    const single = git('rev-parse', 'HEAD');
    const undoSingle = revert();
    assert.throws(verify(A, single), reverted([A, undoSingle]));

    restart(); // squash: fiel, evoluído, revertido inteiro, refeito e revertido em parte
    git('merge', '--squash', 'candidate');
    git('commit', '-qm', 'squash');
    const squash = git('rev-parse', 'HEAD');
    write('feature.txt', 'verified feature\nevolução legítima\n');
    git('commit', '-qam', 'evolui');
    assert.deepEqual(verify(B, squash)().coverage, { kind: 'squash', commits: 2 });
    git('reset', '-q', '--hard', squash);
    const undoAll = revert();
    assert.throws(verify(B, squash), reverted([A, undoAll], [B, undoAll]));
    git('cherry-pick', A, B);
    assert.equal(verify(B, squash)().coverage.kind, 'squash');
    git('rm', '-qf', 'feature.txt');
    git('commit', '-qm', 'tira só A');
    assert.throws(verify(B, squash), reverted([A, git('rev-parse', 'HEAD')]));
  } finally { f.repo.cleanup(); }
});
