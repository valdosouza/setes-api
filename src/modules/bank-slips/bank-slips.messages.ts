/**
 * Códigos e textos das linhas que SÓ existem no relatório dos lotes de boleto (COB.E7.P1, contrato na §6 da ficha): não
 * são recusas do catálogo de erros. As recusas saem com o código e o texto de hoje. Módulo sem banco.
 */

/** O item que o lote nem tentou. */
export const BATCH_STOPPED = 'BATCH_STOPPED'
/** Falha técnica que não deixou nada feito. O erro verdadeiro vai só no log. */
export const BATCH_INTERNAL_ERROR = 'INTERNAL_ERROR'

export const TITLE_NOT_ATTEMPTED_TIME_MSG = 'Título não tentado: o tempo desta chamada acabou'
export const SLIP_ISSUE_FAILED_MSG = 'Falha técnica ao emitir este boleto: nada foi gravado. Tente de novo'

/** O boleto PODE existir: quem repete é o operador, e repetir é seguro (o já emitido volta TITLE_HAS_OPEN_SLIP). */
export const BANK_SLIP_ISSUE_UNCONFIRMED = 'BANK_SLIP_ISSUE_UNCONFIRMED'
export const BANK_SLIP_ISSUE_UNCONFIRMED_MSG =
  'Não deu para confirmar se o boleto deste título foi emitido: a conexão com o banco de dados caiu na hora de gravar. '
  + 'Repita o título: se o boleto já existir, a resposta traz o número dele'
