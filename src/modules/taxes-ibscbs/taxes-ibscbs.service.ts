import pool from '@shared/db/connection'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import { findClassificationAt } from '@shared/ibscbs-classification'
import { todayFor } from '@shared/time-zone'
import {
  listTaxesIbscbs, getTaxesIbscbs, insertTaxesIbscbs, updateTaxesIbscbs, deleteTaxesIbscbs,
  TAXES_IBSCBS_SEARCH_CRITERIA,
} from './taxes-ibscbs.repository'
import { TaxesIbscbsListRow, TaxesIbscbsDetail, TaxesIbscbsInput } from './taxes-ibscbs.interface'

/**
 * Regras do Registro da reforma tributária (IBS.E10.P2): escopo SEMPRE da institution do JWT; 404 sem vazar a existência em outro
 * estabelecimento; a exclusão com regra ligada é 409 (no repositório, dentro da transação, depois da trava).
 */

export interface TaxesIbscbsScope {
  schemaName:    string
  institutionId: number
}

export { TAXES_IBSCBS_SEARCH_CRITERIA }

/**
 * A-CLS6 (D-IB136): o cClassTrib precisa EXISTIR e estar VIGENTE hoje (data do estabelecimento) no catálogo central. Só isso: o
 * registro serve a qualquer modelo (a mercadoria e, no IBS.E10.P4, o serviço) e quem usa confere o modelo. A assinatura da leitura
 * pede um modelo: vai '55', como no cadastro da regra, e o `applicable` é ignorado (só a linha ausente recusa). Vale no POST e em
 * todo PUT: o registro migrado cujo código saiu de vigência só é editado trocando o código.
 */
async function assertClassification(scope: TaxesIbscbsScope, code: string): Promise<void> {
  const today = await todayFor(scope.schemaName, scope.institutionId)
  const line = await findClassificationAt(pool, code, '55', today)
  if (!line) {
    throw new HttpError(422, 'Classificação de IBS/CBS inexistente ou fora de vigência',
      [{ field: 'classificationCode', message: `cClassTrib ${code} não existe no catálogo ou não está vigente em ${today}` }],
      ErrorCodes.IBSCBS_CLASSIFICATION_NOT_FOUND)
  }
}

/** Critérios da pesquisa avançada servidos ao app (D-BA2) — sem expressão SQL. */
export async function fetchTaxesIbscbsSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(TAXES_IBSCBS_SEARCH_CRITERIA)
}

export async function fetchTaxesIbscbsList(
  query: ListQuery, scope: TaxesIbscbsScope
): Promise<PagedRows<TaxesIbscbsListRow>> {
  return listTaxesIbscbs(query, scope.schemaName, scope.institutionId)
}

export async function fetchTaxesIbscbs(id: number, scope: TaxesIbscbsScope): Promise<TaxesIbscbsDetail> {
  const row = await getTaxesIbscbs(scope.schemaName, scope.institutionId, id)
  if (!row) throw new HttpError(404, `Registro da reforma tributária ${id} não encontrado`)
  return row
}

export async function createTaxesIbscbs(input: TaxesIbscbsInput, scope: TaxesIbscbsScope): Promise<number> {
  await assertClassification(scope, input.classificationCode)
  return insertTaxesIbscbs(scope.schemaName, scope.institutionId, input)
}

export async function editTaxesIbscbs(id: number, input: TaxesIbscbsInput, scope: TaxesIbscbsScope): Promise<void> {
  await assertClassification(scope, input.classificationCode)
  await updateTaxesIbscbs(scope.schemaName, scope.institutionId, id, input)
}

export async function removeTaxesIbscbs(id: number, scope: TaxesIbscbsScope): Promise<void> {
  await deleteTaxesIbscbs(scope.schemaName, scope.institutionId, id)
}
