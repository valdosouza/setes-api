import logger from '@shared/logger/logger'
import { HttpError } from '@shared/errors/http-error'
import { contentionToHttpError } from '@shared/db/contention'
import { runWithOperationClock } from '@shared/time-zone'
import { BankSlipScope, issueSlip } from './bank-slips.service'
import { BatchIssueBankSlipDto } from './bank-slips.dto'
import { BatchIssueEntry, BatchIssueReport } from './bank-slips.interface'
import { BankSlipIssueUnknownError } from './bank-slips.errors'
import { BATCH_STOPPED, BATCH_INTERNAL_ERROR } from '@shared/bank-slip-registration/batch-lines'
import {
  TITLE_NOT_ATTEMPTED_TIME_MSG, SLIP_ISSUE_FAILED_MSG,
  BANK_SLIP_ISSUE_UNCONFIRMED, BANK_SLIP_ISSUE_UNCONFIRMED_MSG,
} from './bank-slips.messages'

/** Passado este tempo, o lote não começa item novo: é a requisição de quem está com a tela aberta. */
export const BATCH_BUDGET_MS = 20_000

/**
 * Lote de EMISSÃO (COB.E7.P1.T2, PM-62): um boleto por título, com o vencimento do título. Não há regra de emissão aqui:
 * cada título passa pela `issueSlip` de sempre, na transação dela, e o desfecho vira uma linha. Um título com problema não
 * derruba os outros (D7), e o relatório é sempre 200, mesmo com tudo recusado (D24). Nada é repetido sozinho.
 */
export async function issueSlipBatch(input: BatchIssueBankSlipDto, scope: BankSlipScope): Promise<BatchIssueReport> {
  const titles = [...new Map(input.titles.map(t => [`${t.orderId}-${t.parcel}`, t])).values()]
  const deadline = Date.now() + BATCH_BUDGET_MS
  const results: BatchIssueEntry[] = []
  let stoppedBy: BatchIssueReport['stoppedBy'] = null
  for (const title of titles) {
    if (Date.now() >= deadline) stoppedBy = 'time'
    results.push(stoppedBy
      ? { ...title, outcome: 'retry', code: BATCH_STOPPED, error: TITLE_NOT_ATTEMPTED_TIME_MSG }
      // Q-TZ9: relógio por boleto — o lote que cruza a meia-noite não emite com a data de ontem
      : await runWithOperationClock(new Date(), () => issueOneInBatch(title, input, scope)))
  }
  const count = (outcome: BatchIssueEntry['outcome']) => results.filter(r => r.outcome === outcome).length
  return {
    requested: titles.length, issued: count('issued'), refused: count('refused'), retry: count('retry'),
    unconfirmed: count('unconfirmed'), stoppedBy, retryAfterSeconds: null, results,
  }
}

/** UM título do lote: emite e traduz o desfecho em linha. Nunca lança (D7), e a mensagem do banco de dados só vai no log. */
async function issueOneInBatch(
  title: { orderId: number; parcel: number }, input: BatchIssueBankSlipDto, scope: BankSlipScope
): Promise<BatchIssueEntry> {
  try {
    const r = await issueSlip({ agreementId: input.agreementId, titles: [title], paymentTypeId: input.paymentTypeId }, scope)
    return {
      ...title, outcome: 'issued', slipId: r.id, ourNumber: r.ourNumber, documentNumber: r.documentNumber,
      value: r.value, dtExpiration: r.dtExpiration,
    }
  } catch (err) {
    const busy = contentionToHttpError(err)
    if (busy) return { ...title, outcome: 'retry', code: busy.code!, error: busy.message }
    if (err instanceof HttpError && err.statusCode < 500) {
      return {
        ...title, outcome: 'refused', code: err.code ?? String(err.statusCode), error: err.message,
        ...(err.fields ? { fields: err.fields } : {}),
      }
    }
    const unconfirmed = err instanceof BankSlipIssueUnknownError
    logger.error('Falha técnica no lote de emissão de boletos', { institutionId: scope.institutionId, ...title, unconfirmed, err })
    return unconfirmed
      ? { ...title, outcome: 'unconfirmed', code: BANK_SLIP_ISSUE_UNCONFIRMED, error: BANK_SLIP_ISSUE_UNCONFIRMED_MSG }
      : { ...title, outcome: 'retry', code: BATCH_INTERNAL_ERROR, error: SLIP_ISSUE_FAILED_MSG }
  }
}
