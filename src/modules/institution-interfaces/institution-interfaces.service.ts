import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { ListQuery, PagedRows } from '@shared/list'
import {
  SETES_INSTITUTION_ID, isOwnVendorInstitution,
} from '@shared/institution-interfaces'
import { ClientInstitutionRow, InterfaceGrantRow, InstitutionInterfacesScope } from './institution-interfaces.interface'
import { findSchemaName, listClients, listGrants } from './institution-interfaces.repository'

/**
 * Regra da tela "Interfaces dos clientes" (D-PV11). Quem chega aqui já passou pela guarda delegada (super, ou usuário da Setes com o
 * privilégio marcado pelo Super). O vínculo da PRÓPRIA Setes só o Super LÊ e altera (D-PV11 (c) + D-PV38): para o usuário liberado
 * ela nem aparece na lista, a leitura e o salvar recusam — UM predicado (`isOwnVendorInstitution`) nas três portas.
 * AUTH.E7.P2 (D-AU25): a tela só LÊ — a marca do contrato (D-PV34/D-PV35) passou para a auth-api.
 */
export async function fetchClients(query: ListQuery, scope: InstitutionInterfacesScope): Promise<PagedRows<ClientInstitutionRow>> {
  return listClients(query, scope.isSuper ? null : SETES_INSTITUTION_ID)
}

async function targetSchema(institutionId: number): Promise<string> {
  const schemaName = await findSchemaName(institutionId)
  if (!schemaName) throw new HttpError(404, `Estabelecimento ${institutionId} não encontrado`, undefined, ErrorCodes.NOT_FOUND)
  return schemaName
}

/** D-PV11 (c)/D-PV38: a própria Setes só pelo Super — mesmo veredito na leitura e na escrita. */
function assertNotOwnVendor(institutionId: number, scope: InstitutionInterfacesScope): void {
  if (isOwnVendorInstitution(institutionId) && !scope.isSuper) {
    throw new HttpError(403, 'As interfaces da própria Setes só o Super lê e altera', [], ErrorCodes.SETES_INTERFACES_SUPER_ONLY)
  }
}

export async function fetchGrants(institutionId: number, scope: InstitutionInterfacesScope): Promise<InterfaceGrantRow[]> {
  assertNotOwnVendor(institutionId, scope)
  return listGrants(await targetSchema(institutionId), institutionId)
}
