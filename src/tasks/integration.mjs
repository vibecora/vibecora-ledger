import { execFileSync } from 'node:child_process';
import { validateCandidate, validateRepository } from './candidate.mjs';
import { TaskRefusal } from './refusal.mjs';

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
function git(cwd, args, input) {
  return execFileSync('git', args, {
    cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
  }).trim();
}
function sha(value) {
  if (typeof value !== 'string' || !SHA.test(value)) throw new Error('Informe SHA completo de commit.');
}
function tip(cwd, ref) {
  try { return git(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]); }
  catch { return null; }
}
function ancestor(cwd, commit, mainTip) {
  try { git(cwd, ['merge-base', '--is-ancestor', commit, mainTip]); return true; }
  catch { return false; }
}

function patchHash(cwd, commit, strict) {
  const parents = git(cwd, ['rev-list', '--parents', '-n', '1', commit]).split(' ');
  if (parents.length !== 2) {
    if (strict) throw new Error('Equivalência exige commits normais com exatamente um pai; merges/root recusados.');
    return null;
  }
  return diffHash(cwd, parents[1], commit, strict);
}

// As mesmas opções em `diff` e `log`: só assim os patch-ids se comparam.
const DIFF_CONFIG = ['-c', 'diff.algorithm=myers', '-c', 'diff.indentHeuristic=false'];
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv', '--binary', '--full-index', '--no-renames',
  '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3'];

function diffHash(cwd, from, to, strict) {
  const diff = git(cwd, [...DIFF_CONFIG, 'diff', ...DIFF_OPTIONS, from, to, '--']);
  if (!diff) {
    if (strict) throw new Error('Equivalência não aceita diff vazio.');
    return null;
  }
  const hash = git(cwd, ['patch-id', '--stable'], `${diff}\n`).split(/\s/)[0];
  sha(hash);
  return hash;
}

// A entrega é tudo o que o candidato tem e a main não. Com um commit só, o
// patch dele basta. Com vários, ou um squash reproduz o diff inteiro, ou cada
// commit tem o seu equivalente na main; comparar só o último deixaria passar
// uma entrega pela metade.
function deliveryCoverage(cwd, candidate, target, mainTip) {
  const pending = git(cwd, ['rev-list', '--parents', candidate, `^${mainTip}`])
    .split('\n').filter(Boolean).map((line) => line.split(' '));
  if (pending.length <= 1) return { kind: 'single', commits: 1 };

  const base = git(cwd, ['merge-base', mainTip, candidate]);
  const whole = diffHash(cwd, base, candidate, false);
  if (whole && whole === patchHash(cwd, target, true)) {
    return { kind: 'squash', commits: pending.length, patchHash: whole };
  }
  const absent = new Set(git(cwd, ['cherry', mainTip, candidate]).split('\n')
    .filter((line) => line.startsWith('+ ')).map((line) => line.slice(2)));
  const missing = pending.filter(([commit, ...parents]) => parents.length !== 1 ||
    (absent.has(commit) && patchHash(cwd, commit, false) !== null)).map(([commit]) => commit);
  if (missing.length) {
    throw new TaskRefusal('INCOMPLETE_DELIVERY',
      `A main não contém ${missing.length} de ${pending.length} commits da entrega: ${missing.map((commit) => commit.slice(0, 12)).join(', ')}. Integre o que falta, ou um squash do conjunto.`);
  }
  return { kind: 'commits', commits: pending.length };
}

// Um patch no histórico não prova que o efeito ficou. Cada commit da entrega, ou
// o conjunto dela, é procurado na main também ao contrário: vale o que veio por
// último, então reaplicar depois de reverter conta como entregue.
function refuseReverted(cwd, candidate, mainTip) {
  const base = git(cwd, ['merge-base', mainTip, candidate]);
  const log = git(cwd, [...DIFF_CONFIG, 'log', '-p', '--no-merges', '--topo-order', '--reverse',
    '--no-show-signature', '--no-notes', '--format=%H', ...DIFF_OPTIONS, `${base}..${mainTip}`, '--']);
  if (!log) return;
  const last = new Map(git(cwd, ['patch-id', '--stable'], `${log}\n`)
    .split('\n').filter(Boolean).map((line, position) => {
      const [hash, commit] = line.split(' ');
      return [hash, { position, commit }];
    }));
  const seen = (hash) => (hash && last.get(hash)) || { position: -1 };
  const latest = (a, b) => (a.position > b.position ? a : b);

  const applied = seen(diffHash(cwd, base, candidate, false));
  const undone = seen(diffHash(cwd, candidate, base, false));
  const pending = git(cwd, ['rev-list', '--reverse', '--min-parents=1', '--max-parents=1', candidate, `^${mainTip}`])
    .split('\n').filter(Boolean);
  const reverted = (pending.length ? pending : [candidate]).flatMap((commit) => {
    const forward = latest(applied, seen(patchHash(cwd, commit, false)));
    const backward = latest(undone, seen(diffHash(cwd, commit, `${commit}^`, false)));
    return backward.position > forward.position ? [{ commit, by: backward.commit }] : [];
  });
  if (reverted.length) {
    throw new TaskRefusal('INCOMPLETE_DELIVERY',
      `A main reverteu ${reverted.length} commit(s) da entrega: ${reverted
        .map(({ commit, by }) => `${commit.slice(0, 12)} desfeito por ${by.slice(0, 12)}`).join(', ')}. Reaplique o que falta e informe o commit novo.`);
  }
}

