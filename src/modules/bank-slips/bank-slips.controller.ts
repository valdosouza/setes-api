import { Request, Response } from 'express'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import {
  issueBankSlipDto, batchIssueBankSlipDto, settleBankSlipDto, cancelBankSlipDto, reverseBankSlipDto,
} from './bank-slips.dto'
import {
  BankSlipScope, parseState, parsePendingOnly, parseUnregisteredOnly, parseOptionalDate, fetchBankSlips, fetchBankSlipWithRegistrations, fetchAgreementsLookup,
  fetchOpenTitles, issueSlip, settleSlip, cancelSlip, reverseSlip,
  BANK_SLIP_SEARCH_CRITERIA, BANK_SLIP_LIST_SORTING, fetchBankSlipSearchCriteria, fetchAgreementSearchLookup,
} from './bank-slips.service'
import { issueSlipBatch } from './bank-slips.batch.service'

/** Escopo SEMPRE do JWT (institution + autor das ações). */
function scopeOf(req: Request): BankSlipScope {
  const { schemaName, institutionId, userId } = req.institution!
  return { schemaName, institutionId, userId: Number(userId) }
}

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const status = parseState(req.query.status)
    const pendingOnly = parsePendingOnly(req.query.pending)
    const unregisteredOnly = parseUnregisteredOnly(req.query.unregistered)
    const query = await parseListQuery(req, 'bank-slips', BANK_SLIP_SEARCH_CRITERIA, BANK_SLIP_LIST_SORTING)
    res.json(pagedEnvelope(query, await fetchBankSlips(status, query, scopeOf(req), pendingOnly, unregisteredOnly)))
  } catch (err) {
    handleError(res, err, 'bank-slips GET')
  }
}

/** GET /search-criteria — lista branca da pesquisa avançada (D-BA2). */
export async function searchCriteria(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchBankSlipSearchCriteria() })
  } catch (err) {
    handleError(res, err, 'bank-slips/search-criteria GET')
  }
}

/** GET /agreement-lookup — critério "carteira" (ativas e inativas). */
export async function agreementSearchLookup(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchAgreementSearchLookup(String(req.query.filter ?? '').trim(), scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/agreement-lookup GET')
  }
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    res.json({ ok: true, data: await fetchBankSlipWithRegistrations(id, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/:id GET')
  }
}

export async function agreementsLookup(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchAgreementsLookup(scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/agreements GET')
  }
}

export async function openTitlesLookup(req: Request, res: Response): Promise<void> {
  try {
    const filter = String(req.query.filter ?? '')
    const rawCustomer = req.query.customerId
    const customerId = rawCustomer == null || rawCustomer === '' ? null : Number(rawCustomer)
    if (customerId !== null && !Number.isInteger(customerId)) {
      res.status(400).json({ error: 'customerId inválido', fields: [{ field: 'customerId', message: 'Inválido' }] })
      return
    }
    const due = { from: parseOptionalDate(req.query.dueFrom, 'dueFrom'), to: parseOptionalDate(req.query.dueTo, 'dueTo') }
    const { rows, truncated } = await fetchOpenTitles(filter, customerId, scopeOf(req), due)
    res.json({ ok: true, data: rows, truncated })
  } catch (err) {
    handleError(res, err, 'bank-slips/open-titles GET')
  }
}

export async function issue(req: Request, res: Response): Promise<void> {
  const body = parseBody(issueBankSlipDto, req, res)
  if (body === null) return
  try {
    const result = await issueSlip(body, scopeOf(req))
    logger.info('Boleto emitido', { institutionId: req.institution!.institutionId, ...result })
    res.status(201).json({ ok: true, data: result })
  } catch (err) {
    handleError(res, err, 'bank-slips POST')
  }
}

/** COB.E7.P1: 200 mesmo com tudo recusado (D24) — quem diz o que houve com cada título é a linha dele. */
export async function batchIssue(req: Request, res: Response): Promise<void> {
  const body = parseBody(batchIssueBankSlipDto, req, res)
  if (body === null) return
  try {
    const { results, retryAfterSeconds, ...counters } = await issueSlipBatch(body, scopeOf(req))
    logger.info('Lote de emissão de boletos', { institutionId: req.institution!.institutionId, ...counters })
    res.json({ ok: true, data: { ...counters, retryAfterSeconds, results } })
  } catch (err) {
    handleError(res, err, 'bank-slips/batch-issue POST')
  }
}

export async function settle(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(settleBankSlipDto, req, res)
  if (body === null) return
  try {
    res.status(201).json({ ok: true, data: await settleSlip(id, body, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/:id/settle POST')
  }
}

export async function cancel(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(cancelBankSlipDto, req, res)
  if (body === null) return
  try {
    res.status(201).json({ ok: true, data: await cancelSlip(id, body, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/:id/cancel POST')
  }
}

export async function reverse(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(reverseBankSlipDto, req, res)
  if (body === null) return
  try {
    res.status(201).json({ ok: true, data: await reverseSlip(id, body, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'bank-slips/:id/reverse POST')
  }
}
