import pool from '@shared/db/connection'
import { assertSchema } from '@shared/db/schema'
import { ListQuery, PagedRows, SearchCriterion, escapeLike } from '@shared/list'
import {
  TERMINAL_ROW_FIELDS, terminalFrom, toTerminalRow, findTerminal, listTerminalsLookup, TERMINAL_KINDS,
} from '@shared/terminal'
import { TerminalListRow, TerminalFull, TerminalLookupRow } from './terminals.interface'

/**
 * Repositório do módulo terminals — só LEITURA de lista/detalhe/lookup; a ESCRITA (cunhagem, INSERT puro, UPDATE sob trava,
 * soft delete) vive no service dentro da transação, pelas funções da peça @shared/terminal. tb_terminal_holder NUNCA é escrita
 * aqui (produtor próprio = setes-sync, D-TM11; cerca terminal-fence.test.ts).
 */

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — D-BA2/D-BA3, Onda 2 §12): lista branca desta lista. A query base já tem o
 * LEFT JOIN 1:1 do vínculo (alias `h`) — o critério "pareado" e a coluna da linha são a MESMA expressão (parecer do guardião).
 * Descrição = critério de NOME obrigatório (D-BA21).
 */
export const TERMINAL_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'description', kind: 'text',    labelKey: 'search.terminals.description', expr: 't.description' },
  { key: 'kind',        kind: 'options', labelKey: 'search.terminals.kind',        expr: 't.kind', options: TERMINAL_KINDS },
  { key: 'active',      kind: 'bool',    labelKey: 'search.terminals.active',      expr: 't.active', boolValues: ['S', 'N'] },
  { key: 'paired',      kind: 'bool',    labelKey: 'search.terminals.paired',      expr: 'h.tb_terminal_id IS NOT NULL' },
]

/** Lista PAGINADA (shared/list): página + COUNT com a MESMA where (D2 da paginação). */
export async function listTerminals(
  query: ListQuery, schemaName: string, institutionId: number,
): Promise<PagedRows<TerminalListRow>> {
  assertSchema(schemaName)
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `${terminalFrom(schemaName)}
     WHERE t.tb_institution_id = ? AND t.deleted = 'N'
       AND (? IS NULL OR t.description LIKE ?)${query.criteria.sql}`
  const params = [institutionId, like, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT ${TERMINAL_ROW_FIELDS}
     ${where}
     ORDER BY t.id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset])
  const [count] = await pool.query<any[]>(`SELECT COUNT(*) AS total ${where}`, params)
  return { rows: rows.map(toTerminalRow), total: Number(count[0].total) }
}

export async function getTerminal(
  id: number, schemaName: string, institutionId: number,
): Promise<TerminalFull | null> {
  return findTerminal(pool, schemaName, institutionId, id)
}

/** Lista de apoio do PRÓPRIO módulo (`{ id, name }` — D-BA21): terminais vivos e ativos. */
export async function listTerminalLookup(
  filter: string, schemaName: string, institutionId: number,
): Promise<TerminalLookupRow[]> {
  const like = filter ? `%${escapeLike(filter)}%` : null
  return listTerminalsLookup(pool, schemaName, institutionId, like)
}
