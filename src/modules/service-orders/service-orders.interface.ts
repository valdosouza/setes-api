import { IbscbsOutcome } from '@shared/ibscbs-classification'
import type { IbscbsPreview } from '@shared/service-ibscbs-declaration'
import type { FrozenIbscbsDeclaration } from '@shared/invoice'
import type { FieldError } from '@shared/errors/http-error'

/**
 * Tipos do módulo service-orders — Ordens de Serviço / ciclo mensal
 * (Módulo Software House, seções 4.4–4.6 e 6 do prompt FECHADO;
 * Fases 3 e 6 do doc 05-ORDEM-SERVICO-SOFTWARE-HOUSE.md).
 *
 * 1ª TELA DE PROCESSO do produto: a OS fica ABERTA o mês inteiro
 * acumulando itens (tarefas avulsas + itens de contrato injetados pela
 * rotina mensal com pró-rata); Gerar Faturamento emite a fatura interna
 * (tb_invoice model 'SE' — DP8), gera tb_financial + bills 'RA' com
 * VENCIMENTO DECIDIDO PELO USUÁRIO (DP1 — 5º dia útil é só o default) e
 * fecha a ordem (status na tb_order — DP7; open_lock esvazia — D5).
 * Identidade do backbone: tb_order.id = tb_order_service.id =
 * tb_invoice.id = tb_financial.tb_order_id.
 * Espelho no app: apps/web/lib/app/modules/service_orders/.
 */

import type { FiscalSealState } from '@shared/invoice'

export interface ServiceOrderListRow {
  id:           number
  number:       number | null
  customerId:   number
  customerName: string | null
  /** A aberta · F faturada · C cancelada com nota fiscal (Q-CA1 — somente leitura, nunca refaturável). */
  status:       'A' | 'F' | 'C'
  dtRecord:     string | null
  itemsCount:   number
  totalValue:   number
  /** Nº da nota da OS faturada (null na aberta). */
  invoiceNumber: string | null
  /**
   * Selo fiscal da linha — situação da NFS-e pela vigente (mesmo leitor da seção
   * "No fisco"). null = nada a mostrar: OS aberta, ou nota sem evento de emissão
   * na web (sincronizada da origem — transmite-se lá). `unavailable` = a voz do
   * fisco ilegível agora (D-F130 — a lista não cai; o alarme fica no crashlytics).
   */
  fiscalState:       FiscalSealState | null
  fiscalEnvironment: 'H' | 'P' | null
  nfseNumber:        string | null
}

export interface ServiceOrderItemRow {
  id:                 number
  productId:          number
  productDescription: string | null
  quantity:           number
  unitValue:          number
  discountValue:      number
  total:              number
}

export interface ServiceOrderFull {
  id:           number
  number:       number | null
  customerId:   number
  customerName: string | null
  status:       'A' | 'F' | 'C'   // C = cancelada com nota fiscal (D3/D4)
  dtRecord:     string | null
  items:        ServiceOrderItemRow[]
  totalValue:   number
  /** Preenchidos quando FATURADA. */
  invoiceNumber: string | null
  dtEmission:    string | null
  /**
   * IB-3 (D-IB76): a declaração IBS/CBS — PREVISTA na OS aberta (a mesma composição do faturamento, só-pergunta, na data de hoje do
   * estabelecimento: antes da obrigação é aviso, depois a recusa que o faturamento daria) ou CONGELADA na OS faturada (lida do ramo da nota).
   * null = OS sem itens ou sem ramo de serviço. Só exibição — o app só renderiza.
   * D-IB87 (gates da IB-3): a leitura que falha (catálogo, fuso, banco) DEGRADA TIPADA — `unavailable: true` com preview/frozen null + alarme
   * no log (molde do `UNAVAILABLE_SEAL`); nunca derruba o detalhe da OS (o operador segue podendo incluir item, cancelar, faturar).
   */
  ibscbs: { preview: IbscbsPreview | null; frozen: FrozenIbscbsDeclaration | null; unavailable?: true } | null
}

