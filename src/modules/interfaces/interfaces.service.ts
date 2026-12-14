import { HttpError } from '@shared/errors/http-error'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import {
  CatalogConfigRow, listCatalogConfigs, validateConfigContent,
  invalidateInterfaceConfigCatalog,
} from '@shared/interface-config'
import { requiredPairsOf, CONFIGURE_PRIVILEGE } from '@shared/auth/privilege-catalog'
import { InterfaceRow, InterfaceConfigInput } from './interfaces.interface'
import {
  listInterfaces, getInterface,
  upsertInterfaceConfig, interfaceConfigExists, softDeleteInterfaceConfig,
  INTERFACE_SEARCH_CRITERIA,
} from './interfaces.repository'

export { INTERFACE_SEARCH_CRITERIA }

/** Critérios da pesquisa avançada servidos ao app (D-BA2) — sem expressão SQL. */
export async function fetchInterfaceSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(INTERFACE_SEARCH_CRITERIA)
}

export async function fetchInterfaces(query: ListQuery): Promise<PagedRows<InterfaceRow>> {
  return listInterfaces(query)
}

export async function fetchInterface(id: number): Promise<InterfaceRow> {
  const row = await getInterface(id)
  if (!row) throw new HttpError(404, `Interface ${id} não encontrada`)
  return row
}

// ---------------------------------------------------------------------
// Catálogo de CONFIGURAÇÕES da interface (Framework de Configurações,
// decisões 6 e 7): cadastrado pelo Super na seção "Configurações" da tela
// de Interfaces; o painel do cliente nasce dele sem tela artesanal.
// ---------------------------------------------------------------------

export async function fetchInterfaceConfigs(id: number): Promise<CatalogConfigRow[]> {
  await fetchInterface(id) // garante existência
  return listCatalogConfigs(id)
}

export async function saveInterfaceConfig(
  id: number, name: string, input: InterfaceConfigInput
): Promise<void> {
  await fetchInterface(id)

  if (input.kind === 'Options' && !input.options) {
    throw new HttpError(400, 'Configuração inválida',
      [{ field: 'options', message: 'kind Options exige a lista de opções' }])
  }
  const error = validateConfigContent(input.kind, input.options ?? null, input.defaultContent)
  if (error !== null) {
    throw new HttpError(400, 'Default incompatível com o kind',
      [{ field: 'defaultContent', message: error }])
  }

  await upsertInterfaceConfig(id, name, input)
  invalidateInterfaceConfigCatalog(id)
}

export async function removeInterfaceConfig(id: number, name: string): Promise<{ retiredConfigure: boolean }> {
  const row = await fetchInterface(id)
  if (!(await interfaceConfigExists(id, name))) {
    throw new HttpError(404, 'Configuração não encontrada no catálogo desta interface')
  }
  // D-PV65 como consequência da D-AU29 (setes-api:AUTH.E7.P2): o CONFIGURAR é derivado — sai com a última config/campo, salvo se segue
  // EXIGIDO sem config (código, `general-configs`, reserva — `requiredPairsOf`, sem a regra "tem config"). Nada se grava no registro.
  const stillRequired = requiredPairsOf(row.i18nKey, { screen: false, configurable: false })
    .some(r => r.privilege === CONFIGURE_PRIVILEGE)
  const { derivedConfigureGone } = await softDeleteInterfaceConfig(id, name)
  invalidateInterfaceConfigCatalog(id)
  return { retiredConfigure: derivedConfigureGone && !stillRequired }
}
