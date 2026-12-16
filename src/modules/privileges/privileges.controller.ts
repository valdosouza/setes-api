import { Request, Response } from 'express'
import { handleError, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import {
  fetchPrivileges, fetchPrivilege,
  PRIVILEGE_SEARCH_CRITERIA, fetchPrivilegeSearchCriteria,
} from './privileges.service'

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const query = await parseListQuery(req, 'privileges', PRIVILEGE_SEARCH_CRITERIA)
    res.json(pagedEnvelope(query, await fetchPrivileges(query)))
  } catch (err) {
    handleError(res, err, 'privileges GET')
  }
}

/** GET /search-criteria — lista branca da pesquisa avançada (D-BA2). */
export async function searchCriteria(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchPrivilegeSearchCriteria() })
  } catch (err) {
    handleError(res, err, 'privileges/search-criteria GET')
  }
}

export async function getById(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    res.json({ ok: true, data: await fetchPrivilege(id) })
  } catch (err) {
    handleError(res, err, 'privileges/:id GET')
  }
}