export interface OpenOrderInput {
  customerId: number
}

export interface OrderItemInput {
  productId:      number
  quantity:       number
  unitValue:      number
  discountValue?: number | null
}

export interface MonthlyRunInput {
  year:  number
  month: number
}

/** Relatório da rotina mensal (D8 — botão manual). */
export interface MonthlyRunReport {
  processed: number
  opened:    number
  injected:  number
  skipped:   number
  errors:    { customerId: number; contractId?: number; productId?: number; message: string }[]
}

/** Gerar Faturamento — vencimento DECIDIDO PELO USUÁRIO (DP1). */
export interface InvoiceInput {
  dtExpiration:  string
  paymentTypeId: number
  parcels:       number
  /**
   * M1 do gate socrático da Rodada 5 (D23): quais condições vieram do FATO da
   * competência (lote sem override) e por isso são RECONFERIDAS dentro da
   * transação, depois do lock da ordem — a leitura fora da transação serve ao
   * relatório e à recusa antecipada, a de dentro é a que grava (a rotina mensal
   * escreve na mesma tabela e na mesma OS aberta entre as duas).
   */
  termsFromContract?: { dtExpiration: boolean; paymentTypeId: boolean }
}

export interface InvoiceResult {
  invoiceNumber: string
  parcels:       number
  totalValue:    number
  /** Condições REALMENTE gravadas no título (as reconferidas na transação — M1). */
  dtExpiration:  string
  paymentTypeId: number
  /** Parcelas que nasceram BAIXADAS pelo regra de recebimento da forma. */
  autoSettled:     number
  /** Boletos emitidos automaticamente no faturamento. */
  bankSlipsIssued: number
  /** Parcelas com valor > 0 — o denominador da cobrança (D26). */
  chargeableParcels: number
  /** Fase IBS/CBS, IB-2 (D-IB65): a declaração IBS/CBS congelada — `declared` = o grupo está CONGELADO no ramo (vai ao DPS a partir da IB-3 — até lá não é prova de envio); `omitted` = por
   *  que não (antes da obrigação; nunca gravado). */
  ibscbs: IbscbsOutcome
}

/** Lookup de produtos/serviços ativos (itens avulsos). */
/** Lista de apoio de cliente do critério "cliente" da pesquisa avançada (D-BA2). */
export interface ServiceOrderCustomerLookupRow {
  id:   number
  name: string
}

export interface ServiceProductLookupRow {
  id:          number
  description: string
}

/**
 * LOTE da cobrança mensal (D6/D7 — fase Primeiro Cliente): uma linha por
 * ordem, com o resultado REAL de cada uma. Ordem que falha não derruba as
 * outras (D7) e sai no relatório com o motivo legível e o código do catálogo.
 */
export interface BatchInvoiceInput
  extends Omit<InvoiceInput, 'dtExpiration' | 'paymentTypeId'> {
  orderIds: number[]
  /** D13: ausente = cada ordem vence no dia do SEU contrato. */
  dtExpiration?: string
  /** D14: ausente = cada ordem usa a forma do SEU contrato. */
  paymentTypeId?: number
}

/**
 * COB.E5.P1 (Q-R5.3, Valdo 2026-11-11): as condições CONGELADAS de uma competência da ordem (D23) — o que o operador
 * precisa ver quando o lote recusa porque os meses não combinam. Uma por combinação de mês, contrato, dia e forma.
 */
export interface CompetenceTerms {
  /** 'AAAA-MM'. */
  competence: string
  contractId: number
  paymentDay: number | null
  paymentTypeId: number | null
  /** Do catálogo central; null = contrato sem forma combinada, ou forma que não está mais no catálogo. */
  paymentTypeDescription: string | null
}

