import { z } from 'zod'
import { isValidIsoDate } from '@shared/validation'

/** 'YYYY-MM-DD' de calendário real (lição do regra de recebimento). */
// Formato E existencia no calendario (gate socratico da Onda 1, fase Primeiro
// Cliente): regex de formato aceita '2026-13-45' e o MariaDB sem strict mode
// grava '0000-00-00' — inclusive em artefato IMUTAVEL (boleto, cheque).
// Regra da casa: o que valida e o que grava (setes-api/02-VALIDACAO.md).
const dateStr = z.string().refine(isValidIsoDate, 'Data invalida (use YYYY-MM-DD)')
  .refine(v => {
    const [y, m, d] = v.split('-').map(Number)
    const t = new Date(Date.UTC(y, m - 1, d))
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
  }, 'Data inexistente')

const titleRef = z.object({
  orderId: z.number().int().positive(),
  parcel:  z.number().int().positive(),
})

/** Emissão: 1 título (individual) ou N do mesmo cliente (agrupado — vencimento obrigatório). */
export const issueBankSlipDto = z.object({
  agreementId:  z.number().int().positive(),
  titles:       z.array(titleRef).min(1).max(200),
  dtExpiration: dateStr.nullable().optional(),
  /**
   * D15: emitir boleto DESTINA o título (regra BOL-02 do legado) — a forma de
   * cobrança do título passa a ser a de boleto. Só é preciso informar quando a
   * institution tem 2+ formas kind='B' habilitadas; com uma só, a peça resolve.
   */
  paymentTypeId: z.number().int().positive().optional(),
})

/** Teto de títulos por chamada do lote de emissão (D27): a tela fatia e soma. */
export const BATCH_ISSUE_MAX_TITLES = 50

/**
 * Lote de emissão (COB.E7.P1, PM-62): um boleto por título, com o vencimento DELE. Estrito: um `dtExpiration` ignorado em
 * silêncio faria a tela achar que mudou o vencimento de todos.
 */
export const batchIssueBankSlipDto = z.object({
  agreementId:   z.number().int().positive(),
  titles:        z.array(titleRef.strict()).min(1).max(BATCH_ISSUE_MAX_TITLES),
  paymentTypeId: z.number().int().positive().optional(),
}).strict()

/** Teto de boletos por chamada do lote de registro (D27): cada um são até duas chamadas ao banco. */
export const BATCH_REGISTER_MAX_SLIPS = 10

/** Lote de registro no banco (COB.E7.P1, PM-62). */
export const batchRegisterBankSlipDto = z.object({
  slipIds: z.array(z.number().int().positive()).min(1).max(BATCH_REGISTER_MAX_SLIPS),
}).strict()

/** Liquidação manual (extrato do cliente — D5/D7). */
export const settleBankSlipDto = z.object({
  // gate adversarial 2026-09-04: 0.004 passava em positive() e liquidava com
  // zero; 1e12 estourava o DECIMAL(10,2) — o banco truncava em silêncio
  paidValue: z.number().min(0.01).max(99999999.99),
  dtPayment: dateStr,
})

export const cancelBankSlipDto = z.object({
  note: z.string().max(255).nullable().optional(),
})

export const reverseBankSlipDto = z.object({
  reason: z.string().min(1).max(100),
})

export type IssueBankSlipDto = z.infer<typeof issueBankSlipDto>
export type BatchIssueBankSlipDto = z.infer<typeof batchIssueBankSlipDto>
export type SettleBankSlipDto = z.infer<typeof settleBankSlipDto>
export type CancelBankSlipDto = z.infer<typeof cancelBankSlipDto>
export type ReverseBankSlipDto = z.infer<typeof reverseBankSlipDto>
