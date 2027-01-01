/**
 * Tipos do módulo bank-slips — Boletos (tela de PROCESSO: emitir, baixar
 * manualmente, cancelar, estornar; migration 039 —
 * Infra-IA/prompts/prompt_boleto_emitido.md D1–D11). O motor vive em
 * @shared/bank-slip; aqui só leituras + wrappers transacionais. Estado do
 * boleto é DERIVADO do último evento (open | settled | cancelled).
 * Espelho no app: apps/web/lib/app/modules/bank_slips/.
 */

import type { FieldError } from '@shared/errors/http-error'
import type { BankSlipState } from '@shared/bank-slip'
import type { BankRegistrationState } from '@shared/bank-slip-registration'

export interface BankSlipListRow {
  id:              number
  ourNumber:       string
  documentNumber:  string
  dtEmission:      string
  dtExpiration:    string
  value:           number
  state:           BankSlipState
  bankAccountLabel: string | null
  customerName:    string | null
  titles:          number
  /** Vozes do banco (R/C/V) com efeito RECUSADO aqui e ainda não reaplicado (D-I10/D-I25) — sinal na lista (D-I28). */
  pendingBankEffects: number
  /** Situação no banco pela última tentativa de registro; `null` = nunca foi ao banco (COB.E7.P1.T8). Só na lista. */
  bankRegistration?: BankRegistrationState | null
}

export interface BankSlipTitleRow {
  orderId:       number
  parcel:        number
  number:        string | null
  value:         number
  entityName:    string | null
  dtExpiration:  string | null
}

export interface BankSlipEventRow {
  event:         number
  kind:          string
  dtRecord:      string
  source:        string
  settledCode:   number | null
  paidValue:     number | null
  bankCode:      string | null
  bankMessage:   string | null
  originEvent:   number | null
  note:          string | null
  userId:        number | null
}

export interface BankSlipFull extends BankSlipListRow {
  agreementId:      number
  bankAccountId:    number
  accept:           string | null
  aliqDiscount:     number | null
  discountValue:    number | null
  dtDiscountUntil:  string | null
  aliqInterest:     number | null
  aliqLate:         number | null
  valueLateMin:     number | null
  aliqFine:         number | null
  valueFine:        number | null
  valueRate:        number | null
  instruction:      string | null
  protestDays:      number | null
  titleRows:        BankSlipTitleRow[]
  events:           BankSlipEventRow[]
}

/** Lookup das carteiras ATIVAS (D8). */
export interface AgreementLookupRow {
  id:               number
  agreement:        string | null
  bankAccountLabel: string | null
  hasRange:         'S' | 'N'
}

/** Lookup dos títulos a receber ABERTOS sem boleto vigente. */
export interface OpenTitleRow {
  orderId:                number
  parcel:                 number
  number:                 string | null
  customerId:             number | null
  entityName:             string | null
  dtExpiration:           string | null
  balance:                number
  paymentTypeDescription: string | null
  /** Tipo da forma de cobrança (`B` = boleto): emitir muda para boleto a que não é (D15), e cancelar não desfaz (D20). */
  paymentTypeKind:        string | null
}

/** Títulos a emitir; `truncated` = há mais do que a lista mostra (COB.E7.P1.T8). */
export interface OpenTitlesResult {
  rows:      OpenTitleRow[]
  truncated: boolean
}

/** Linha da lista de apoio da pesquisa avançada ({ id, name }). */
export interface BankSlipLookupRow {
  id:   number
  name: string | null
}

/** Linha que não foi feita, igual nos dois lotes de boleto: por quê, e o que a tela faz com ela (COB.E7.P1, §6 da ficha). */
export interface BatchUndone {
  /** `refused` não pode · `retry` nada foi feito, repetir · `unconfirmed` pode ter sido feito. */
  outcome: 'refused' | 'retry' | 'unconfirmed'
  code:    string
  error:   string
  fields?: FieldError[]
}

/** Uma linha do lote de emissão (COB.E7.P1.T2). */
export type BatchIssueEntry = { orderId: number; parcel: number } & (BatchUndone | {
  outcome: 'issued'; slipId: number; ourNumber: string; documentNumber: string; value: number; dtExpiration: string
})

export interface BatchIssueReport {
  requested: number; issued: number; refused: number; retry: number; unconfirmed: number
  /** Por que o lote parou antes do fim; na emissão, só o tempo da chamada. */
  stoppedBy: 'time' | null
  /** Só o lote de registro espera o banco: na emissão é sempre `null` (os dois relatórios têm a mesma forma). */
  retryAfterSeconds: null
  results: BatchIssueEntry[]
}
