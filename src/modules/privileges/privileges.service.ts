import { HttpError } from '@shared/errors/http-error'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import { PrivilegeRow } from './privileges.interface'
import {
  listPrivileges, getPrivilege,
  PRIVILEGE_SEARCH_CRITERIA,
} from './privileges.repository'

export { PRIVILEGE_SEARCH_CRITERIA }

/** Critérios da pesquisa avançada servidos ao app (D-BA2) — sem expressão SQL. */
export async function fetchPrivilegeSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(PRIVILEGE_SEARCH_CRITERIA)
}

export async function fetchPrivileges(query: ListQuery): Promise<PagedRows<PrivilegeRow>> {
  return listPrivileges(query)
}

export async function fetchPrivilege(id: number): Promise<PrivilegeRow> {
  const row = await getPrivilege(id)
  if (!row) throw new HttpError(404, `Privilégio ${id} não encontrado`)
  return row
}
