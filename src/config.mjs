import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Configuração do handoff no projeto consumidor. Caminho padrão:
// `.agents/handoff.config.json`. O núcleo traz defaults genéricos; o consumidor
// sobrescreve o que for específico do layout dele.

export const DEFAULT_CONFIG = {
  version: 3,
  platform: null, // ex.: "quave-one"
  files: {
    handoff: '.agents/handoff.yaml',
    input: '.agents/handoff.input.yaml',
    performance: '.agents/performance.jsonl',
    friction: '.agents/friction.log',
    constraints: '.agents/constraints.yaml',
    roadmap: null, // opcional; null => roadmap não faz parte do fluxo
  },
  git: {
    mainRef: 'main',
  },
  start: {
    // auto dispensa PRs/release na abertura com origin local ou ausente.
    externalSources: 'auto',
    // Quantos commits do arquivo de constraints olhar para trás. Teto porque a
    // leitura é um `git show` por commit, e um id apagado aparece no commit
    // seguinte — não daqui a cem.
    constraintsHistoryLimit: 50,
  },
  tasks: {
    enabled: false,
    // Ativar somente depois de atualizar todos os leitores do ledger.
    revisionsEnabled: false,
    project: null,
    ledger: null,
    branch: 'main',
    // Quem decide. Sem valor, aprovar e recusar pedem a definição.
    conductor: null,
    // Referências de delegação permanente do condutor. Uma aprovação que cita
    // uma delas é classificada como `delegation`, e não como conversa.
    delegationRefs: [],
    thresholdPercent: 20,
    measurementCacheMinutes: 15,
    // Horas sem evento até uma tarefa ativa e sem impedimento contar como parada.
    staleHours: 72,
    maxCheckpointBytes: 25 * 1024 * 1024,
    keyEnv: 'VIBE_CORA_TASK_KEY',
    keyFile: null,
    cacheDir: null,
  },
  classify: {
    // Regras ordenadas: a primeira que casar decide a classe do caminho.
    // `match` aceita globs simples (`**`, `*`) e caminhos literais.
    rules: [
      {
        class: 'state',
        match: [
          '.agents/handoff.yaml',
          '.agents/handoff.input.yaml',
          '.agents/performance.jsonl',
          '.agents/friction.log',
          '.agents/constraints.yaml',
        ],
      },
      { class: 'general_docs', match: ['docs/decisions/**', 'README.md'] },
      { class: 'product_docs', match: ['ROADMAP.md', 'docs/**'] },
      {
        class: 'process',
        match: [
          '.github/**',
          'scripts/**',
          '.githooks/**',
          'tests/**',
          'test/**',
          'evals/**',
          'AGENTS.md',
          'CLAUDE.md',
          '.agents/**',
        ],
      },
      {
        class: 'runtime',
        match: [
          'src/**',
          'app/**',
          'lib/**',
          'client/**',
          'server/**',
          'public/**',
          'package.json',
          'package-lock.json',
          'Dockerfile',
        ],
      },
      { class: 'general_docs', match: ['*.md'] },
    ],
    unknownClass: 'runtime',
    // Classes que o fluxo de fechamento do consumidor toca DEPOIS do `new`
    // (ex.: um `roadmap-sync` que reescreve o ROADMAP). Unidas ao change_class.
    recordAlsoTouches: [],
  },
  audit: {
    // Base de `/api/release`. Precedência: `releaseBaseUrl` literal na config,
    // depois a env var nomeada em `releaseBaseUrlEnv`. Sem nenhum => a fonte é
    // reportada como indisponível.
    releaseBaseUrl: null,
    releaseBaseUrlEnv: 'HANDOFF_AUDIT_BASE_URL',
    quave: {
      envNameEnv: 'QUAVEONE_ENV_NAME',
      envTokenEnv: 'QUAVEONE_ENV_TOKEN',
      cliEnv: 'QUAVEONE_CLI', // caminho do binário; default: "quaveone" no PATH
    },
  },
};

function deepMerge(base, override) {
  if (Array.isArray(override)) return override.slice();
  if (
    override == null ||
    typeof override !== 'object' ||
    typeof base !== 'object' ||
    base == null ||
    Array.isArray(base)
  ) {
    return override === undefined ? base : override;
  }
  const out = { ...base };
  for (const key of Object.keys(override)) {
    out[key] = deepMerge(base[key], override[key]);
  }
  return out;
}

export function configPath(cwd, override) {
  return path.resolve(cwd, override || '.agents/handoff.config.json');
}

export function loadConfig(cwd = process.cwd(), override) {
  const file = configPath(cwd, override);
  if (!fs.existsSync(file)) {
    return { config: DEFAULT_CONFIG, path: file, exists: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: JSON inválido (${error.message}).`);
  }
  return { config: deepMerge(DEFAULT_CONFIG, parsed), path: file, exists: true };
}

export function expandHomePath(value, env = process.env) {
  if (typeof value !== 'string') return value;
  const home = env.HOME || os.homedir();
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(home, value.slice(2));
  }
  return value;
}

export function portableLocalPath(absolutePath, env = process.env) {
  if (typeof absolutePath !== 'string' || !absolutePath) return absolutePath;
  const home = path.resolve(env.HOME || os.homedir());
  const resolved = path.resolve(absolutePath);
  if (resolved === home) return '~';
  if (resolved.startsWith(`${home}${path.sep}`)) {
    return `~/${path.relative(home, resolved).split(path.sep).join('/')}`;
  }
  return resolved;
}

export function isLocalLedgerPath(ledger) {
  if (typeof ledger !== 'string' || !ledger.trim()) return false;
  const value = ledger.trim();
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) return false;
  if (/^[^/\\:]+:/.test(value)) return false;
  return true;
}

export function resolveLedgerPath(configured, env = process.env, cwd = process.cwd()) {
  const fromEnv = typeof env.VIBECORA_LEDGER === 'string' ? env.VIBECORA_LEDGER.trim() : '';
  const chosen = fromEnv || configured;
  if (!chosen) return null;
  const ledger = expandHomePath(chosen, env);
  // A escrita clona a partir do cache. Fixe o destino antes de mudar de diretório.
  return isLocalLedgerPath(ledger) && !path.isAbsolute(ledger) ? path.resolve(cwd, ledger) : ledger;
}

export function taskConfig(config, env = process.env, cwd = process.cwd()) {
  const tasks = config.tasks || {};
  if (!tasks.enabled) throw new Error('Sistema de tarefas desativado na configuração.');
  if (!tasks.project) throw new Error('tasks.project é obrigatório.');
  const ledger = resolveLedgerPath(tasks.ledger, env, cwd);
  if (!ledger) throw new Error('tasks.ledger é obrigatório.');
  return { ...tasks, ledger };
}

// `files.handoff` nulo = a passagem mora no ledger e o projeto não tem retrato.
export const usesSnapshot = (config) => Boolean(config.files.handoff);
export const NO_SNAPSHOT = 'este projeto não usa retrato (files.handoff nulo): a passagem está no ledger.';
