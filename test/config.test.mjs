import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_CONFIG,
  expandHomePath,
  loadConfig,
  portableLocalPath,
  resolveLedgerPath,
  taskConfig,
} from '../src/config.mjs';

test('sem arquivo => defaults, exists false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  const { config, exists } = loadConfig(dir);
  assert.equal(exists, false);
  assert.deepEqual(config.classify.rules, DEFAULT_CONFIG.classify.rules);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('merge em profundidade; listas substituem', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(dir, '.agents'));
  fs.writeFileSync(
    path.join(dir, '.agents/handoff.config.json'),
    JSON.stringify({
      platform: 'quave-one',
      git: { mainRef: 'trunk' },
      audit: { releaseBaseUrl: 'https://x.example' },
      classify: { rules: [{ class: 'runtime', match: ['**'] }] },
    }),
  );
  const { config, exists } = loadConfig(dir);
  assert.equal(exists, true);
  assert.equal(config.platform, 'quave-one');
  assert.equal(config.git.mainRef, 'trunk');
  assert.equal(config.audit.releaseBaseUrl, 'https://x.example');
  // env var name preservado do default (merge)
  assert.equal(config.audit.releaseBaseUrlEnv, 'HANDOFF_AUDIT_BASE_URL');
  // lista substituída, não mesclada
  assert.equal(config.classify.rules.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('JSON inválido => erro claro', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(dir, '.agents'));
  fs.writeFileSync(path.join(dir, '.agents/handoff.config.json'), '{ nope');
  assert.throws(() => loadConfig(dir), /JSON inválido/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tasks.ledger expande ~/, preserva portabilidade e aceita override por VIBECORA_LEDGER', () => {
  const env = { HOME: '/home/pessoa' };
  assert.equal(expandHomePath('~/.local/share/vibecora-ledger/ledger.git', env), '/home/pessoa/.local/share/vibecora-ledger/ledger.git');
  assert.equal(expandHomePath('https://example.invalid/ledger.git', env), 'https://example.invalid/ledger.git');
  assert.equal(portableLocalPath('/home/pessoa/repos/ledger.git', env), '~/repos/ledger.git');
  assert.equal(portableLocalPath('/opt/shared/ledger.git', env), '/opt/shared/ledger.git');

  const cfg = { tasks: { enabled: true, project: 'loja', ledger: '~/repos/ledger.git' } };
  assert.equal(taskConfig(cfg, env).ledger, '/home/pessoa/repos/ledger.git');
  assert.equal(cfg.tasks.ledger, '~/repos/ledger.git', 'não muta a configuração original');

  const overridden = taskConfig(cfg, { ...env, VIBECORA_LEDGER: '~/outro/ledger.git' });
  assert.equal(overridden.ledger, '/home/pessoa/outro/ledger.git');

  const fromEnvOnly = taskConfig({ tasks: { enabled: true, project: 'loja', ledger: null } }, { ...env, VIBECORA_LEDGER: '/srv/ledger.git' });
  assert.equal(fromEnvOnly.ledger, '/srv/ledger.git');

  assert.equal(resolveLedgerPath(null, env), null);
  assert.throws(() => taskConfig({ tasks: { enabled: true, project: 'loja', ledger: null } }, env), /tasks\.ledger é obrigatório/);
});

test('resolve o caminho relativo antes de usar o cache e preserva os endereços Git', () => {
  const cwd = path.join(os.tmpdir(), 'projeto');
  const cfg = { tasks: { enabled: true, project: 'loja', ledger: '../fila.git' } };
  assert.equal(taskConfig(cfg, {}, cwd).ledger, path.resolve(cwd, '../fila.git'));
  assert.equal(taskConfig(cfg, { VIBECORA_LEDGER: './fila.git' }, cwd).ledger, path.join(cwd, 'fila.git'));
  assert.equal(cfg.tasks.ledger, '../fila.git');
  for (const url of ['file:///tmp/fila.git', 'https://example.invalid/fila.git',
    'ssh://git@example.invalid/fila.git', 'git@example.invalid:fila.git', 'host:fila.git']) {
    assert.equal(resolveLedgerPath(url, {}, cwd), url);
    assert.equal(resolveLedgerPath(null, { VIBECORA_LEDGER: url }, cwd), url);
  }
});
