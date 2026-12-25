// Códigos estáveis de recusa, para o agente decidir sem interpretar prosa.
// O nome é o valor público: acrescente, mas não renomeie nem reaproveite.
export const REFUSALS = Object.freeze({
  NOT_FOUND: 'NOT_FOUND',
  INCOMPLETE_DELIVERY: 'INCOMPLETE_DELIVERY',
  ID_REQUIRED: 'ID_REQUIRED',
  USE_CLAIM: 'USE_CLAIM',
  USE_RESUME: 'USE_RESUME',
  NOT_CLAIMABLE: 'NOT_CLAIMABLE',
  ALREADY_YOURS: 'ALREADY_YOURS',
  DEPENDENCY: 'DEPENDENCY',
  IMPEDED: 'IMPEDED',
  REASON_REQUIRED: 'REASON_REQUIRED',
  OWNER_ACTIVE: 'OWNER_ACTIVE',
  NOT_YOURS: 'NOT_YOURS',
  CODE_REQUIRED: 'CODE_REQUIRED',
  NOTE_INVALID: 'NOTE_INVALID',
  // Sem código próprio: entrada ou estado inválido, e disputa na gravação.
  INVALID: 'INVALID',
  CONFLICT: 'CONFLICT',
});

export class TaskRefusal extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TaskRefusal';
    this.code = REFUSALS[code];
  }
}
