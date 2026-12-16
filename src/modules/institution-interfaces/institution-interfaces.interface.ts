import type { ClientInstitutionRow, InterfaceGrantRow } from '@shared/institution-interfaces'

export type { ClientInstitutionRow, InterfaceGrantRow }

/** Quem opera a tela "Interfaces dos clientes" (derivado do JWT no controller). */
export interface InstitutionInterfacesScope {
  isSuper: boolean
  userId:  number
}
