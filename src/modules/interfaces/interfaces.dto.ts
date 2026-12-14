import { z } from 'zod'

/**
 * DTO do catálogo de CONFIGURAÇÕES da interface (seção "Configurações" da
 * tela de Interfaces — decisões 6 e 7 do Framework de Configurações).
 * O default é validado contra o kind no service.
 */
export const interfaceConfigDto = z.object({
  description:    z.string().min(1).max(255),
  kind:           z.enum(['String', 'Integer', 'Float', 'Boolean', 'Date', 'Options']),
  options:        z.string().max(255).nullable().optional(),
  defaultContent: z.string().min(1).max(100),
  scope:          z.enum(['I', 'U']),
})

export type InterfaceConfigDto = z.infer<typeof interfaceConfigDto>
