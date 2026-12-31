import { HttpError } from '@shared/errors/http-error'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import {
  LinkedPaymentTypeRow, PaymentTypeCatalogRow, PaymentTypeLinkInput,
  PaymentTypeLinkUpdate,
} from './payment-types.interface'
import {
  listLinked, listCatalog, linkExists, linkOrCreatePaymentType,
  updateLink, unlinkPaymentType,
  PAYMENT_TYPE_SEARCH_CRITERIA, PAYMENT_TYPE_LIST_SORTING,
} from './payment-types.repository'
import { listFinancialPlansLookup, FinancialPlanLookupRow } from './payment-types.repository'

/**
 * Regras do módulo payment-types (workflow do Valdo, 2026-07-18): o
 * CLIENTE inicia o cadastro — o catálogo central deduplica por descrição e
 * a tela só gerencia o VÍNCULO da institution (PaymentTypeLinkAttrs —
 * enable/app_mobile/bloqueios/parcelas/TEF/planos de conta/uso).
 * description/id_nfce ficam imutáveis (linha compartilhada entre clientes).
 */

/** Escopo do usuário logado — sempre derivado do JWT, nunca do payload. */
export interface PaymentTypeScope {
  schemaName:    string
  institutionId: number
}

export { PAYMENT_TYPE_SEARCH_CRITERIA, PAYMENT_TYPE_LIST_SORTING }

/** Critérios da pesquisa avançada servidos ao app (D-BA2) — sem expressão SQL. */
export async function fetchPaymentTypeSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(PAYMENT_TYPE_SEARCH_CRITERIA)
}

export async function fetchLinked(
  query: ListQuery, scope: PaymentTypeScope
): Promise<PagedRows<LinkedPaymentTypeRow>> {
  return listLinked(query, scope.schemaName, scope.institutionId)
}

export async function fetchCatalog(
  filter: string, scope: PaymentTypeScope
): Promise<PaymentTypeCatalogRow[]> {
  return listCatalog(filter, scope.schemaName, scope.institutionId)
}

export async function saveLink(
  input: PaymentTypeLinkInput, scope: PaymentTypeScope
): Promise<{ id: number; reused: boolean }> {
  return linkOrCreatePaymentType(input, scope.schemaName, scope.institutionId)
}

export async function editLink(
  id: number, input: PaymentTypeLinkUpdate, scope: PaymentTypeScope
): Promise<void> {
  if (!(await linkExists(id, scope.schemaName, scope.institutionId))) {
    throw new HttpError(404, `Forma de pagamento ${id} não vinculada a este estabelecimento`)
  }
  await updateLink(id, input, scope.schemaName, scope.institutionId)
}

export async function removeLink(
  id: number, scope: PaymentTypeScope
): Promise<void> {
  if (!(await linkExists(id, scope.schemaName, scope.institutionId))) {
    throw new HttpError(404, `Forma de pagamento ${id} não vinculada a este estabelecimento`)
  }
  await unlinkPaymentType(id, scope.schemaName, scope.institutionId)
}

/** D-PV2: plano de contas para o vínculo da forma — o mesmo conjunto que a tela lia de /api/financial-plans. */
export async function fetchFinancialPlansLookup(filter: string, scope: PaymentTypeScope): Promise<FinancialPlanLookupRow[]> {
  return listFinancialPlansLookup(filter.trim(), scope.schemaName, scope.institutionId)
}