/**
 * A linha de `fields[]` com os DADOS ao lado do texto, para a tela escrever no idioma dela. `field` é
 * `competence.AAAA-MM` e NÃO é chave: dois contratos no mesmo mês repetem o valor. Mês + contrato também não é: o
 * contrato editado entre duas rodadas do mesmo mês deixa dois serviços dele com condições diferentes.
 */
export interface CompetenceTermsField extends FieldError, CompetenceTerms {}

export interface BatchInvoiceEntry {
  orderId:        number
  ok:             boolean
  /** Vencimento REALMENTE usado nesta ordem — com a D13 ele varia por cliente. Em linha recusada, este e a forma
   *  abaixo são o que o lote TENTARIA usar, e podem faltar; na ordem não tentada (COB.E5.P2), faltam os dois. */
  dtExpiration?:  string
  /** Forma REALMENTE usada nesta ordem (D14). */
  paymentTypeId?: number
  invoiceNumber?: string
  totalValue?:    number
  /** O que a automação fez nesta ordem — "faturada" não quer dizer "cobrada". */
  autoSettled?:     number
  bankSlipsIssued?: number
  /**
   * D26 (Q-P5): cobrança POR PARCELA — `chargedParcels` = baixadas + com boleto,
   * `chargeableParcels` = parcelas com valor. Menor que o total = cobrança PARCIAL
   * (nota de 3 parcelas com 1 boleto), que antes passava por "cobrada".
   */
  chargedParcels?:    number
  chargeableParcels?: number
  /** D-IB65: a declaração IBS/CBS desta ordem (só nas faturadas). */
  ibscbs?:        IbscbsOutcome
  error?:         string
  /**
   * COB.E5.P3: `ORDER_INVOICE_UNCONFIRMED` NÃO é recusa — a conexão caiu na hora de gravar, e a ordem pode estar faturada.
   * É para conferir; a linha não leva `retryable`.
   */
  code?:          string
  /**
   * COB.E5.P1: só na recusa por condição (`ORDER_NO_CONTRACT_DUE_DAY` e `ORDER_NO_CONTRACT_PAYMENT_TYPE`) de ordem com
   * competência de contrato — TODAS as competências da ordem, e não só as que divergem (sem as outras não há com o
   * que comparar). Ausente na ordem avulsa, nas outras recusas e quando o detalhe não pôde ser lido.
   */
  fields?:        CompetenceTermsField[]
  /**
   * "Tente de novo" é decisão do operador. Toda linha que sai com `RESOURCE_BUSY` leva `true`: a ordem que já ganhou a
   * passada extra da D25 (Q-P3) e continuou ocupada, e — COB.E5.P2 (Q-R5.1) — a que esbarrou na trava da empresa, as
   * que o lote nem tentou por causa dela e a que, presa antes por outro motivo, perdeu a passada extra.
   */
  retryable?:     boolean
}

export interface BatchInvoiceReport {
  requested: number
  invoiced:  number
  failed:    number
  /** Faturadas com QUALQUER parcela sem baixa e sem boleto — o pior caso da
   *  cobrança mensal é o lote "100 % faturado" e nada cobrado (gate adversarial);
   *  D26: a parcial (1 de 3 parcelas cobrada) também conta aqui. */
  uncharged: number
  /** Subconjunto de `uncharged`: faturadas com cobrança PARCIAL (0 < cobradas < cobráveis). */
  partiallyCharged: number
  /** Linhas `retryable`, já contadas em `failed` — repetir é do operador. */
  retryable: number
  /** COB.E5.P3: linhas `ORDER_INVOICE_UNCONFIRMED`, já contadas em `failed` — conferir é do operador. Recusadas de verdade =
   *  `failed` − `retryable` − `unconfirmed`. */
  unconfirmed: number
  /** D-IB65: faturadas COM o grupo IBS/CBS × SEM ele (antes da obrigação; o motivo vai em cada linha). */
  ibscbsDeclared: number
  ibscbsOmitted:  number
  results:   BatchInvoiceEntry[]
}
