import type { FieldError } from '@shared/errors/http-error'

/**
 * A linha do relatório dos LOTES de boleto (COB.E7.P1, contrato na §6 da ficha): a forma e os códigos que valem para os dois
 * lotes, emitir e registrar, e os textos do registro. São códigos que SÓ existem no relatório, fora do catálogo de erros; a
 * recusa sai com o código e o texto de hoje. Módulo sem banco.
 */
export interface BatchUndone {
  /** `refused` não pode · `retry` nada foi feito, repetir · `unconfirmed` pode ter sido feito. */
  outcome: 'refused' | 'retry' | 'unconfirmed'
  code:    string
  error:   string
  fields?: FieldError[]
}

/** Passado este tempo, o lote não começa item novo: é a requisição de quem está com a tela aberta. */
export const BATCH_BUDGET_MS = 20_000

/** O item que o lote nem tentou. */
export const BATCH_STOPPED = 'BATCH_STOPPED'
/** Falha técnica sem efeito. O erro verdadeiro vai só no log. */
export const BATCH_INTERNAL_ERROR = 'INTERNAL_ERROR'

/** Por que o lote de registro parou antes do fim. */
export type RegisterStop = 'time' | 'bank-rate-limit' | 'bank-unavailable' | 'bank-credential'

export const SLIP_NOT_ATTEMPTED_MSG: Record<RegisterStop, string> = {
  'time':             'Boleto não tentado: o tempo desta chamada acabou',
  'bank-rate-limit':  'Boleto não tentado: o limite de chamadas ao banco foi atingido',
  'bank-unavailable': 'Boleto não tentado: o banco está fora do ar',
  'bank-credential':  'Boleto não tentado: o banco recusou o certificado ou a senha do canal desta conta',
}
export const SLIP_REGISTRATION_FAILED_MSG = 'Falha técnica ao registrar este boleto. Tente de novo'

/** O banco PODE ter registrado. Os 10 minutos são o `IN_FLIGHT_MINUTES`: só depois deles o sistema pergunta ao banco (D-I13). */
export const BANK_SLIP_REGISTRATION_UNCONFIRMED = 'BANK_SLIP_REGISTRATION_UNCONFIRMED'
export const BANK_SLIP_REGISTRATION_UNCONFIRMED_MSG =
  'Não deu para confirmar se o banco registrou este boleto. Espere 10 minutos e registre de novo: '
  + 'o sistema pergunta ao banco antes de mandar outra vez'
