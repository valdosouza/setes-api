import { InstitutionPayload } from '@shared/types/express'
import { HttpError } from '@shared/errors/http-error'
import { resolveFields, missingClientRequired } from 'auth-api/fields'
import {
  listCatalogFields, listFieldConfig, findInterfaceIdByKey,
} from './field-config.repository'
import { ResolvedField } from './field-config.types'

/**
 * ADAPTADOR FINO do motor de campos (CAMPO.E10.P1 — D-CF6, D-CF10, PM-17): a regra PURA (catálogo × ajuste do cliente, decisão 7, e a
 * obrigatoriedade comercial no salvar, decisões 1 e 2) é a biblioteca `auth-api/fields`; aqui ficam só a leitura (repositório), o cache
 * TTL em memória das telas resolvidas e da busca da tela pela chave (molde do flag.service) e o erro HTTP 400 `REQUIRED_FIELDS`. Até a A2
 * a biblioteca morava no núcleo fiscal; no `setes-api:AUTH.E7.P1` passou à auth-api sem mudar a forma — só o import (D-CF10).
 */

const TTL_MS = Number(process.env.FIELD_CONFIG_CACHE_TTL_MS ?? 60_000)

interface CacheEntry { expires: number; data: ResolvedField[] }
const cache = new Map<string, CacheEntry>()

interface KeyCacheEntry { expires: number; id: number | null }
const interfaceKeyCache = new Map<string, KeyCacheEntry>()

function cacheKey(institutionId: number, interfaceId: number): string {
  return `${institutionId}:${interfaceId}`
}

/** Catálogo × especialização do cliente (regra da decisão 2: cliente só aperta) — a regra é a da biblioteca; aqui, leitura e cache. */
export async function getResolvedFields(
  schemaName: string, institutionId: number, interfaceId: number
): Promise<ResolvedField[]> {
  const key = cacheKey(institutionId, interfaceId)
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.data

  const [catalog, config] = await Promise.all([
    listCatalogFields(interfaceId),
    listFieldConfig(schemaName, institutionId, interfaceId),
  ])
  const resolved = resolveFields(catalog, config)

  cache.set(key, { expires: Date.now() + TTL_MS, data: resolved })
  return resolved
}

/** Invalidação após o painel salvar (mesmo processo; o TTL cobre o resto). */
export function invalidateFieldConfig(institutionId: number, interfaceId: number): void {
  cache.delete(cacheKey(institutionId, interfaceId))
}

/** snake_case da coluna → camelCase do payload (contrato JSON da casa) — a da biblioteca. */
export { fieldNameToCamel } from 'auth-api/fields'

async function findInterfaceIdByKeyCached(moduleKey: string): Promise<number | null> {
  const hit = interfaceKeyCache.get(moduleKey)
  if (hit && hit.expires > Date.now()) return hit.id
  const id = await findInterfaceIdByKey(moduleKey)
  interfaceKeyCache.set(moduleKey, { expires: Date.now() + TTL_MS, id })
  return id
}

/**
 * Obrigatoriedade COMERCIAL no salvar (decisões 1 e 2): valida apenas os
 * campos que o CLIENTE apertou (requiredTech='N' e required efetivo='S') —
 * o baseline técnico já é coberto pelo DTO Zod do módulo. Erro por campo
 * em camelCase (decisão 20). Módulo sem catálogo: nada a validar. A regra é
 * `missingClientRequired` da biblioteca (só propriedade PRÓPRIA do payload —
 * S4 da ficha do fiscal-api:CAMPOS.E1.P1); aqui, a tela pela chave e o 400.
 *
 * `payloadPaths`: o nome da coluna do catálogo nem sempre é a chave do DTO
 * (`tb_financial_plans_id` × `financialPlansId`; peça 1:1 aninhada
 * `ibscbs.classificationCode`) — o módulo declara o caminho; o erro sai
 * nesse caminho (é por ele que o fields[] ancora no campo da tela).
 *
 * `onlyFields` (D-IB100 — 2026-10-31): tela com MAIS DE UM salvar sobre o mesmo catálogo (o Meu Estabelecimento: o PUT da cadeia ×
 * o sub-recurso da opção IBS/CBS) confere em cada porta SÓ as colunas que ela recebe — sem isso, o campo que o cliente apertou numa
 * seção recusaria o salvar da outra, que nem o leva. Ausente = o catálogo inteiro (comportamento de sempre).
 */
export async function assertClientRequired(
  institution: InstitutionPayload,
  moduleKey: string,
  values: Record<string, unknown>,
  payloadPaths: Readonly<Record<string, string>> = {},
  /** Rota que grava só PARTE do cadastro (ex.: `PUT /services/:id/tax-rule` — D-PR45): confere a obrigatoriedade do cliente só sobre
   *  estes `fieldName`s; ausente = o cadastro inteiro (o form). */
  onlyFields?: readonly string[],
): Promise<void> {
  const interfaceId = await findInterfaceIdByKeyCached(moduleKey)
  if (interfaceId === null) return

  const fields = await getResolvedFields(
    institution.schemaName, institution.institutionId, interfaceId
  )
  const missing = missingClientRequired(fields, values, payloadPaths, onlyFields)
  if (missing.length > 0) {
    throw new HttpError(400, 'Campos obrigatórios não preenchidos', missing,
      'REQUIRED_FIELDS')
  }
}
