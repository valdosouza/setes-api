import { invalidateInstitutionZone } from '@shared/time-zone'
import { InstitutionPayload } from '@shared/types/express'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import { assertCanConfigure, canConfigure } from '@shared/auth/configure-privilege'
import { interfaceAcquiredFor } from '@shared/auth/require-privilege'
import { findInterfaceIdByKey } from '@shared/field-config'
import {
  ResolvedConfig, getResolvedConfigs, getResolvedConfigsByKey,
  invalidateInterfaceConfig, validateConfigContent, listCatalogConfigs,
} from '@shared/interface-config'
import {
  InterfaceVitrineRow, listVitrine, interfaceExists, vitrineListSorting, vitrineSearchCriteria,
} from '@shared/interface-vitrine'
import { ConfigValueInput } from './interface-configs.interface'
import {
  getConfigValue, upsertConfigValue, deleteConfigValue,
} from './interface-configs.repository'

/**
 * Regra do painel de configurações (decisões 4, 7 e 9 do Framework de
 * Configurações): vitrine com todas as interfaces; configs resolvidas
 * (usuário → institution → default); gravação só em interface adquirida
 * (D-PV24: o super escapa; D-PV39: a tela do Super delegável conta como adquirida pela Setes).
 * D-PV25/D-PV26 (Valdo 2026-10-20): o valor da INSTITUTION ('I') é de quem tem CONFIGURAR na interface ALVO (regular
 * incluído; admin passa; o super escapa) — a decisão 4 do Framework ("só o admin") foi SUPERADA nessa parte. O override
 * PESSOAL ('U') segue de qualquer usuário quando o catálogo autoriza (A-PV6). Só grava o que DIVERGE do herdado (nota b).
 * `canConfigure` sai em cada config resolvida (aditivo) para a tela decidir o alvo do salvar.
 */

/** Lista branca da vitrine deste painel (peça @shared/interface-vitrine — D-BA20). */
export const INTERFACE_CONFIG_SEARCH_CRITERIA = vitrineSearchCriteria('interface-configs')

/** Por que campos o painel ordena (SETES-APP#54). */
export const INTERFACE_CONFIG_LIST_SORTING = vitrineListSorting('interface-configs')

/** Critérios da pesquisa avançada servidos ao app (D-BA2) — sem expressão SQL. */
export async function fetchVitrineSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(INTERFACE_CONFIG_SEARCH_CRITERIA)
}

export async function fetchVitrine(
  institution: InstitutionPayload, query: ListQuery
): Promise<PagedRows<InterfaceVitrineRow>> {
  return listVitrine(query, institution.schemaName, institution.institutionId)
}

/** Config resolvida + `canConfigure` (D-PV25): a tela decide o alvo ('I' × 'U') pelo que a API diz, não pelo perfil. */
export type ResolvedConfigForUser = ResolvedConfig & { canConfigure: boolean }

async function withCanConfigure(
  institution: InstitutionPayload, interfaceId: number, configs: ResolvedConfig[]
): Promise<ResolvedConfigForUser[]> {
  if (configs.length === 0) return []
  const allowed = await canConfigure(institution, interfaceId)
  return configs.map(c => ({ ...c, canConfigure: allowed }))
}

export async function fetchResolvedConfigs(
  institution: InstitutionPayload, interfaceId: number
): Promise<ResolvedConfigForUser[]> {
  if (!(await interfaceExists(interfaceId))) {
    throw new HttpError(404, 'Interface não encontrada')
  }
  const configs = await getResolvedConfigs(
    institution.schemaName, institution.institutionId, interfaceId, institution.userId
  )
  return withCanConfigure(institution, interfaceId, configs)
}

/**
 * Config resolvida pela CHAVE do módulo — engine de consumo do app
 * (molde do field-config). Módulo sem catálogo devolve lista vazia.
 */
export async function fetchResolvedConfigsByKey(
  institution: InstitutionPayload, moduleKey: string
): Promise<ResolvedConfigForUser[]> {
  const configs = await getResolvedConfigsByKey(institution, moduleKey)
  if (configs.length === 0) return []
  const interfaceId = await findInterfaceIdByKey(moduleKey)
  if (interfaceId === null) return []
  return withCanConfigure(institution, interfaceId, configs)
}

/**
 * Gravação pela CHAVE do módulo (paginação D4): o app conhece o moduleKey
 * (configModuleKey da fábrica), não o id da interface — ex.: o seletor de
 * itens/página persiste o override do usuário sem abrir o painel.
 */
export async function saveConfigValueByKey(
  institution: InstitutionPayload, moduleKey: string,
  name: string, input: ConfigValueInput
): Promise<void> {
  const interfaceId = await findInterfaceIdByKey(moduleKey)
  if (interfaceId === null) {
    throw new HttpError(404, 'Interface não encontrada para este módulo')
  }
  await saveConfigValue(institution, interfaceId, name, input)
}

export async function saveConfigValue(
  institution: InstitutionPayload, interfaceId: number,
  name: string, input: ConfigValueInput
): Promise<void> {
  if (!(await interfaceExists(interfaceId))) {
    throw new HttpError(404, 'Interface não encontrada')
  }
  // D-PV24/D-PV39: o super escapa do "adquirida"; a tela delegável conta como adquirida pela Setes
  if (!(await interfaceAcquiredFor(institution, interfaceId))) {
    throw new HttpError(403, 'Interface não adquirida — configuração indisponível', [], ErrorCodes.INTERFACE_NOT_ALLOWED)
  }

  const catalog = await listCatalogConfigs(interfaceId)
  const config = catalog.find(c => c.name === name)
  if (!config) {
    throw new HttpError(404, 'Configuração não existe no catálogo desta interface')
  }

  // D-PV25/D-PV26 (supera a decisão 4 nesta parte): o valor da institution é de quem tem CONFIGURAR na interface ALVO
  // (regular incluído; admin passa; super escapa); o override é pessoal e só existe quando o catálogo autoriza (scope 'U').
  if (input.target === 'I') await assertCanConfigure(institution, interfaceId)
  if (input.target === 'U' && config.scope !== 'U') {
    throw new HttpError(403, 'Configuração não admite override por usuário')
  }

  const tbUserId = input.target === 'U' ? institution.userId : 0

  if (input.content === null) {
    await deleteConfigValue(
      institution.schemaName, institution.institutionId, interfaceId, name, tbUserId
    )
    invalidateInterfaceConfig(institution.institutionId, interfaceId)
    invalidateInstitutionZone(institution.schemaName, institution.institutionId)   // L7 (onda TZ-1): fuso trocado vale já
    return
  }

  const error = validateConfigContent(config.kind, config.options, input.content)
  if (error !== null) {
    throw new HttpError(400, 'Valor inválido para a configuração',
      [{ field: name, message: error }])
  }

  // Nota b: valor só existe quando diverge do HERDADO — igualou, remove.
  const inherited = input.target === 'U'
    ? (await getConfigValue(
        institution.schemaName, institution.institutionId, interfaceId, name, 0
      )) ?? config.defaultContent
    : config.defaultContent

  if (input.content === inherited) {
    await deleteConfigValue(
      institution.schemaName, institution.institutionId, interfaceId, name, tbUserId
    )
  } else {
    await upsertConfigValue(
      institution.schemaName, institution.institutionId, interfaceId,
      name, tbUserId, input.content
    )
  }
  invalidateInterfaceConfig(institution.institutionId, interfaceId)
  invalidateInstitutionZone(institution.schemaName, institution.institutionId)   // L7 (onda TZ-1): fuso trocado vale já
}
