import { z } from 'zod'
import { HttpError } from '@shared/errors/http-error'
import { toCents } from '@shared/money'
import { decimalField, roundScale } from './decimal'

/**
 * Os tetos do item de pedido, num lugar só — pedido de venda, ordem de serviço e devolução (setes-api:NFE.E3.P1, PM-69; ficha
 * Vault/projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e3-p1-valor-do-item-inteiro.md, assunção A-4).
 *
 * O banco do dev roda SEM modo estrito: o DECIMAL que passa da faixa é cortado sem erro, e CHECK ou gatilho veem o valor já
 * cortado. Quem recusa é quem grava ("o que valida é o que grava", `./decimal`):
 *
 *   · NA ENTRADA (DTO) — o valor unitário e o desconto do item até 9.999.999,999999 com 6 casas (o teto do preço de tabela,
 *     `@shared/price`; a coluna é `DECIMAL(19,6)` desde a migration 093), a quantidade até 999.999,9999 com 4 casas
 *     (`tb_order_item.quantity decimal(10,4)`) e o TOTAL BRUTO do item (quantidade × unitário) até R$ 9.999.999,99;
 *   · AO INCLUIR OU ALTERAR ITEM — as três somas que o totalizador do pedido guarda têm de caber nas colunas dele
 *     (`tb_order_totalizer`: `product_value decimal(10,3)`, `product_qtde decimal(10,3)`, `discount_value decimal(10,2)`).
 *
 * A cerca `nfe-e3-p1-item-value.test.ts` confere estes números contra o SQL das colunas. Alargar o totalizador e os totais da
 * nota em vez de recusar é outro passo.
 */

/** Maior quantidade do item: `tb_order_item.quantity decimal(10,4)`. */
export const ORDER_ITEM_QUANTITY_MAX = 999999.9999
/** Maior valor unitário (e desconto) do item: 7 inteiros e 6 casas, o mesmo teto do preço de tabela. */
export const ORDER_ITEM_MONEY_MAX = 9999999.999999
/** Maior total (do item e da soma dos itens do pedido), em centavos: R$ 9.999.999,99 — `product_value decimal(10,3)`. */
export const ORDER_TOTAL_MAX_CENTS = 999999999
/** Maior soma das quantidades do pedido, em milésimos: 9.999.999,999 — `product_qtde decimal(10,3)`. */
export const ORDER_QTDE_MAX_THOUSANDTHS = 9999999999
/** Maior soma dos descontos do pedido, em centavos: R$ 99.999.999,99 — `discount_value decimal(10,2)`. */
export const ORDER_DISCOUNT_MAX_CENTS = 9999999999

/** Quantidade do item: maior que zero, até 4 casas, até o teto da coluna. */
export const orderItemQuantity = decimalField({ scale: 4, max: ORDER_ITEM_QUANTITY_MAX, positive: true })
/** Valor em reais do item (unitário ou desconto): de zero ao teto, até 6 casas. */
export const orderItemMoney = decimalField({ scale: 6, max: ORDER_ITEM_MONEY_MAX })

/**
 * O total bruto do item (quantidade × unitário), arredondado em centavos como o banco, cabe no total do pedido? O que não é
 * número finito NÃO cabe (o `toCents` daria zero, e a conta passaria calada).
 */
export function itemTotalFits(quantity: number, unitValue: number): boolean {
  const total = Number(quantity) * Number(unitValue)
  return Number.isFinite(total) && toCents(total) <= ORDER_TOTAL_MAX_CENTS
}

/**
 * Conferência cruzada do DTO do item (`.superRefine`): a mensagem vai no `unitValue`. Quando a quantidade ou o unitário já passou
 * do próprio teto, o campo já foi recusado e a conta não se repete.
 */
export function refineItemTotal(item: { quantity?: unknown; unitValue?: unknown }, ctx: z.RefinementCtx): void {
  const { quantity, unitValue } = item
  if (typeof quantity !== 'number' || typeof unitValue !== 'number') return
  if (!(quantity <= ORDER_ITEM_QUANTITY_MAX) || !(unitValue <= ORDER_ITEM_MONEY_MAX)) return
  if (!itemTotalFits(quantity, unitValue)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['unitValue'],
      message: 'O total do item (quantidade × valor unitário) passa de R$ 9.999.999,99',
    })
  }
}

