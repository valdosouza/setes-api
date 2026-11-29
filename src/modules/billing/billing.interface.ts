import { IbscbsOutcome } from '@shared/ibscbs-classification'
import type { IbscbsPreview } from '@shared/service-ibscbs-declaration'
import type { ProductKind } from '@shared/product-kind'

/**
 * Tipos do módulo billing — validação + faturamento de ordens (W2 Onda 3,
 * rodada R4 do prompt_fase_faturamento_financeiro.md). Dois endpoints:
 * /validate (lote completo de issues + grava regra por item origin 'A') e
 * /invoice (fatura consumindo as regras gravadas, sem recheck).
 */

export type OrderBranch = 'sale' | 'purchase' | 'adjust' | 'service'

export interface ValidationIssue {
  scope: 'order' | 'emitter' | 'recipient' | 'item' | 'ibscbs'
  itemId?: number
  field?: string
  message: string
}

export interface ValidationReport {
  orderId: number
  branch: OrderBranch
  issues: ValidationIssue[]
  /** Itens com regra resolvida nesta validação (gravados origin 'A'). */
  rulesResolved: number
  /** Itens que já tinham escolha manual (origin 'M' — respeitados). */
  rulesManual: number
  /**
   * IB-3 (D-IB76): a declaração IBS/CBS PREVISTA para o ramo de serviço (a mesma composição do faturamento, só-pergunta, na data de hoje do
   * estabelecimento). Antes da obrigação é só AVISO aqui — nunca entra em `issues` (no app toda issue bloqueia); depois, a recusa que o
   * faturamento daria também vira issue `scope: 'ibscbs'` (bloqueia). null = sem itens de serviço.
   */
  ibscbs: IbscbsPreview | null
}

export interface InvoiceResult {
  orderId: number
  /** null na nota de mercadoria (55): o número nasce na transmissão (D-NE257). */
  invoiceNumber: string | null
  serie: string
  model: string
  totalValue: number
  parcels: number
  autoSettled: number   // parcelas baixadas automaticamente por CONTRATO FINANCEIRO (migration 038)
  // simetria com o faturamento da OS (gate adversarial da Onda 1, LOW-8):
  // "faturada" não quer dizer "cobrada" — quem chama precisa saber dos dois
  bankSlipsIssued: number
  chargeableParcels: number   // denominador da cobrança (D26) — simetria com a OS
  /** Fase IBS/CBS, IB-2 (D-IB65): a declaração IBS/CBS congelada no ramo de serviço — `declared` = o grupo está CONGELADO no ramo (a nfse-api o leva ao DPS a partir da IB-3 — até lá não é prova de envio);
   *  `omitted` = por que não (antes da obrigação; nunca gravado). null = nota sem ramo de serviço. */
  ibscbs: IbscbsOutcome | null
}

/** Linha viva de tb_order_item para o faturamento. */
export interface BillingOrderItem {
  id: number
  kind: string
  productId: number
  quantity: number
  unitValue: number
  discountValue: number
  productKind: ProductKind
  productDescription: string | null
  ncm: string | null
  origin: string | null       // tb_merchandise.source (origem da mercadoria)
  merchandiseSt: 'S' | 'N'
  purpose: string | null      // kind_tributary (finalidade)
  priceListId: number | null  // lista do item — fonte da alíquota de comissão por produto
  simplesActivity: string | null   // IBS.E9.P5 (D-IB139): cAtivSN próprio da mercadoria; null = herda o padrão do estabelecimento
}

/** Linha de tb_order_item_tax_rule. */
export interface ItemTaxRuleLink {
  orderItemId: number
  kind: string
  taxRuleId: number
  cfopId: string | null
  setFinancial: 'S' | 'N'
  origin: 'M' | 'A'
}
