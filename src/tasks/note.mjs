import { TaskRefusal } from './refusal.mjs';

// Nota de passagem: o que o próximo agente precisa e o Git não diz. É relato;
// não aprova, não desbloqueia e não substitui medição.
export const MAX_NOTE_BYTES = 8 * 1024;

const text = (value) => typeof value === 'string' && value.trim() !== '';
const oneOf = (...values) => (value) => values.includes(value);
const listOf = (valid) => (value) => Array.isArray(value) && value.length > 0 && value.every(valid);
const shape = (fields) => (value) => value !== null && typeof value === 'object' &&
  Object.keys(value).length === Object.keys(fields).length &&
  Object.entries(fields).every(([key, valid]) => valid(value[key]));
const reasoned = listOf(shape({ what: text, why: text }));

const FIELDS = {
  next: [text, 'texto'],
  done: [listOf(text), 'lista de textos'],
  tests: [listOf(shape({ command: text, result: oneOf('pass', 'fail', 'not_run') })),
    'lista de {command, result: pass|fail|not_run}'],
  decisions: [reasoned, 'lista de {what, why}'],
  discarded: [reasoned, 'lista de {what, why}'],
  risks: [listOf(text), 'lista de textos'],
  model: [text, 'texto'],
};

const invalid = (message) => new TaskRefusal('NOTE_INVALID', message);

export function parseNote(raw, { nextRequired = false, forbiddenTerms = [] } = {}) {
  const bytes = Buffer.byteLength(raw);
  if (bytes > MAX_NOTE_BYTES) {
    throw invalid(`A nota tem ${bytes} bytes; o limite é ${MAX_NOTE_BYTES}. Aponte a evidência em vez de copiá-la.`);
  }
  let note;
  try {
    note = JSON.parse(raw);
  } catch {
    throw invalid('A nota não é JSON válido.');
  }
  if (note === null || typeof note !== 'object' || Array.isArray(note)) {
    throw invalid('A nota precisa ser um objeto JSON.');
  }
  const keys = Object.keys(note);
  if (!keys.length) throw invalid('A nota está vazia.');
  for (const key of keys) {
    if (!Object.hasOwn(FIELDS, key)) {
      throw invalid(`Campo desconhecido na nota: ${key}. Use ${Object.keys(FIELDS).join(', ')}.`);
    }
    const [valid, expected] = FIELDS[key];
    if (!valid(note[key])) throw invalid(`${key} precisa ser ${expected}.`);
  }
  if (nextRequired && !note.next) throw invalid('Diga em next o próximo passo.');
  const lower = JSON.stringify(note).toLowerCase();
  if (forbiddenTerms.some((term) => lower.includes(term.toLowerCase()))) {
    throw invalid('A nota contém termo proibido (HANDOFF_FORBIDDEN_TERMS).');
  }
  return note;
}
