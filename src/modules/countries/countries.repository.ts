import pool from '@shared/db/connection'
import { ListQuery, ListSorting, PagedRows, SearchCriterion, escapeLike, orderBySql } from '@shared/list'
import { CountryRow } from './countries.interface'

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — Onda 2 §12, Bloco 2): lista branca desta
 * lista. Vive AQUI (D-BA12) porque as expressões dependem dos aliases da query base; o escopo
 * (schema/institution) fica na query, o critério referencia ALIAS (parecer do guardião).
 */
export const COUNTRY_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'name', kind: 'text', labelKey: 'search.countries.name', expr: 'name' },
]

/** Por que campos a lista ordena (SETES-APP#54). */
export const COUNTRY_LIST_SORTING: ListSorting = {
  options: [
    { key: 'code', labelKey: 'sort.countries.code', expr: 'id', initialDirection: 'asc' },
    { key: 'name', labelKey: 'sort.countries.name', expr: 'name', initialDirection: 'asc' },
  ],
  defaultOrder: 'name',
  tieBreak:     'id',
}

/**
 * Lista PAGINADA (shared/list): página + COUNT com a MESMA cláusula WHERE
 * (D2). Desempate por id (D8) mantém o OFFSET estável.
 */
export async function listCountries(query: ListQuery): Promise<PagedRows<CountryRow>> {
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM setes_central.tb_country
     WHERE deleted = 'N'
       AND (? IS NULL OR name LIKE ?)${query.criteria.sql}`
  const params = [like, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT id, name
     ${where}
     ORDER BY ${orderBySql(COUNTRY_LIST_SORTING, query.sort)}
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows, total: Number(count[0].total) }
}

export async function getCountry(id: number): Promise<CountryRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT id, name FROM setes_central.tb_country WHERE id = ? AND deleted = 'N'`,
    [id]
  )
  return rows[0] ?? null
}

/**
 * Verifica se já existe país com o id — INCLUINDO registros com deleted='S'.
 * O código de país é padrão mundial (BACEN, ex.: Brasil 1058) e nunca é
 * reaproveitado, mesmo após exclusão lógica (decisão do Valdo, 2026-07-10).
 */
export async function countryIdExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT id FROM setes_central.tb_country WHERE id = ?`,
    [id]
  )
  return rows.length > 0
}

/**
 * Insere país com o id INFORMADO (código BACEN) — não há geração sequencial
 * para tb_country (decisão do Valdo, 2026-07-10).
 */
export async function insertCountry(id: number, name: string): Promise<number> {
  await pool.query(
    `INSERT INTO setes_central.tb_country (id, name, created_at, updated_at)
     VALUES (?, ?, NOW(), NOW())`,
    [id, name]
  )
  return id
}

export async function updateCountry(id: number, name: string): Promise<void> {
  await pool.query(
    `UPDATE setes_central.tb_country SET name = ?, updated_at = NOW() WHERE id = ?`,
    [name, id]
  )
}

export async function deleteCountry(id: number): Promise<void> {
  await pool.query(
    `UPDATE setes_central.tb_country SET deleted = 'S', updated_at = NOW() WHERE id = ?`,
    [id]
  )
}
