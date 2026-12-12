import pool from '@shared/db/connection'
import { lockInstitutionCounters } from '@shared/db/counters'
import { assertSchema } from '@shared/db/schema'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { ListQuery, PagedRows, SearchCriterion, escapeLike } from '@shared/list'
import { DEFERRAL_TAXES, countLinkedRules } from '@shared/taxes-ibscbs'
import { TaxesIbscbsListRow, TaxesIbscbsDetail, TaxesIbscbsDeferral, TaxesIbscbsInput } from './taxes-ibscbs.interface'

/**
 * Repositório do Registro da reforma tributária (IBS.E10.P2, migration 090) — `tb_taxes_ibscbs` e a filha
 * `tb_taxes_ibscbs_deferral`, no schema do cliente, chave (id, institution). ÚNICO escritor das duas tabelas (A-CLS9, cerca
 * `adversarial-r7-gate`); a peça `@shared/taxes-ibscbs` só lê e trava. As duas estão em `DESKTOP_OWNED_TABLES`: id LOCAL que o ERP
 * Desktop também alimenta — a web numera por MAX+1 no mesmo espaço (risco de colisão da D-PR77, estendido ao registro pela A-CLS9).
 */

const LIST_FIELDS = `t.id, t.description, t.classification_code AS classificationCode`

/**
 * PESQUISA AVANÇADA (D-BA2/D-BA12): lista branca desta lista; as expressões dependem do alias `t` da query base. D-BA21: a descrição
 * é o critério de nome.
 */
export const TAXES_IBSCBS_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'description', kind: 'text', labelKey: 'search.taxes-ibscbs.description', expr: 't.description' },
  { key: 'classificationCode', kind: 'text', labelKey: 'search.taxes-ibscbs.classificationCode', expr: 't.classification_code' },
]

/** Lista PAGINADA (shared/list): página + COUNT com a MESMA where; o filtro rápido casa descrição ou código. */
export async function listTaxesIbscbs(
  query: ListQuery, schemaName: string, institutionId: number
): Promise<PagedRows<TaxesIbscbsListRow>> {
  const s = assertSchema(schemaName)
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM \`${s}\`.tb_taxes_ibscbs t
     WHERE t.tb_institution_id = ? AND t.deleted = 'N'
       AND (? IS NULL OR t.description LIKE ? OR t.classification_code LIKE ?)${query.criteria.sql}`
  const params = [institutionId, like, like, like, ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT ${LIST_FIELDS}
     ${where}
     ORDER BY t.description, t.id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(`SELECT COUNT(*) AS total ${where}`, params)
  return { rows, total: Number(count[0].total) }
}

/** O registro vivo do estabelecimento com os diferimentos vivos (na ordem U, M, C); `null` = inexistente, excluído ou de outro. */
export async function getTaxesIbscbs(
  schemaName: string, institutionId: number, id: number
): Promise<TaxesIbscbsDetail | null> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT ${LIST_FIELDS}
       FROM \`${s}\`.tb_taxes_ibscbs t
      WHERE t.id = ? AND t.tb_institution_id = ? AND t.deleted = 'N'`,
    [id, institutionId]
  )
  if (!rows[0]) return null
  const [deferrals] = await pool.query<any[]>(
    `SELECT tax, rate FROM \`${s}\`.tb_taxes_ibscbs_deferral
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
    [id, institutionId]
  )
  const order = (tax: string) => (DEFERRAL_TAXES as readonly string[]).indexOf(tax)
  return {
    id: Number(rows[0].id),
    description: rows[0].description,
    classificationCode: rows[0].classificationCode,
    deferrals: (deferrals as any[])
      .map((d): TaxesIbscbsDeferral => ({ tax: d.tax, rate: Number(d.rate) }))
      .sort((a, b) => order(a.tax) - order(b.tax)),
  }
}

/**
 * Os diferimentos DENTRO da transação do chamador (molde `savePieces`): soft delete geral + upsert dos presentes (ON DUPLICATE
 * ressuscita a linha). Linha ausente = sem diferimento: o zero nunca chega aqui (o DTO recusa — A-CLS4).
 */
async function saveDeferrals(conn: any, s: string, institutionId: number, id: number, input: TaxesIbscbsInput): Promise<void> {
  await conn.query(
    `UPDATE \`${s}\`.tb_taxes_ibscbs_deferral SET deleted = 'S', updated_at = NOW()
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
    [id, institutionId])
  for (const d of input.deferrals) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_taxes_ibscbs_deferral (id, tb_institution_id, tax, rate, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE rate = VALUES(rate), deleted = 'N', updated_at = NOW()`,
      [id, institutionId, d.tax, d.rate])
  }
}

