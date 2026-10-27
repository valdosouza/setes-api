import { Request, Response } from 'express'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import { assertClientRequired } from '@shared/field-config'
import { institutionZoneFor, withZoneWall } from '@shared/time-zone'
import { terminalCreateDto, terminalUpdateDto } from './terminals.dto'
import {
  TerminalScope, fetchTerminals, fetchTerminal, createTerminal, editTerminal, removeTerminal,
  fetchTerminalLookup, fetchTerminalSearchCriteria, TERMINAL_SEARCH_CRITERIA,
} from './terminals.service'

/** Escopo SEMPRE do JWT (cadastro por institution — o terminal é do ESTABELECIMENTO, D-TM8). */
function scopeOf(req: Request): TerminalScope {
  const { schemaName, institutionId } = req.institution!
  return { schemaName, institutionId }
}

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const query = await parseListQuery(req, 'terminals', TERMINAL_SEARCH_CRITERIA)
    const scope = scopeOf(req)
    const paged = await fetchTerminals(query, scope)
    // PADROES §10: instante (UTC do banco) sai para o app na hora de parede do estabelecimento
    const zone = await institutionZoneFor(scope.schemaName, scope.institutionId)
    res.json(pagedEnvelope(query, {
      rows: paged.rows.map(r => withZoneWall(r, ['pairedAt'] as const, zone)), total: paged.total,
    }))
  } catch (err) {
    handleError(res, err, 'terminals GET')
  }
}

/** GET /search-criteria — lista branca da pesquisa avançada (D-BA2). */
export async function searchCriteria(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchTerminalSearchCriteria() })
  } catch (err) {
    handleError(res, err, 'terminals/search-criteria GET')
  }
}

export async function lookup(req: Request, res: Response): Promise<void> {
  try {
    const filter = String(req.query.filter ?? '')
    res.json({ ok: true, data: await fetchTerminalLookup(filter, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'terminals/lookup GET')
  }
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    const scope = scopeOf(req)
    const row = await fetchTerminal(id, scope)
    const zone = await institutionZoneFor(scope.schemaName, scope.institutionId)
    res.json({ ok: true, data: withZoneWall(row, ['pairedAt'] as const, zone) })
  } catch (err) {
    handleError(res, err, 'terminals/:id GET')
  }
}

export async function create(req: Request, res: Response): Promise<void> {
  const body = parseBody(terminalCreateDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'terminals', body)
    const id = await createTerminal(body, scopeOf(req))
    logger.info('Terminal registrado', {
      institutionId: req.institution!.institutionId, userId: req.institution!.userId, id, kind: body.kind,
    })
    res.status(201).json({ ok: true, data: { id } })
  } catch (err) {
    handleError(res, err, 'terminals POST')
  }
}

export async function update(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(terminalUpdateDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'terminals', body)
    await editTerminal(id, body, scopeOf(req))
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'terminals/:id PUT')
  }
}

export async function remove(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    await removeTerminal(id, scopeOf(req))
    logger.info('Terminal excluído (soft delete)', {
      institutionId: req.institution!.institutionId, userId: req.institution!.userId, id,
    })
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'terminals/:id DELETE')
  }
}
