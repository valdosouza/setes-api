import pool from '@shared/db/connection'
import { ListQuery, PagedRows, SearchCriterion, escapeLike } from '@shared/list'
import { InterfaceRow, InterfaceConfigInput } from './interfaces.interface'

// =====================================================================
// tb_interface + tb_interface_has_privilege
// ATENÇÃO: GET /api/core/menus também lê tb_interface — este repositório
// só ATENDE o CRUD do Super, sem tocar naquele endpoint.
// =====================================================================

/**
 * Busca os privilégios ativos (deleted='N' e active='S') das interfaces
 * informadas, agregados por interface — alimenta o campo privilegeIds.
 */
async function privilegeIdsByInterface(interfaceIds: number[]): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>()
  if (interfaceIds.length === 0) return map
  const [rows] = await pool.query<any[]>(
    `SELECT tb_interface_id AS interfaceId, tb_privilege_id AS privilegeId
     FROM setes_central.tb_interface_has_privilege
     WHERE deleted = 'N' AND active = 'S' AND tb_interface_id IN (?)
     ORDER BY tb_privilege_id`,
    [interfaceIds]
  )
  for (const row of rows) {
    const list = map.get(row.interfaceId) ?? []
    list.push(row.privilegeId)
    map.set(row.interfaceId, list)
  }
  return map
}

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — Onda 2 §12, Bloco 2): lista branca desta
 * lista. Vive AQUI (D-BA12) porque as expressões dependem dos aliases da query base; o escopo
 * (schema/institution) fica na query, o critério referencia ALIAS (parecer do guardião).
 */
export const INTERFACE_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'description', kind: 'text', labelKey: 'search.interfaces.description', expr: 'i.description' },
  { key: 'groupDefault', kind: 'text', labelKey: 'search.interfaces.groupDefault', expr: 'i.group_default' },
  { key: 'i18nKey', kind: 'text', labelKey: 'search.interfaces.i18nKey', expr: 'i.i18n_key' },
  { key: 'kind', kind: 'options', labelKey: 'search.interfaces.kind', expr: 'i.kind', options: ['T', 'R'] },
]

/**
 * Lista PAGINADA (shared/list): página + COUNT com a MESMA cláusula WHERE
 * (D2). Desempate por i.id (D8) mantém o OFFSET estável. Os privilegeIds
 * são agregados só para as linhas da página.
 */
export async function listInterfaces(query: ListQuery): Promise<PagedRows<InterfaceRow>> {
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM setes_central.tb_interface i
     WHERE i.deleted = 'N'
       AND (? IS NULL OR i.description LIKE ? OR i.i18n_key LIKE ? OR i.group_default LIKE ?)${query.criteria.sql}`
  const params = [like, like, like, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT i.id,
            i.group_default AS groupDefault,
            i.i18n_key      AS i18nKey,
            i.description,
            i.kind,
            i.\`position\`
     ${where}
     ORDER BY i.description, i.id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  const privileges = await privilegeIdsByInterface(rows.map((r) => r.id))
  return {
    rows:  rows.map((row) => ({ ...row, privilegeIds: privileges.get(row.id) ?? [] })),
    total: Number(count[0].total),
  }
}

export async function getInterface(id: number): Promise<InterfaceRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT i.id,
            i.group_default AS groupDefault,
            i.i18n_key      AS i18nKey,
            i.description,
            i.kind,
            i.\`position\`
     FROM setes_central.tb_interface i
     WHERE i.id = ? AND i.deleted = 'N'`,
    [id]
  )
  const row = rows[0]
  if (!row) return null
  const privileges = await privilegeIdsByInterface([id])
  return { ...row, privilegeIds: privileges.get(id) ?? [] }
}

/**
 * Upsert de UMA configuração do catálogo (tb_interface_has_config — seção "Configurações" da tela de Interfaces; ressuscita
 * soft-deleted). D-AU29 (setes-api:AUTH.E7.P2): o par (interface × CONFIGURAR) NÃO é mais gravado aqui — é DERIVADO ("config ou campo vivo
 * ⇒ CONFIGURAR", `vw_interface_privilege` do central, texto da auth-api); o registro é da auth-api (D-AU27) e o setes-api não o escreve.
 */
export async function upsertInterfaceConfig(
  interfaceId: number, name: string, input: InterfaceConfigInput
): Promise<void> {
  await pool.query(
    `INSERT INTO setes_central.tb_interface_has_config
       (tb_interface_id, name, description, kind, options,
        default_content, scope, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       description     = VALUES(description),
       kind            = VALUES(kind),
       options         = VALUES(options),
       default_content = VALUES(default_content),
       scope           = VALUES(scope),
       deleted         = 'N',
       updated_at      = NOW()`,
    [interfaceId, name, input.description, input.kind,
     input.options ?? null, input.defaultContent, input.scope]
  )
}

/** Existe a configuração (não deletada) no catálogo da interface? */
export async function interfaceConfigExists(
  interfaceId: number, name: string
): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT 1 FROM setes_central.tb_interface_has_config
      WHERE tb_interface_id = ? AND name = ? AND deleted = 'N'`,
    [interfaceId, name]
  )
  return rows.length > 0
}

/**
 * Exclui logicamente a config. D-AU29 (setes-api:AUTH.E7.P2): o par CONFIGURAR é DERIVADO — a regra "a última config leva o par" (D-PV65)
 * vira consequência: devolve se, depois da exclusão, a interface ficou SEM config nem campo vivo (o par derivado deixou de existir). Nada
 * se escreve no registro (dono: auth-api, D-AU27).
 */
export async function softDeleteInterfaceConfig(
  interfaceId: number, name: string
): Promise<{ derivedConfigureGone: boolean }> {
  await pool.query(
    `UPDATE setes_central.tb_interface_has_config
        SET deleted = 'S', updated_at = NOW()
      WHERE tb_interface_id = ? AND name = ?`,
    [interfaceId, name]
  )
  return { derivedConfigureGone: !(await interfaceHasConfigOrField(interfaceId)) }
}

/**
 * A interface tem configuração ou campo VIVO no catálogo (`tb_interface_has_config`/`tb_interface_has_field`)? D-PV25/D-PV42: o par
 * CONFIGURAR é exigido dela (a REGRA do CONFIGURAR — o mesmo critério do seed 68) e a chave dela fica congelada (as configs e os
 * campos são presos à chave).
 */
export async function interfaceHasConfigOrField(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT (EXISTS (SELECT 1 FROM setes_central.tb_interface_has_config c WHERE c.tb_interface_id = ? AND c.deleted = 'N')
          OR EXISTS (SELECT 1 FROM setes_central.tb_interface_has_field  f WHERE f.tb_interface_id = ? AND f.deleted = 'N')) AS has`,
    [id, id]
  )
  return Number(rows[0]?.has ?? 0) === 1
}