export function validateIntegration(integration, candidateCommit) {
  if (!integration || !['ancestry', 'patch-equivalent'].includes(integration.mode)) {
    throw new Error('Metadados de integração inválidos.');
  }
  for (const value of [integration.candidateCommit, integration.integratedCommit, integration.mainTip]) sha(value);
  if (integration.candidateCommit !== candidateCommit ||
      !/^refs\/(?:heads|remotes)\/[a-z0-9/._-]+$/i.test(integration.mainRef) ||
      integration.mainRef.includes('..')) throw new Error('Identidade da integração divergente.');
  if (integration.patchHash !== null) sha(integration.patchHash);
  if (integration.mode === 'patch-equivalent' &&
      (!integration.patchHash || typeof integration.evidenceRef !== 'string' || !integration.evidenceRef.trim())) {
    throw new Error('Equivalência exige patch hash e referência de evidência.');
  }
  if (integration.mode === 'ancestry' && integration.integratedCommit !== candidateCommit) {
    throw new Error('Integração por ancestralidade exige o próprio candidato.');
  }
  return integration;
}

export function verifyIntegration({ cwd, task, project, mainBranch = 'main',
  mainRef, integratedCommit, evidenceRef }) {
  sha(task.candidateCommit);
  if (!/^[a-z0-9][a-z0-9/._-]*$/i.test(mainBranch) ||
      mainBranch.includes('..') || mainBranch.startsWith('refs/')) {
    throw new Error('git.mainRef precisa ser um nome de branch seguro, não SHA/ref arbitrária.');
  }
  if (task.candidate) validateCandidate(task.candidate, {
    project, taskId: task.id, commit: task.candidateCommit,
  });
  if (integratedCommit !== undefined) {
    sha(integratedCommit);
    if (typeof evidenceRef !== 'string' || !evidenceRef.trim() || /[\x00-\x1f]/.test(evidenceRef)) {
      throw new Error('--integration-evidence é obrigatório para equivalência explícita.');
    }
  }
  const remotes = git(cwd, ['remote']).split('\n').filter(Boolean);
  const matching = remotes.filter(remote => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(remote)) return false;
    if (!task.candidate) return remote === 'origin';
    try {
      const url = git(cwd, ['remote', 'get-url', remote]);
      return validateRepository(url) === task.candidate.repository;
    } catch { return false; }
  });
  if (task.candidate && !matching.length) {
    throw new Error('Repositório local não possui remote correspondente ao candidato salvo.');
  }
  const allowed = [`refs/heads/${mainBranch}`,
    ...matching.map(remote => `refs/remotes/${remote}/${mainBranch}`)];
  if (mainRef && !allowed.includes(mainRef)) throw new Error('--integration-main-ref não corresponde ao main/repositório candidato.');
  const available = allowed.map(ref => ({ ref, tip: tip(cwd, ref) })).filter(item => item.tip);
  let selected;
  if (mainRef) selected = available.find(item => item.ref === mainRef);
  else {
    if (new Set(available.map(item => item.tip)).size > 1) {
      throw new Error('Main local/remoto divergem; escolha --integration-main-ref refs/heads/<main> ou refs/remotes/<remote>/<main>.');
    }
    selected = available[0];
  }
  if (!selected) throw new Error('Ref main escolhida não existe localmente; atualize-a explicitamente antes de verificar.');
  const target = integratedCommit || task.candidateCommit;
  if (!ancestor(cwd, target, selected.tip)) throw new Error('Commit integrado não é ancestral do main escolhido.');
  const equivalent = integratedCommit !== undefined;
  const coverage = equivalent
    ? deliveryCoverage(cwd, task.candidateCommit, target, selected.tip) : null;
  const hash = coverage?.patchHash || patchHash(cwd, task.candidateCommit, equivalent);
  if (equivalent && hash !== patchHash(cwd, target, true)) {
    throw new Error('Patches do candidato e commit integrado não são equivalentes.');
  }
  if (equivalent) refuseReverted(cwd, task.candidateCommit, selected.tip);
  return validateIntegration({
    candidateCommit: task.candidateCommit, integratedCommit: target,
    mode: equivalent ? 'patch-equivalent' : 'ancestry',
    mainRef: selected.ref, mainTip: selected.tip, patchHash: hash,
    evidenceRef: evidenceRef || null,
    ...(coverage ? { coverage: { kind: coverage.kind, commits: coverage.commits } } : {}),
  }, task.candidateCommit);
}