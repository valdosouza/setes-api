import { Request, Response } from 'express'
import { handleError, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import { isSuper } from '@shared/auth/roles'
import { InstitutionInterfacesScope } from './institution-interfaces.interface'
import { fetchClients, fetchGrants } from './institution-interfaces.service'

function scopeOf(req: Request): InstitutionInterfacesScope {
  return { isSuper: isSuper(req.institution), userId: req.institution!.userId }
}

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const query = await parseListQuery(req, 'institution-interfaces')
    res.json(pagedEnvelope(query, await fetchClients(query, scopeOf(req))))
  } catch (err) {
    handleError(res, err, 'institution-interfaces GET')
  }
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    res.json({ ok: true, data: await fetchGrants(id, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'institution-interfaces/:id GET')
  }
}
