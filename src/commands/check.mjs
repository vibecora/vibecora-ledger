import fs from 'node:fs';
import path from 'node:path';

import { makeClassifier } from '../classify.mjs';
import { usesSnapshot } from '../config.mjs';
import { makeGitFacts } from '../gitFacts.mjs';
import { evaluateOpening } from '../opening.mjs';
import { validateHandoff } from '../schema.mjs';
import { parseYaml } from '../yaml.mjs';
import { readConstraints } from './start.mjs';

function parseJsonl(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch (e) {
        throw new Error(`performance.jsonl:${i + 1}: JSON inválido (${e.message}).`);
      }
    });
}

function report(args, errors, ok) {
  if (args.json) console.log(JSON.stringify({ ok: errors.length === 0, errors }, null, 2));
  else if (errors.length === 0) console.log(ok);
  else {
    console.error('handoff inconsistente:');
    errors.forEach((e) => console.error(`- ${e}`));
  }
  return errors.length === 0 ? 0 : 1;
}

// Sem retrato, o que resta conferir offline são as travas do repositório.
function checkConstraints(args, { cwd, config }) {
  const git = makeGitFacts({ cwd, mainRef: config.git?.mainRef || 'main' });
  const { readings, errors } = readConstraints({ cwd, config, git });
  const { reason } = evaluateOpening({ snapshotUsed: false, ...readings }).detectors.constraint_dropped;
  return report(args, [...errors, ...(reason ? [reason] : [])],
    `travas consistentes (${readings.currentConstraints.length}); a passagem está no ledger.`);
}

export function run(args, { cwd, config }) {
  if (!usesSnapshot(config)) return checkConstraints(args, { cwd, config });
  const handoffPath = path.resolve(cwd, config.files.handoff);
  if (!fs.existsSync(handoffPath)) {
    console.error(`retrato não encontrado: ${handoffPath}`);
    return 2;
  }
  const handoff = parseYaml(fs.readFileSync(handoffPath, 'utf8'));

  const perfPath = path.resolve(cwd, config.files.performance);
  let performanceEvents = [];
  try {
    if (fs.existsSync(perfPath)) {
      performanceEvents = parseJsonl(fs.readFileSync(perfPath, 'utf8'));
    }
  } catch (e) {
    console.error(String(e.message));
    return 2;
  }

  const git = makeGitFacts({ cwd, mainRef: config.git?.mainRef || 'main' });
  const classifier = makeClassifier(config);
  const errors = validateHandoff({
    handoff,
    performanceEvents,
    git: {
      changedPaths: git.changedPathsSince(git.baseRef()),
      commitExists: git.commitExists,
      mainContains: git.mainContains,
      isAncestor: git.isAncestor,
    },
    classifier,
  });

  return report(args, errors, `handoff ${handoff.run_id} consistente.`);
}