/** Milésimos inteiros (mesma limpeza de ruído binário do `toCents`). */
function toThousandths(v: number): number {
  return Math.round(Number((v * 1000).toPrecision(15)))
}

export interface OrderSums {
  /** Soma de quantidade × valor unitário dos itens vivos. */
  productValue: number | string
  /** Soma das quantidades dos itens vivos. */
  productQtde: number | string
  /** Soma dos descontos dos itens vivos (a devolução não tem desconto: informa 0). */
  discountValue: number | string
}

/**
 * A soma como número. O SELECT de quem chama traz as três com `COALESCE(..., 0)`: soma ausente, nula ou que não é número finito
 * é erro de PROGRAMA (o nome da coluna mudou, a leitura quebrou) e lança `Error` simples — a transação desfaz e a resposta é 500.
 * Nunca conta como zero: contada como zero, a soma que não cabe passaria calada, que é o defeito que esta peça existe para fechar.
 */
function sumOf(sums: OrderSums, name: keyof OrderSums): number {
  const raw: unknown = sums?.[name]
  const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN
  if (!Number.isFinite(v)) throw new Error(`assertOrderSumsFit: a soma \`${name}\` não veio como número (${String(raw)})`)
  return v
}

/**
 * As somas do pedido cabem no totalizador? Chamada DENTRO da transação, com as somas lidas DEPOIS da gravação do item e ANTES de
 * gravar o totalizador: a que não cabe lança 422 e a transação de quem chamou desfaz tudo. A quantidade (milésimos) e o desconto
 * (centavos) são comparados depois de arredondados como a coluna arredonda; o valor é comparado em CENTAVOS — o maior total de 2
 * casas que a coluna `(10,3)` guarda, R$ 9.999.999,99, e não os 9.999.999,999 que ela aceitaria. As três somas são lidas antes
 * de qualquer comparação, e a que não veio como número lança erro de programa (`sumOf`), nunca conta como zero. `field` é o campo
 * do corpo que o chamador informa (o `unitValue` do item, a `quantity` da devolução); sem ele a recusa não leva `fields`. Sem
 * código de erro.
 */
export function assertOrderSumsFit(sums: OrderSums, field?: string): void {
  const refuse = (message: string): never => {
    throw new HttpError(422, message, field ? [{ field, message }] : undefined)
  }
  const value = sumOf(sums, 'productValue')
  const qtde = sumOf(sums, 'productQtde')
  const discount = sumOf(sums, 'discountValue')
  if (toCents(value) > ORDER_TOTAL_MAX_CENTS) {
    refuse('A soma dos itens passa de R$ 9.999.999,99, o maior total que o pedido guarda')
  }
  if (toThousandths(qtde) > ORDER_QTDE_MAX_THOUSANDTHS) {
    refuse('A soma das quantidades passa de 9.999.999,999, a maior que o pedido guarda')
  }
  if (toCents(discount) > ORDER_DISCOUNT_MAX_CENTS) {
    refuse('A soma dos descontos passa de R$ 99.999.999,99, a maior que o pedido guarda')
  }
}

/**
 * A quantidade gravada SEM DTO (a abertura da devolução soma o vendido do produto) cabe na coluna do item? 422 se não. Confere só
 * o TETO: que ela é maior que zero é de quem chama (a devolução só traz saldo acima de `QTY_EPSILON`). A que não é número finito é
 * erro de programa (`Error` simples, 500), como nas somas.
 */
export function assertItemQuantityFits(quantity: number): void {
  const q = Number(quantity)
  if (!Number.isFinite(q)) throw new Error(`assertItemQuantityFits: a quantidade não veio como número (${String(quantity)})`)
  if (roundScale(q, 4) > ORDER_ITEM_QUANTITY_MAX) {
    throw new HttpError(422, 'A quantidade do item passa de 999.999,9999, a maior que o item guarda')
  }
}
