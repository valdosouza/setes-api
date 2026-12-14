import pool from '@shared/db/connection'
import { ListQuery, PagedRows, SearchCriterion, escapeLike } from '@shared/list'
import { PrivilegeRow } from './privileges.interface'

// A lista também alimenta os checkboxes da tela de Interfaces
// (tb_interface_has_privilege — labels = description direto do banco).

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — Onda 2 §12, Bloco 2): lista branca desta
 * lista. Vive AQUI (D-BA12) porque as expressões dependem dos aliases da query base; o escopo
 * (schema/institution) fica na query, o critério referencia ALIAS (parecer do guardião).
 */
export const PRIVILEGE_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'description', kind: 'text', labelKey: 'search.privileges.description', expr: 'description' },
]

/**
 * Lista PAGINADA (shared/list): página + COUNT com a MESMA cláusula WHERE
 * (D2). Ordenação já é pelo id — sem desempate extra (D8).
 */
export async function listPrivileges(query: ListQuery): Promise<PagedRows<PrivilegeRow>> {
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM setes_central.tb_privilege
     WHERE deleted = 'N'
       AND (? IS NULL OR description LIKE ?)${query.criteria.sql}`
  const params = [like, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT id, description
     ${where}
     ORDER BY id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows, total: Number(count[0].total) }
}

export async function getPrivilege(id: number): Promise<PrivilegeRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT id, description
     FROM setes_central.tb_privilege
     WHERE id = ? AND deleted = 'N'`,
    [id]
  )
  return rows[0] ?? null
}
