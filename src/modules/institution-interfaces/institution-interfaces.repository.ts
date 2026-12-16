import { ListQuery, PagedRows } from '@shared/list'
import {
  ClientInstitutionRow, InterfaceGrantRow,
  getInstitutionSchemaName, listClientInstitutions, listInterfacesWithGrant,
} from '@shared/institution-interfaces'

/** Leitura do vínculo pela peça ÚNICA (a mesma da aba do Super — `/api/admin`); a escrita é da auth-api (AUTH.E7.P2). */
export const findSchemaName = (institutionId: number): Promise<string | null> => getInstitutionSchemaName(institutionId)
export const listClients = (query: ListQuery, excludeId: number | null): Promise<PagedRows<ClientInstitutionRow>> =>
  listClientInstitutions(query, excludeId)
/** D-PV35: a porta delegada lista só as VENDÁVEIS (o grupo Super não aparece). */
export const listGrants = (schemaName: string, institutionId: number): Promise<InterfaceGrantRow[]> =>
  listInterfacesWithGrant(schemaName, institutionId, { sellableOnly: true })
