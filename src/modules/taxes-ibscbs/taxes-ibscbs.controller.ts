import { Request, Response } from 'express'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import { assertClientRequired } from '@shared/field-config'
import { taxesIbscbsBodyDto } from './taxes-ibscbs.dto'
import {
  TaxesIbscbsScope, fetchTaxesIbscbsList, fetchTaxesIbscbs, createTaxesIbscbs, editTaxesIbscbs, removeTaxesIbscbs,
  TAXES_IBSCBS_SEARCH_CRITERIA, fetchTaxesIbscbsSearchCriteria,
} from './taxes-ibscbs.service'

/** Escopo SEMPRE do JWT (cadastro por estabelecimento). */
function scopeOf(req: Request): TaxesIbscbsScope {
  const { schemaName, institutionId } = req.institution!
  return { schemaName, institutionId }
}

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const query = await parseListQuery(req, 'taxes-ibscbs', TAXES_IBSCBS_SEARCH_CRITERIA)
    res.json(pagedEnvelope(query, await fetchTaxesIbscbsList(query, scopeOf(req))))
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs GET')
  }
}

/** GET /search-criteria — lista branca da pesquisa avançada (D-BA2). */
export async function searchCriteria(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchTaxesIbscbsSearchCriteria() })
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs/search-criteria GET')
  }
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    res.json({ ok: true, data: await fetchTaxesIbscbs(id, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs/:id GET')
  }
}

export async function create(req: Request, res: Response): Promise<void> {
  const body = parseBody(taxesIbscbsBodyDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'taxes-ibscbs', body)
    const id = await createTaxesIbscbs(body, scopeOf(req))
    logger.info('Registro da reforma tributária criado', { institutionId: req.institution!.institutionId, id })
    res.status(201).json({ ok: true, data: { id } })
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs POST')
  }
}

export async function update(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(taxesIbscbsBodyDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'taxes-ibscbs', body)
    await editTaxesIbscbs(id, body, scopeOf(req))
    res.json({ ok: true, data: { id } })
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs/:id PUT')
  }
}

export async function remove(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    await removeTaxesIbscbs(id, scopeOf(req))
    res.json({ ok: true, data: { id } })
  } catch (err) {
    handleError(res, err, 'taxes-ibscbs/:id DELETE')
  }
}
