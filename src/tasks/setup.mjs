import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'vibecora-task-system', GIT_AUTHOR_EMAIL: 'tasks@vibecora.invalid',
  GIT_COMMITTER_NAME: 'vibecora-task-system', GIT_COMMITTER_EMAIL: 'tasks@vibecora.invalid',
};

function git(args, { input } = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8', input: input ?? '', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...IDENTITY },
  }).trim();
}

function succeeds(args) {
  try {
    git(args);
    return true;
  } catch {
    return false;
  }
}

export function defaultLedgerPath(env = process.env) {
  return path.join(env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), '.local', 'share'), 'vibecora-ledger', 'ledger.git');
}

// Repositório Git vazio com o primeiro commit: um clone sem branch falha.
// Se já existe, só confere; nunca reescreve a fila de ninguém.
export function ensureLocalLedger(ledger) {
  const at = (...args) => ['--git-dir', ledger, ...args];
  const exists = fs.existsSync(ledger);
  if (exists && !succeeds(at('rev-parse', '--git-dir'))) {
    throw new Error(`${ledger} existe e não é um repositório Git.`);
  }
  if (!exists) {
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    git(['init', '--quiet', '--bare', '--initial-branch=main', ledger]);
  }
  if (!succeeds(at('rev-parse', '--verify', 'refs/heads/main'))) {
    const tree = git(at('mktree'));
    git(at('update-ref', 'refs/heads/main', git(at('commit-tree', tree, '-m', 'ledger: início'))));
  }
  return !exists;
}

export const hasQueue = (ledger, project) =>
  succeeds(['--git-dir', ledger, 'cat-file', '-e', `main:projects/${project}/events.jsonl`]);