/** Cria com id MAX+1 POR INSTITUTION, numa transação só (pai + diferimentos). */
export async function insertTaxesIbscbs(
  schemaName: string, institutionId: number, input: TaxesIbscbsInput
): Promise<number> {
  const s = assertSchema(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    // PADROES §9 regra 7: quem cunha por MAX+1 trava a institution ANTES do MAX (molde categories.repository.ts)
    await lockInstitutionCounters(conn, institutionId)
    const [mx] = await conn.query<any[]>(
      `SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM \`${s}\`.tb_taxes_ibscbs
        WHERE tb_institution_id = ? FOR UPDATE`,
      [institutionId]
    )
    const id = Number(mx[0].nextId)
    await conn.query(
      `INSERT INTO \`${s}\`.tb_taxes_ibscbs
         (id, tb_institution_id, description, classification_code, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, NOW(), NOW(), 'N')`,
      [id, institutionId, input.description, input.classificationCode]
    )
    await saveDeferrals(conn, s, institutionId, id, input)
    await conn.commit()
    return id
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

function notFound(id: number): HttpError {
  return new HttpError(404, `Registro da reforma tributária ${id} não encontrado`)
}

/** Edita o registro vivo (404 se morto ou de outro estabelecimento) e substitui os diferimentos inteiros. */
export async function updateTaxesIbscbs(
  schemaName: string, institutionId: number, id: number, input: TaxesIbscbsInput
): Promise<void> {
  const s = assertSchema(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const [result] = await conn.query<any>(
      `UPDATE \`${s}\`.tb_taxes_ibscbs
          SET description = ?, classification_code = ?, updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [input.description, input.classificationCode, id, institutionId]
    )
    if (result.affectedRows === 0) throw notFound(id)
    await saveDeferrals(conn, s, institutionId, id, input)
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

/**
 * Exclui (soft delete do pai e das filhas). Decisão 2.5: registro com regra VIVA ligada não sai — 409 TAXES_IBSCBS_IN_USE com a
 * contagem. Ordem (PADROES §9 regra 14): primeiro a trava `FOR UPDATE` do registro (quem liga uma regra segura o registro com
 * `LOCK IN SHARE MODE` até o COMMIT, e a trava daqui espera por ele), depois a contagem, que lê o que o concorrente gravou.
 */
export async function deleteTaxesIbscbs(
  schemaName: string, institutionId: number, id: number
): Promise<void> {
  const s = assertSchema(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const [live] = await conn.query<any[]>(
      `SELECT id FROM \`${s}\`.tb_taxes_ibscbs
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' FOR UPDATE`,
      [id, institutionId]
    )
    if (!live[0]) throw notFound(id)
    const linked = await countLinkedRules(conn, s, institutionId, id)
    if (linked > 0) {
      throw new HttpError(409, 'Registro da reforma tributária com regras ligadas',
        [{ field: 'id', message: `${linked} regra(s) ligada(s) a este registro — desligue-as antes de excluir` }],
        ErrorCodes.TAXES_IBSCBS_IN_USE)
    }
    await conn.query(
      `UPDATE \`${s}\`.tb_taxes_ibscbs_deferral SET deleted = 'S', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [id, institutionId])
    await conn.query(
      `UPDATE \`${s}\`.tb_taxes_ibscbs SET deleted = 'S', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [id, institutionId])
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}
