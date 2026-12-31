import { Request, Response } from 'express'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import { configValueDto } from './interface-configs.dto'
import {
  fetchVitrine, fetchVitrineSearchCriteria, INTERFACE_CONFIG_SEARCH_CRITERIA, INTERFACE_CONFIG_LIST_SORTING, fetchResolvedConfigs, fetchResolvedConfigsByKey,
  saveConfigValue, saveConfigValueByKey,
} from './interface-configs.service'
import { ErrorCodes } from '@shared/errors/error-codes'

const CONFIG_NAME_RE = /^[a-z][a-z0-9_]{0,49}$/
const MODULE_KEY_RE  = /^[a-z][a-z0-9_-]{0,99}$/

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const query = await parseListQuery(req, 'interface-configs', INTERFACE_CONFIG_SEARCH_CRITERIA, INTERFACE_CONFIG_LIST_SORTING)
    res.json(pagedEnvelope(query, await fetchVitrine(req.institution!, query)))
  } catch (err) {
    handleError(res, err, 'interface-configs GET')
  }
}

/** GET /search-criteria — lista branca da pesquisa avançada da vitrine (D-BA2). */
export async function searchCriteria(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchVitrineSearchCriteria() })
  } catch (err) {
    handleError(res, err, 'interface-configs/search-criteria GET')
  }
}

export async function getConfigs(req: Request, res: Response): Promise<void> {
  const interfaceId = parseId(req, res)
  if (interfaceId === null) return
  try {
    res.json({ ok: true, data: await fetchResolvedConfigs(req.institution!, interfaceId) })
  } catch (err) {
    handleError(res, err, 'interface-configs/:id GET')
  }
}

export async function getConfigsByKey(req: Request, res: Response): Promise<void> {
  const moduleKey = String(req.params.moduleKey ?? '')
  if (!MODULE_KEY_RE.test(moduleKey)) {
    res.status(400).json({ error: 'moduleKey inválido' })
    return
  }
  try {
    res.json({ ok: true, data: await fetchResolvedConfigsByKey(req.institution!, moduleKey) })
  } catch (err) {
    handleError(res, err, 'interface-configs/key/:moduleKey GET')
  }
}

export async function putValueByKey(req: Request, res: Response): Promise<void> {
  const moduleKey = String(req.params.moduleKey ?? '')
  if (!MODULE_KEY_RE.test(moduleKey)) {
    res.status(400).json({ error: 'moduleKey inválido' })
    return
  }
  const name = String(req.params.name ?? '')
  if (!CONFIG_NAME_RE.test(name)) {
    res.status(400).json({ error: 'name inválido' })
    return
  }
  const body = parseBody(configValueDto, req, res)
  if (body === null) return
  // D-PV2/A-PV6: esta porta é ABERTA (o itens/página de toda lista grava aqui) — então só o override PESSOAL; o valor da
  // institution (target 'I') tem UMA porta, a do painel (`PUT /:id/:name`, guardada por ALTERAR do painel)
  if (body.target !== 'U') {
    res.status(403).json({ error: 'O valor da institution se grava pelo painel de configurações',
      code: ErrorCodes.CONFIG_INSTITUTION_VIA_PANEL, fields: [] })
    return
  }
  try {
    await saveConfigValueByKey(req.institution!, moduleKey, name, body)
    logger.info('Valor de configuração salvo (por chave)', {
      institutionId: req.institution!.institutionId,
      moduleKey, name, target: body.target,
    })
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'interface-configs/key/:moduleKey/:name PUT')
  }
}

export async function putValue(req: Request, res: Response): Promise<void> {
  const interfaceId = parseId(req, res)
  if (interfaceId === null) return
  const name = String(req.params.name ?? '')
  if (!CONFIG_NAME_RE.test(name)) {
    res.status(400).json({ error: 'name inválido' })
    return
  }
  const body = parseBody(configValueDto, req, res)
  if (body === null) return
  try {
    await saveConfigValue(req.institution!, interfaceId, name, body)
    logger.info('Valor de configuração salvo', {
      institutionId: req.institution!.institutionId,
      interfaceId, name, target: body.target,
    })
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'interface-configs/:id/:name PUT')
  }
}
