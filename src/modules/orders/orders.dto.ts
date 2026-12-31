import { z } from 'zod'
import { isValidIsoDate, orderItemMoney, orderItemQuantity, refineItemTotal } from '@shared/validation'

export const openOrderDto = z.object({
  customerId: z.number().int().positive(),
  salesmanId: z.number().int().positive().nullable().optional(),
})

/**
 * Item do pedido (setes-api:NFE.E3.P1, PM-69): os tetos e as casas são os de `@shared/validation/order-item-value`. Sem eles o
 * item aceitava qualquer valor a partir de zero: o que não cabia na coluna era cortado e a casa decimal a mais, arredondada, sem
 * erro (o banco roda sem modo estrito). O item de R$ 10.000,00 ou mais passou a caber pela migration 093, que alargou a coluna;
 * os tetos recusam o que ainda não cabe. Regra da casa: o que valida é o que grava.
 */
export const orderItemDto = z.object({
  productId:     z.number().int().positive(),
  quantity:      orderItemQuantity.default(1),
  unitValue:     orderItemMoney,
  discountValue: orderItemMoney.nullable().optional(),
}).superRefine(refineItemTotal)

/** 'YYYY-MM-DD' de calendário real (mesma guarda do contrato/boleto/cheque). */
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

/** Parcela ELABORADA (tb_order_installment): forma NULL = herda a do cabeçalho. */
const installmentDto = z.object({
  parcel:        z.number().int().positive(),
  dueDate:       dateStr,
  amount:        z.number().min(0.01).max(99999999.99)
    .refine(v => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'Máximo 2 casas decimais'),
  paymentTypeId: z.number().int().positive().nullable().optional(),
})

/**
 * Negociação do pedido (prompt_negociacao_pedido.md D2/D3): cabeçalho =
 * via SIMPLES (tb_order_billing: forma + prazo string livre, decisão 31);
 * `installments` presente e não vazio = via ELABORADA (substitui o
 * parcelamento); ausente/vazio = "voltar ao prazo" (apaga o elaborado).
 */
export const negotiationDto = z.object({
  paymentTypeId: z.number().int().positive(),
  deadline:      z.string().max(255).nullable().optional(),
  installments:  z.array(installmentDto).max(120).optional(),
})

export type OpenOrderDto = z.infer<typeof openOrderDto>
export type OrderItemDto = z.infer<typeof orderItemDto>
export type NegotiationDto = z.infer<typeof negotiationDto>
