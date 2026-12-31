import pool from '@shared/db/connection'
import { ListQuery, ListSorting, PagedRows, SearchCriterion, escapeLike, orderBySql } from '@shared/list'
import { StateRow, StateInput, LookupRow } from './states.interface'

// O JOIN em tb_country é relação de BANCO (countryName para exibição no
// app) — não cria acoplamento de código com o módulo countries.

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — Onda 2 §12, Bloco 2): lista branca desta
 * lista. Vive AQUI (D-BA12) porque as expressões dependem dos aliases da query base; o escopo
 * (schema/institution) fica na query, o critério referencia ALIAS (parecer do guardião).
 */
export const STATE_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'name', kind: 'text', labelKey: 'search.states.name', expr: 's.name' },
  { key: 'abbreviation', kind: 'text', labelKey: 'search.states.abbreviation', expr: 's.abbreviation' },
  { key: 'countryName', kind: 'text', labelKey: 'search.states.countryName', expr: 'c.name' },
  { key: 'country', kind: 'lookup', labelKey: 'search.states.country', expr: 's.tb_country_id', lookup: '/api/states/countries-lookup' },
  { key: 'aliquota', kind: 'number', labelKey: 'search.states.aliquota', expr: 's.aliquota' },
]

/** Por que campos a lista ordena (SETES-APP#54). */
export const STATE_LIST_SORTING: ListSorting = {
  options: [
    { key: 'code', labelKey: 'sort.states.code', expr: 's.id', initialDirection: 'asc' },
    { key: 'name', labelKey: 'sort.states.name', expr: 's.name', initialDirection: 'asc' },
    { key: 'abbreviation', labelKey: 'sort.states.abbreviation', expr: 's.abbreviation', initialDirection: 'asc' },
    { key: 'countryName', labelKey: 'sort.states.countryName', expr: 'c.name', initialDirection: 'asc' },
  ],
  defaultOrder: 's.name',
  tieBreak:     's.id',
}

/**
 * Lista PAGINADA (shared/list): página + COUNT com a MESMA cláusula WHERE
 * (D2) — o filtro por país (countryId) vale para os dois SELECTs por
 * construção. Desempate por s.id (D8) mantém o OFFSET estável.
 */
export async function listStates(
  query: ListQuery, countryId?: number
): Promise<PagedRows<StateRow>> {
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM setes_central.tb_state s
     LEFT JOIN setes_central.tb_country c ON c.id = s.tb_country_id
     WHERE s.deleted = 'N'
       AND (? IS NULL OR s.name LIKE ? OR s.abbreviation LIKE ?)
       AND (? IS NULL OR s.tb_country_id = ?)${query.criteria.sql}`
  const params = [like, like, like, countryId ?? null, countryId ?? null, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT s.id,
            s.tb_country_id AS tbCountryId,
            s.abbreviation,
            s.name,
            s.aliquota,
            c.name          AS countryName
     ${where}
     ORDER BY ${orderBySql(STATE_LIST_SORTING, query.sort)}
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows, total: Number(count[0].total) }
}

export async function getState(id: number): Promise<StateRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT s.id, s.tb_country_id AS tbCountryId, s.abbreviation, s.name,
            s.aliquota, c.name AS countryName
     FROM setes_central.tb_state s
     LEFT JOIN setes_central.tb_country c ON c.id = s.tb_country_id
     WHERE s.id = ? AND s.deleted = 'N'`,
    [id]
  )
  return rows[0] ?? null
}

/**
 * Verifica se já existe estado com o id — INCLUINDO registros com deleted='S'.
 * O código do estado é o código IBGE da UF (ex.: Paraná 41, São Paulo 35) e
 * nunca é reaproveitado, mesmo após exclusão lógica (decisão do Valdo, 2026-07-11).
 */
export async function stateIdExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT id FROM setes_central.tb_state WHERE id = ?`,
    [id]
  )
  return rows.length > 0
}

/**
 * Insere estado com o id INFORMADO (código IBGE da UF) — não há geração
 * sequencial para tb_state (decisão do Valdo, 2026-07-11).
 */
export async function insertState(id: number, input: StateInput): Promise<number> {
  await pool.query(
    `INSERT INTO setes_central.tb_state
       (id, tb_country_id, abbreviation, name, aliquota, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
    [id, input.tbCountryId, input.abbreviation, input.name, input.aliquota ?? null]
  )
  return id
}

export async function updateState(id: number, input: StateInput): Promise<void> {
  await pool.query(
    `UPDATE setes_central.tb_state
     SET tb_country_id = ?, abbreviation = ?, name = ?, aliquota = ?, updated_at = NOW()
     WHERE id = ?`,
    [input.tbCountryId, input.abbreviation, input.name, input.aliquota ?? null, id]
  )
}

export async function deleteState(id: number): Promise<void> {
  await pool.query(
    `UPDATE setes_central.tb_state SET deleted = 'S', updated_at = NOW() WHERE id = ?`,
    [id]
  )
}

/** Países para o critério "país" (lookup do PRÓPRIO módulo, { id, name }). */
export async function listCountriesLookup(filter: string): Promise<LookupRow[]> {
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT id, name
       FROM setes_central.tb_country
      WHERE deleted = 'N' AND (? IS NULL OR name LIKE ?)
      ORDER BY name, id
      LIMIT 50`,
    [like, like]
  )
  return rows as LookupRow[]
}
