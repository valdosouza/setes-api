import pool from '@shared/db/connection'
import { assertSchemaName } from '@shared/field-config'
import { ListQuery, ListSorting, PagedRows, SearchCriterion, escapeLike, orderBySql } from '@shared/list'
import { InterfaceVitrineRow } from './interface-vitrine.types'

/**
 * SQL da vitrine de interfaces e do contrato comercial — compartilhado pelos
 * painéis interface-fields (Fase 2) e interface-configs (Framework de
 * Configurações). Catálogo em setes_central; contrato no schema do cliente.
 */

/**
 * Vitrine: TODAS as interfaces do produto, marcando as adquiridas e os
 * módulos do cliente que as contêm (filtros por nome/módulo).
 * PAGINADA (shared/list) UMA vez aqui para os DOIS consumidores
 * (interface-fields e interface-configs): página + COUNT com a MESMA
 * cláusula WHERE (D2); desempate por i.id (D8).
 */
/**
 * PESQUISA AVANÇADA da vitrine (prompt_pesquisa_avancada.md — Onda 2 §12, D-BA20): a lista
 * branca vive na PEÇA dona do SQL (os dois painéis a servem); só o `labelKey` muda por
 * módulo. `acquired` = presença do contrato (alias `ihi` da query base — mesma expressão da
 * coluna da linha). ⚠️ `name` olha a descrição TÉCNICA da interface (Q-BA26 — o app mostra o
 * nome traduzido do catálogo do menu).
 */
export function vitrineSearchCriteria(moduleKey: string): SearchCriterion[] {
  return [
    { key: 'name', kind: 'text', labelKey: `search.${moduleKey}.name`, expr: ['i.description', 'i.i18n_key'] },
    { key: 'acquired', kind: 'bool', labelKey: `search.${moduleKey}.acquired`, expr: 'ihi.tb_interface_id IS NOT NULL' },
  ]
}

/** Por que campos a vitrine ordena (SETES-APP#54). A descrição do catálogo é o nome TÉCNICO — o app
 *  mostra o traduzido (D-BA29) —, e é assim que a opção se chama. */
export function vitrineListSorting(moduleKey: string): ListSorting {
  return {
    options: [
      { key: 'code', labelKey: `sort.${moduleKey}.code`, expr: 'i.id', initialDirection: 'asc' },
      { key: 'technicalName', labelKey: `sort.${moduleKey}.technicalName`, expr: 'i.description', initialDirection: 'asc' },
    ],
    defaultOrder: 'i.description',
    tieBreak:     'i.id',
  }
}

/** Só o rótulo muda entre os dois painéis: o SQL da ordem é o mesmo. */
const VITRINE_SORTING = vitrineListSorting('interface-vitrine')

export async function listVitrine(
  query: ListQuery, schemaName: string, institutionId: number
): Promise<PagedRows<InterfaceVitrineRow>> {
  assertSchemaName(schemaName)
  const like = `%${escapeLike(query.filter)}%`
  const where =
    `FROM setes_central.tb_interface i
     LEFT JOIN \`${schemaName}\`.tb_institution_has_interface ihi
       ON ihi.tb_interface_id = i.id
      AND ihi.tb_institution_id = ?
      AND ihi.active = 'S' AND ihi.deleted = 'N'
     WHERE i.deleted = 'N'
       AND (? = '' OR i.description LIKE ?)${query.criteria.sql}`
  const params = [institutionId, query.filter, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT i.id,
            i.description,
            i.i18n_key AS i18nKey,
            CASE WHEN ihi.tb_interface_id IS NULL THEN 'N' ELSE 'S' END AS acquired,
            (SELECT GROUP_CONCAT(m.description ORDER BY m.description SEPARATOR ', ')
               FROM \`${schemaName}\`.tb_module_has_interface mhi
               JOIN \`${schemaName}\`.tb_module m
                 ON m.id = mhi.tb_module_id AND m.deleted = 'N'
              WHERE mhi.tb_interface_id = i.id
                AND mhi.deleted = 'N' AND mhi.active = 'S') AS moduleNames
     ${where}
     ORDER BY ${orderBySql(VITRINE_SORTING, query.sort)}
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows: rows as InterfaceVitrineRow[], total: Number(count[0].total) }
}

export async function interfaceExists(interfaceId: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT 1 FROM setes_central.tb_interface WHERE id = ? AND deleted = 'N'`,
    [interfaceId]
  )
  return rows.length > 0
}

// `isInterfaceAcquired` (contrato cru lido para decidir) MORREU na costura A1 da auth-api (D-AU6): "adquirida" é o ALCANCE do usuário
// pela view do veredito (`interfaceAcquiredFor` em `@shared/auth/require-privilege`).
