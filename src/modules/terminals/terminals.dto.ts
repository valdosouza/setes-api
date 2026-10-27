import { z } from 'zod'
import { TERMINAL_KINDS } from '@shared/terminal'

/**
 * DTOs (Zod) do módulo terminals. O id NUNCA vem do body (MAX+1 na peça — A-TM4) nem muda no PUT. `active` 'S'/'N' (flag da
 * casa); `kind` L/P — o W (web) não é escolha: é a constante 0 (D-TM16).
 * - POST: `active` ausente = 'S' (o terminal nasce em uso).
 * - PUT: `active` OBRIGATÓRIO (gate adversarial ADV-TM-01: com default, um PUT sem o campo reativava um terminal inativo em silêncio;
 *   o Swagger do PUT sempre o declarou obrigatório).
 * - `description`: caracteres de largura zero (U+200B/U+200C/U+200D/U+FEFF) são removidos ANTES do trim (ADV-TM-03: "​" passava, gravava
 *   um terminal invisível e, na colação `_ci`, é igual a '').
 */
export const ACTIVE_FLAGS = ['S', 'N'] as const

const ZERO_WIDTH = /[​-‍﻿]/g

const description = z.string().max(200)
  .transform(s => s.replace(ZERO_WIDTH, '').trim())
  .pipe(z.string().min(1, 'Informe a descrição').max(50))

export const terminalCreateDto = z.object({
  description,
  kind:   z.enum(TERMINAL_KINDS),
  active: z.enum(ACTIVE_FLAGS).default('S'),
})

export const terminalUpdateDto = z.object({
  description,
  kind:   z.enum(TERMINAL_KINDS),
  active: z.enum(ACTIVE_FLAGS),
})

/** Nome histórico (= o DTO de criação) — os testes da onda 0 o usam. */
export const terminalBodyDto = terminalCreateDto

export type TerminalCreateDto = z.infer<typeof terminalCreateDto>
export type TerminalUpdateDto = z.infer<typeof terminalUpdateDto>
