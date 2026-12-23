import { PoolConnection } from 'mysql2/promise'
import pool from '@shared/db/connection'
import { HttpError } from '@shared/errors/http-error'
import { assertSchema } from '@shared/db/schema'
import { billNumberOf } from '@shared/bill-number'
import type { ProductKind } from '@shared/product-kind'
import {
  ItemTaxCalcResult, IcmsCalcResult, FcpCalcResult, IpiCalcResult, PisCofinsCalcResult, IssqnCalcResult,
} from '@shared/tax-rule'
import {
  applyTitleAutomation, TitleAutomationConfig,
} from '@shared/title-automation'
import { receiveChecksOnBilling, CheckReceiveItem } from '@shared/check'
import { withDeadlockRetry } from '@shared/db/deadlock-retry'
import { insertCommissions, CommissionEntryInput } from '@shared/commission'
import { issueInvoice, InvoiceServiceDraft } from '@shared/invoice'
import { recordEndedLifeSequenceLine } from '@shared/invoice-sequence-control'
import { declareServiceIbscbs } from '@shared/service-ibscbs-declaration'
import { ibscbsOutcomeOf, IbscbsOutcome } from '@shared/ibscbs-classification'
import type { IbscbsSimplesDeclared } from '@shared/ibscbs-simples-das'
import type { IbscbsRegularDeclared } from '@shared/ibscbs-regular'
import { IssLiability } from '@shared/entity-tax/entity-tax.types'
import { persistReturn, assertReturnableInTx, ReturnPlan } from '@shared/order-return'
import logger from '@shared/logger/logger'
import { assertOrderOpen } from '@shared/order'
import { assertBillingInputsUnchanged } from './billing.input-print'
import {
  OrderBranch, BillingOrderItem, ItemTaxRuleLink, InvoiceResult,
} from './billing.interface'

/**
 * Repositório do faturamento (W2 Onda 3). Leituras fora de transação; a
 * gravação da nota inteira (impostos por item + invoice + financeiro +
 * status) acontece em UMA transação (persistInvoice — molde generateInvoice
 * do service-orders). As tabelas de imposto por item são as do BASELINE
 * (Rodada 3: primeiras produtoras = este módulo; o sync nunca as toca).
 */

export interface OrderBranchInfo {
  branch: OrderBranch
  recipientEntityId: number
  direction: 'E' | 'S'
}

/** IBS.E9.P2 (A-8): a data de emissão da nota ('YYYY-MM-DD', `tb_invoice.dt_emission`), ou `null` sem nota. Leitura sem trava. */
export async function invoiceEmissionDate(schemaName: string, institutionId: number, orderId: number): Promise<string | null> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT DATE_FORMAT(dt_emission, '%Y-%m-%d') AS emissionDate FROM \`${s}\`.tb_invoice
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0`,
    [orderId, institutionId])
  return rows[0]?.emissionDate ?? null
}

/**
 * Q-A8 (3ª rodada adversarial do cancelamento, Valdo 2026-09-09): o VALIDATE
 * acusa a ordem sem condições de cobrança (forma/prazo) como issue — antes
 * devolvia 200 limpo e o INVOICE caía em 422 ORDER_NO_BILLING. Vale para a
 * venda (negociação) e para a devolução (herda da venda — D-A4).
 */
export async function hasOrderBilling(
  schemaName: string, institutionId: number, orderId: number
): Promise<boolean> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT 1 FROM \`${s}\`.tb_order_billing
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N' LIMIT 1`,
    [orderId, institutionId]
  )
  return rows.length > 0
}

export async function getOrderStatus(
  schemaName: string, institutionId: number, orderId: number
): Promise<string | null> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT status FROM \`${s}\`.tb_order
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
    [orderId, institutionId]
  )
  return rows[0] ? String(rows[0].status ?? '') : null
}

/** Identifica o ramo da ordem e o destinatário (venda/compra/ajuste/serviço). */
export async function getOrderBranch(
  schemaName: string, institutionId: number, orderId: number
): Promise<OrderBranchInfo | null> {
  const s = assertSchema(schemaName)
  const key = [orderId, institutionId]

  const [sale] = await pool.query<any[]>(
    `SELECT tb_customer_id AS entityId FROM \`${s}\`.tb_order_sale
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`, key)
  if (sale[0]) return { branch: 'sale', recipientEntityId: Number(sale[0].entityId), direction: 'S' }

  const [purchase] = await pool.query<any[]>(
    `SELECT tb_provider_id AS entityId FROM \`${s}\`.tb_order_purchase
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`, key)
  if (purchase[0]) return { branch: 'purchase', recipientEntityId: Number(purchase[0].entityId), direction: 'E' }

  const [adjust] = await pool.query<any[]>(
    `SELECT tb_entity_id AS entityId, direction FROM \`${s}\`.tb_order_stock_adjust
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`, key)
  if (adjust[0]) {
    const dir = String(adjust[0].direction) === 'E' ? 'E' : 'S'
    return { branch: 'adjust', recipientEntityId: Number(adjust[0].entityId), direction: dir }
  }

  const [service] = await pool.query<any[]>(
    `SELECT tb_customer_id AS entityId FROM \`${s}\`.tb_order_service
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0`, key)
  if (service[0]) return { branch: 'service', recipientEntityId: Number(service[0].entityId), direction: 'S' }

  return null
}

/** Itens vivos com os dados fiscais do produto (NCM/origem/finalidade/CEST). */
export async function listBillingItems(
  schemaName: string, institutionId: number, orderId: number
): Promise<BillingOrderItem[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT i.id, i.kind, i.tb_product_id AS productId,
            i.quantity, i.unit_value AS unitValue,
            COALESCE(i.discount_value, 0) AS discountValue,
            mi.tb_price_list_id AS priceListId,
            p.kind AS productKind, p.description AS productDescription,
            m.ncm, m.source AS origin, m.cest,
            m.kind_tributary AS purpose,
            m.simples_activity AS simplesActivity
       FROM \`${s}\`.tb_order_item i
       JOIN \`${s}\`.tb_product p
         ON (p.id = i.tb_product_id AND p.tb_institution_id = i.tb_institution_id)
       LEFT JOIN \`${s}\`.tb_merchandise m
         ON (m.id = i.tb_product_id AND m.tb_institution_id = i.tb_institution_id)
       LEFT JOIN \`${s}\`.tb_order_item_merchandise mi
         ON (mi.id = i.id AND mi.tb_institution_id = i.tb_institution_id
             AND mi.tb_order_id = i.tb_order_id AND mi.terminal = i.terminal
             AND mi.deleted = 'N')
      WHERE i.tb_order_id = ? AND i.tb_institution_id = ? AND i.terminal = 0
        AND i.deleted = 'N'`,
    [orderId, institutionId]
  )
  return rows.map(r => ({
    id: r.id, kind: r.kind, productId: r.productId,
    quantity: Number(r.quantity ?? 0), unitValue: Number(r.unitValue ?? 0),
    discountValue: Number(r.discountValue ?? 0),
    productKind: (r.productKind ?? 'P') as ProductKind,
    productDescription: r.productDescription ?? null,
    ncm: r.ncm || null, origin: r.origin || null, simplesActivity: r.simplesActivity || null,
    merchandiseSt: (r.cest ?? '').trim() !== '' ? 'S' : 'N',
    purpose: r.purpose || null,
    priceListId: r.priceListId === null || r.priceListId === undefined
      ? null : Number(r.priceListId),
  }))
}

export async function getItemRuleLinks(
  schemaName: string, institutionId: number, orderId: number
): Promise<ItemTaxRuleLink[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT tb_order_item_id AS orderItemId, kind,
            tb_tax_rule_id AS taxRuleId, tb_cfop_id AS cfopId,
            set_financial AS setFinancial, origin
       FROM \`${s}\`.tb_order_item_tax_rule
      WHERE tb_order_id = ? AND tb_institution_id = ? AND terminal = 0
        AND deleted = 'N'`,
    [orderId, institutionId]
  )
  return rows as ItemTaxRuleLink[]
}

/** Ids de regra que NÃO estão vivos (soft-deletados ou inexistentes) —
 *  gate do /invoice: link gravado com regra morta exige revalidação.
 *  Pelo par (id, institution — GRUPO.E7.P2, migration 086): a regra viva de mesmo id da OUTRA institution do schema não salva
 *  o link (a nota sairia sem imposto). */
export async function findDeadRuleIds(
  schemaName: string, institutionId: number, ruleIds: number[]
): Promise<number[]> {
  if (ruleIds.length === 0) return []
  const s = assertSchema(schemaName)
  const unique = [...new Set(ruleIds)]
  const [rows] = await pool.query<any[]>(
    `SELECT id FROM \`${s}\`.tb_tax_rule
      WHERE id IN (?) AND tb_institution_id = ? AND deleted = 'N'`,
    [unique, institutionId]
  )
  const alive = new Set(rows.map(r => Number(r.id)))
  return unique.filter(id => !alive.has(id))
}

/** Remove o vínculo AUTOMÁTICO quando a validação não acha mais regra —
 *  'A' órfão nunca sobrevive a uma validação que falhou; 'M' é intocável. */
export async function clearAutoRuleLink(
  schemaName: string, institutionId: number, orderId: number,
  itemId: number, itemKind: string
): Promise<void> {
  const s = assertSchema(schemaName)
  await pool.query(
    `UPDATE \`${s}\`.tb_order_item_tax_rule
        SET deleted = 'S', updated_at = NOW()
      WHERE tb_order_id = ? AND tb_order_item_id = ? AND tb_institution_id = ?
        AND terminal = 0 AND kind = ? AND origin = 'A' AND deleted = 'N'`,
    [orderId, itemId, institutionId, itemKind]
  )
}

/**
 * Grava a regra encontrada pela validação (origin 'A'). Linha 'M' existente
 * NUNCA é sobrescrita — o IF no UPDATE preserva a escolha do cliente.
 */
export async function upsertItemRuleAuto(
  schemaName: string, institutionId: number, orderId: number,
  itemId: number, itemKind: string, ruleId: number, cfopId: string | null
): Promise<void> {
  const s = assertSchema(schemaName)
  await pool.query(
    `INSERT INTO \`${s}\`.tb_order_item_tax_rule
       (tb_order_id, tb_order_item_id, tb_institution_id, terminal, kind,
        tb_tax_rule_id, tb_cfop_id, set_financial, origin,
        created_at, updated_at, deleted)
     VALUES (?, ?, ?, 0, ?, ?, ?, 'S', 'A', NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       tb_tax_rule_id = IF(origin = 'M', tb_tax_rule_id, VALUES(tb_tax_rule_id)),
       tb_cfop_id     = IF(origin = 'M', tb_cfop_id, VALUES(tb_cfop_id)),
       deleted        = IF(origin = 'M', deleted, 'N'),
       updated_at     = IF(origin = 'M', updated_at, NOW())`,
    [orderId, itemId, institutionId, itemKind, ruleId, cfopId]
  )
}

/** Vínculo por item da regra de SERVIÇO (tb_order_item_service_tax_rule —
 *  irmã da tb_order_item_tax_rule, D14). */
export interface ItemServiceTaxRuleLink {
  orderItemId: number
  kind: string
  serviceTaxRuleId: number
  origin: 'A' | 'M'
}

export async function getItemServiceRuleLinks(
  schemaName: string, institutionId: number, orderId: number
): Promise<ItemServiceTaxRuleLink[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT tb_order_item_id AS orderItemId, kind,
            tb_service_tax_rule_id AS serviceTaxRuleId, origin
       FROM \`${s}\`.tb_order_item_service_tax_rule
      WHERE tb_order_id = ? AND tb_institution_id = ? AND terminal = 0
        AND deleted = 'N'`,
    [orderId, institutionId]
  )
  return rows as ItemServiceTaxRuleLink[]
}

export async function clearAutoServiceRuleLink(
  schemaName: string, institutionId: number, orderId: number,
  itemId: number, itemKind: string
): Promise<void> {
  const s = assertSchema(schemaName)
  await pool.query(
    `UPDATE \`${s}\`.tb_order_item_service_tax_rule
        SET deleted = 'S', updated_at = NOW()
      WHERE tb_order_id = ? AND tb_order_item_id = ? AND tb_institution_id = ?
        AND terminal = 0 AND kind = ? AND origin = 'A' AND deleted = 'N'`,
    [orderId, itemId, institutionId, itemKind]
  )
}

/** Grava a regra de serviço resolvida (origin 'A'); 'M' nunca é sobrescrita. */
export async function upsertItemServiceRuleAuto(
  schemaName: string, institutionId: number, orderId: number,
  itemId: number, itemKind: string, ruleId: number
): Promise<void> {
  const s = assertSchema(schemaName)
  await pool.query(
    `INSERT INTO \`${s}\`.tb_order_item_service_tax_rule
       (tb_order_id, tb_order_item_id, tb_institution_id, terminal, kind,
        tb_service_tax_rule_id, origin, created_at, updated_at, deleted)
     VALUES (?, ?, ?, 0, ?, ?, 'A', NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       tb_service_tax_rule_id = IF(origin = 'M', tb_service_tax_rule_id, VALUES(tb_service_tax_rule_id)),
       deleted    = IF(origin = 'M', deleted, 'N'),
       updated_at = IF(origin = 'M', updated_at, NOW())`,
    [orderId, itemId, institutionId, itemKind, ruleId]
  )
}

export async function getFreightAndExpenses(
  schemaName: string, institutionId: number, orderId: number
): Promise<{ freight: number; expenses: number }> {
  const s = assertSchema(schemaName)
  const [ship] = await pool.query<any[]>(
    `SELECT COALESCE(SUM(value), 0) AS freight FROM \`${s}\`.tb_order_shipping
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
    [orderId, institutionId]
  )
  const [tot] = await pool.query<any[]>(
    `SELECT COALESCE(expenses_value, 0) AS expenses FROM \`${s}\`.tb_order_totalizer
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
    [orderId, institutionId]
  )
  return {
    freight: Number(ship[0]?.freight ?? 0),
    expenses: Number(tot[0]?.expenses ?? 0),
  }
}

// getOrderBillingInfo / getInstallments MIGRARAM para @shared/order-billing e
// @shared/order-installment (composição resolveOrderParcels — 2026-09-06).

/** kind das formas de pagamento (catálogo central) — D9 do cheque decide por parcela. */
export async function getPaymentTypeKinds(
  paymentTypeIds: number[], db: Pick<PoolConnection, 'query'> = pool
): Promise<Map<number, string>> {
  if (paymentTypeIds.length === 0) return new Map()
  const [rows] = await db.query<any[]>(
    `SELECT id, kind FROM setes_central.tb_payment_types WHERE id IN (?) AND deleted = 'N'`,
    [paymentTypeIds]
  )
  return new Map(rows.map(r => [Number(r.id), String(r.kind)]))
}

/** Endereço principal da entity (main='S', senão o 1º vivo). */
export async function getEntityLocation(
  entityId: number
): Promise<{ stateId: number | null; cityId: number | null } | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT a.tb_state_id AS stateId, a.tb_city_id AS cityId
       FROM setes_central.tb_address a
      WHERE a.id = ? AND a.deleted = 'N'
      ORDER BY (a.main = 'S') DESC
      LIMIT 1`,
    [entityId]
  )
  return rows[0]
    ? { stateId: rows[0].stateId, cityId: rows[0].cityId }
    : null
}

// ── Motor de observações fiscais (T6/P11) ───────────────────────────────────

/** `Pc_Obs_Regra_Geral` — observações de contexto NF-e (general='2'), TODAS. */
export async function getGeneralObservations(
  schemaName: string, institutionId: number
): Promise<string[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT note FROM \`${s}\`.tb_observation
      WHERE tb_institution_id = ? AND general = '2' AND deleted = 'N'`,
    [institutionId]
  )
  return rows.map(r => String(r.note ?? '')).filter(t => t.trim() !== '')
}

/**
 * Observação vinculada à regra (`tb_tax_rule.tb_observation_id`), por regra. A PK de `tb_observation` é
 * `(id, tb_institution_id)` e as duas tabelas são do ESTABELECIMENTO: junta pela PK inteira, com a institution
 * da REGRA — só por `o.id`, com matriz e filial no mesmo schema a nota sairia com o texto da outra (D-GE4). A REGRA também é
 * lida pelo par (id, institution — GRUPO.E7.P2, migration 086): o mesmo id existe na matriz e na filial.
 */
export async function getRuleObservationNotes(
  schemaName: string, institutionId: number, ruleIds: number[]
): Promise<Map<number, string | null>> {
  const map = new Map<number, string | null>()
  if (ruleIds.length === 0) return map
  const s = assertSchema(schemaName)
  const unique = [...new Set(ruleIds)]
  const [rows] = await pool.query<any[]>(
    `SELECT r.id AS ruleId, o.note AS note
       FROM \`${s}\`.tb_tax_rule r
       LEFT JOIN \`${s}\`.tb_observation o
         ON (o.id = r.tb_observation_id AND o.tb_institution_id = r.tb_institution_id
             AND o.deleted = 'N')
      WHERE r.id IN (?) AND r.tb_institution_id = ?`,
    [unique, institutionId]
  )
  for (const row of rows) map.set(Number(row.ruleId), row.note ? String(row.note) : null)
  return map
}

/** Catálogo IBPT (`setes_central.tb_ncm`) — imposto aproximado por NCM. */
export async function getNcmApproxRates(
  ncmCodes: string[]
): Promise<Map<string, { aliqNac: number; aliqImp: number; aliqEst: number; aliqMun: number }>> {
  const map = new Map<string, { aliqNac: number; aliqImp: number; aliqEst: number; aliqMun: number }>()
  if (ncmCodes.length === 0) return map
  const unique = [...new Set(ncmCodes)]
  const [rows] = await pool.query<any[]>(
    `SELECT number, aliq_nac AS aliqNac, aliq_imp AS aliqImp,
            aliq_est AS aliqEst, aliq_mun AS aliqMun
       FROM setes_central.tb_ncm WHERE number IN (?) AND deleted = 'N'`,
    [unique]
  )
  for (const row of rows) {
    map.set(String(row.number), {
      aliqNac: Number(row.aliqNac ?? 0), aliqImp: Number(row.aliqImp ?? 0),
      aliqEst: Number(row.aliqEst ?? 0), aliqMun: Number(row.aliqMun ?? 0),
    })
  }
  return map
}

// ── Persistência do faturamento (UMA transação) ────────────────────────────

export interface ComputedItem {
  item: BillingOrderItem
  link: ItemTaxRuleLink
  taxes: ItemTaxCalcResult
  merchandiseValue: number
  freightShare: number
  expensesShare: number
  ipiCst: string | null
  pisCst: string | null
  cofinsCst: string | null
  /** IBS.E9.P3: o cClassTrib que a regra do item presume, JÁ CONFERIDO pelo faturamento — o que o item DECLARA
   *  (`tb_order_item_ibscbs`). null = serviço (a declaração do serviço mora no ramo `tb_invoice_service`) ou item que o
   *  faturamento não trata como mercadoria. Não é resultado do motor: é escolha, por isso fora de `taxes`. */
  ibscbsClassificationCode: string | null
  /** IBS.E9.P5 (D-IB138 a D-IB141): o que o item do Simples no DAS declara — atividade, percentual do mês, base e valores —, calculado
   *  pelo motor ANTES da transação. null = a nota não é do Simples no DAS de 2027 em diante, ou o item não é mercadoria. */
  ibscbsSimples: IbscbsSimplesDeclared | null
  /** IBS.E9.P4 (D-IB143 a D-IB145): o que o item do REGIME REGULAR (CRT 3) declara — a base (`vBC`) e uma linha por tributo —, calculado
   *  pelo motor depois dos impostos do item. null = a nota não é do regular, ou o item não é mercadoria. */
  ibscbsRegular: IbscbsRegularDeclared | null
  icmsExtras: {
    cst: string | null
    origin: string | null
    modBc: string | null
    modBcSt: string | null
    dischargeId: number | null
    baseReduction: number
    aliqReduction: number
    stBaseReduction: number
    mvaPct: number | null
    stAliq: number | null   // alíquota INTERNA do destino usada no value_st
  }
  /** Serviço: item LC 116 + códigos da regra (D4; Onda 3: nacional, cidade de incidência,
   *  alíquota) → tb_order_item_issqn e o ramo de serviço congelado. */
  issqnExtras: {
    serviceListId: string; municipalCode: string | null
    nationalCode: string | null; cityId: number; aliq: number
  } | null
}

export interface PersistInvoiceParams {
  orderId: number
  recipientEntityId: number
  model: string
  serie: string
  items: ComputedItem[]
  totalValue: number
  /** D-NE215/D-NE27: o vNF do ramo de mercadoria pela fórmula oficial (`billing.total.ts`); null = nota sem mercadoria. */
  merchandiseTotalValue: number | null
  /** D-FAT1: a impressão do que o pedido entregou ao cálculo (`billingInputPrint`), conferida sob a trava do pedido. */
  inputPrint: string
  /** Resolução das parcelas DENTRO da transação, após o FOR UPDATE em tb_order
   *  (gate socrático 2026-09-06 — TOCTOU): composição @shared/order-installment
   *  + validação dos cheques; o retry em deadlock re-resolve junto. */
  resolveParcels: (conn: PoolConnection) => Promise<{ parcel: number; dueDate: string; amount: number; paymentTypeId: number }[]>
  /** Cheques por parcela (D8/D9 do cheque) — só parcelas de forma kind='Q'
   *  usam isto; a soma por parcela já foi validada em billing.service. */
  checks: { parcel: number; items: CheckReceiveItem[] }[]
  financialKind: string      // 'RA' venda/receber | 'PA' compra/pagar
  financialOperation: string // 'C' crédito | 'D' débito (R5-Q1 — resolveFinancialPolarity)
  noteText: string           // motor de observações (T6/P11) — já concatenado
  approxTaxByItem: Map<string, number> // `${orderItemId}|${kind}` -> % aproximado (Lei 12.741/2012)
  userId: number             // autor da baixa automática (regra de recebimento) e dos boletos
  /** Config `auto_bank_slip` da interface billing (D18 do contrato / D9 do
   *  boleto): com 1 carteira ATIVA emite 1 boleto por parcela em boleto. */
  automationConfig: TitleAutomationConfig
  /** Lançamentos de comissão por item (rodada 2026-08-24 — positivos na
   *  venda, NEGATIVOS na devolução; imutáveis, mesma transação da nota). */
  commissions: CommissionEntryInput[]
  /** D-N20: tribISSQN do ramo de serviço, derivado da exigibilidade do ISS do EMITENTE (billing.service). */
  serviceLiability?: IssLiability
  /** LOW-9: config `dps_description_format` ('I' itens · 'O' observação · 'A' ambos); default 'I'. */
  dpsDescriptionFormat?: 'I' | 'O' | 'A'
  /** Devolução de mercadoria: âncora + elos por item (presença = é devolução). */
  returnPlan: ReturnPlan | null
  /** D-IB64: data de EMISSÃO calculada UMA vez pelo produtor (hoje do estabelecimento, Q-TZ1) — a mesma vai à nota, à
   *  declaração IBS/CBS (competência fiscal = `dCompet`), ao cheque e aos automatismos do título. */
  dtEmission: string
}

/** Tentativas da transação do faturamento em deadlock (D-G4 — Rodada 4 do contrato). */
const INVOICE_DEADLOCK_ATTEMPTS = 3

// O texto do número do título mora na peça `@shared/bill-number` (NFE.E1.P6: o mesmo texto é trocado quando o número da nota
// chega — D-NE303); reexportado aqui para quem já o importava do repositório do faturamento.
export { billNumberOf }

/** D-G4 (2026-09-04): ver `@shared/db/deadlock-retry` — reexecuta a transação inteira. */
export async function persistInvoice(
  schemaName: string, institutionId: number, params: PersistInvoiceParams
): Promise<InvoiceResult> {
  return withDeadlockRetry('faturamento', { institutionId, orderId: params.orderId },
    INVOICE_DEADLOCK_ATTEMPTS, () => persistInvoiceOnce(schemaName, institutionId, params))
}

async function persistInvoiceOnce(
  schemaName: string, institutionId: number, params: PersistInvoiceParams
): Promise<InvoiceResult> {
  const s = assertSchema(schemaName)
  const conn = await pool.getConnection()
  let broken = false
  try {
    await conn.beginTransaction()

    const [ord] = await conn.query<any[]>(
      `SELECT status FROM \`${s}\`.tb_order
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'
        FOR UPDATE`,
      [params.orderId, institutionId]
    )
    if (!ord[0]) throw new HttpError(404, `Ordem ${params.orderId} não encontrada`)
    // guarda travante — MESMO predicado do service (D3/D4: 'C' nunca refatura)
    assertOrderOpen(String(ord[0].status), params.orderId)

    // D-FAT1: o que o pedido entregou ao cálculo (lido fora da transação) é CONFERIDO aqui, sob a trava do pedido — mudou no
    // intervalo = `BillingInputChanged` (o service refaz leitura e cálculo); nunca imposto de item antigo na nota. Vale para todo
    // faturamento (antes só havia conferência com item de serviço, e só de id|kind|produto).
    await assertBillingInputsUnchanged(conn, s, institutionId, params.orderId, params.inputPrint)

    // devolução de mercadoria (Q3/Q4): o saldo devolvível é REVALIDADO aqui dentro, sob lock do pedido ORIGINAL (o plano foi montado
    // fora da transação — R2/HIGH dos gates); a âncora e os elos entram depois da nota (`persistReturn`, abaixo).
    // INVARIANTE (gate adversarial 2026-08-24): o retrato REPEATABLE READ só pode abrir DEPOIS da trava da venda de origem — a 1ª
    // leitura NÃO-locking da transação é a dos itens vivos do recomputo, logo depois do `FOR UPDATE` da venda, e então as SUMs. Um
    // SELECT simples adicionado antes deste ponto congelaria o retrato antes da trava e reabriria a corrida (tudo acima é travante: o
    // pedido, e a conferência do D-FAT1, `billing.input-print.ts`). Até o NFE.E1.P11 as parcelas (`resolveParcels`, leitura sem
    // trava) vinham antes e a invariante não valia na devolução — gates do P11.
    // NFE.E1.P11 (Q-P11-1, D-A36): a conta vem ANTES da nota — o evento E da vida nova faria os elos da vida morta da devolução
    // reaberta voltarem a contar como vigentes (a `CURRENT_RETURN_SQL` lê o último evento da nota); aqui eles ainda não contam.
    if (params.returnPlan) {
      await assertReturnableInTx(
        conn, schemaName, institutionId, params.orderId, params.returnPlan)
    }

    // parcelas resolvidas SOB o lock do pedido (negociação não pode mudar por baixo)
    const parcels = await params.resolveParcels(conn)

    for (const ci of params.items) {
      await persistItemTaxes(conn, s, institutionId, params.orderId, ci)

      // Imposto aproximado (Lei 12.741/2012) — persistido POR ITEM sempre
      // (T6/P11; port do ITF_IMP_APROX, independente da config da nota).
      const approxAliq = params.approxTaxByItem.get(`${ci.item.id}|${ci.item.kind}`)
      if (approxAliq !== undefined) {
        await conn.query(
          `UPDATE \`${s}\`.tb_order_item_tax_rule SET approx_tax_aliq = ?, updated_at = NOW()
            WHERE tb_order_id = ? AND tb_order_item_id = ? AND tb_institution_id = ?
              AND terminal = 0 AND kind = ?`,
          [approxAliq, params.orderId, ci.item.id, institutionId, ci.item.kind]
        )
      }
    }

    // nota + ramos + evento E pela PEÇA @shared/invoice (cancelamento D3/D4/
    // D5/D17, 2026-09-08): número MAX+1 por modelo+série IGNORA canceladas
    // (deleted='S') — menos no 55, que nasce SEM número (D-NE257) —, cabeçalho e ramos REVIVEM por upsert no refaturamento,
    // status '0' = pronta, NÃO transmitida (autorização = fase guardada);
    // note = motor de observações (T6/P11), texto já concatenado.
    // natureza da nota = PRESENÇA do ramo (D1–D11 de notas mercadoria ×
    // serviço): cada ramo só nasce se há itens dele; conjugada = os dois.
    const merchItems = params.items.filter(ci => ci.item.productKind !== 'S')
    const serviceItems = params.items.filter(ci => ci.item.productKind === 'S')
    const agg = merchItems.length > 0 ? aggregateForMerchandise(merchItems) : null
    // Fase IBS/CBS, IB-2 (D-IB9/D-IB70/D-IB71): a DECLARAÇÃO IBS/CBS do ramo de serviço pela composição ÚNICA (a mesma da
    // OS), sob o lock do pedido e logo antes da nota — presunção do serviço travada (compartilhada), competência = a data
    // de emissão (D-IB64). Obrigatória e incompleta = 422 e a transação inteira desfaz. Ramo montado ANTES (o 422 do
    // código nacional — D-N2 — continua vindo primeiro).
    // ⚠️ Conhecimento: as leituras do catálogo central aqui são NÃO travantes (D-IB70). A devolução nasce só com itens de
    // mercadoria P/M/C (`order-returns`: pré-carga pelo predicado da peça `@shared/product-kind`), por isso ela não tem
    // ramo de serviço nem passa por aqui.
    if (serviceItems.length > 0) {
      // CINTO (gate socrático da IB-2): a devolução não tem ramo de serviço por construção de OUTRO módulo — serviço numa
      // devolução é erro de programação, não regra de negócio: falha alto. (Até o NFE.E1.P11 o motivo era também a ordem: estas
      // leituras viriam antes do recomputo do saldo devolvível; o recomputo subiu para antes da nota e esse motivo deixou de valer.)
      if (params.returnPlan) {
        throw new Error(`Devolução ${params.orderId} com ramo de serviço — a devolução só tem mercadoria (P/M/C)`)
      }
      // D-IB71 no 2º produtor (gate socrático da IB-2): os itens foram lidos FORA da transação (billing.service) — a releitura
      // SOB o lock do pedido é a do D-FAT1, no começo da transação (`assertBillingInputsUnchanged`, travante): nunca uma
      // declaração de serviços que já não estão no pedido (a OS relê em freezeServiceOrderIss).
    }
    const serviceDraft = serviceItems.length > 0
      ? buildServiceBranch(serviceItems, { liability: params.serviceLiability, descriptionFormat: params.dpsDescriptionFormat, noteText: params.noteText || null })
      : null
    const ibscbs = serviceDraft
      ? await declareServiceIbscbs(conn, s, institutionId, {
          items: serviceItems.map(ci => ({ productId: ci.item.productId, field: `item.${ci.item.id}` })),
          competenceDate: params.dtEmission,
        })
      : null
    const issued = await issueInvoice(conn, s, institutionId, params.userId, {
      orderId: params.orderId, recipientEntityId: params.recipientEntityId,
      model: params.model, serie: params.serie, totalValue: params.totalValue,
      noteText: params.noteText || null,
      merchandise: agg ? {
        baseIcms: agg.baseIcms, icms: agg.icms, baseIcmsSt: agg.baseIcmsSt, icmsSt: agg.icmsSt,
        ipi: agg.ipi, totalValue: params.merchandiseTotalValue ?? params.totalValue, freight: agg.freight,
        expenses: agg.expenses, discount: agg.discount, quantity: agg.quantity,
      } : null,
      service: serviceDraft && ibscbs ? { ...serviceDraft, ibscbs } : null,
      dtEmission: params.dtEmission,
      // NFE.E1.P9 (D-NE307): no refaturamento, o número que o fisco registrou na vida anterior vai para a tabela de controle
      beforeNewLife: recordEndedLifeSequenceLine,
    })
    // NFE.E1.P11 (Q-P11-1): a devolução cancelada sem registro fiscal volta a aberta e REVIVE aqui — o cinto do NFE.E1.P9 que a
    // recusava saiu: o saldo devolvível já foi conferido acima, antes do renascimento e da cópia da vida anterior (`beforeNewLife`).
    const invoiceNumber = issued.invoiceNumber

    // financeiro (decisões 25/29 — 3º produtor das MESMAS tabelas)
    for (const p of parcels) {
      await conn.query(
        `INSERT INTO \`${s}\`.tb_financial
           (tb_institution_id, tb_order_id, terminal, parcel, dt_expiration,
            tb_payment_types_id, tag_value, created_at, updated_at, deleted)
         VALUES (?, ?, 0, ?, ?, ?, ?, NOW(), NOW(), 'N')
         ON DUPLICATE KEY UPDATE
           dt_expiration = VALUES(dt_expiration), tb_payment_types_id = VALUES(tb_payment_types_id),
           tag_value = VALUES(tag_value), deleted = 'N', updated_at = NOW()`,
        [institutionId, params.orderId, p.parcel, p.dueDate, p.paymentTypeId, p.amount]
      )
      await conn.query(
        `INSERT INTO \`${s}\`.tb_financial_bills
           (tb_institution_id, tb_order_id, terminal, parcel,
            tb_financial_plans_id, number, kind, situation, operation, stage,
            created_at, updated_at, deleted)
         VALUES (?, ?, 0, ?, 0, ?, ?, 'N', ?, 'N', NOW(), NOW(), 'N')
         ON DUPLICATE KEY UPDATE
           tb_financial_plans_id = 0, number = VALUES(number), kind = VALUES(kind),
           situation = 'N', operation = VALUES(operation), stage = 'N',
           deleted = 'N', updated_at = NOW()`,
        [institutionId, params.orderId, p.parcel,
         billNumberOf(params.orderId, invoiceNumber, p.parcel), params.financialKind,
         params.financialOperation]
      )
    }

    // devolução de mercadoria (Q3/Q4): o saldo já foi revalidado acima (antes da nota — NFE.E1.P11); agora a âncora (viva) e os elos
    // entram — na devolução reaberta os elos da vida morta RENASCEM por upsert (`persistReturn`)
    if (params.returnPlan) {
      await persistReturn(conn, schemaName, institutionId, params.orderId, params.returnPlan)
    }

    // comissão por item (Q1/Q2): lançamentos imutáveis na MESMA transação —
    // positivos (venda) ou negativos (devolução); id reservado UMA vez
    await insertCommissions(conn, schemaName, institutionId, params.commissions)

    // data LOCAL do faturamento — fato gerador dos automatismos e do cheque: a MESMA da emissão (D-IB64)
    const invoiceDate = params.dtEmission   // Q-TZ1

    // recebimento de CHEQUES (D8/D9 do cheque — Infra-IA/prompts/prompt_
    // cheque_rastreabilidade.md): nasce SÓ aqui, na transação da baixa —
    // diferente do contrato/boleto (mecanismos OPCIONAIS que nunca
    // bloqueiam), aqui o usuário JÁ digitou os dados do cheque; sem caixa
    // aberto a operação é RECUSADA (409), não silenciosamente ignorada —
    // não há outro jeito de o cheque nascer no sistema. Erro propaga e
    // derruba o faturamento (sem SAVEPOINT — decisão deliberada).
    for (const c of params.checks) {
      if (c.items.length === 0) continue
      await receiveChecksOnBilling(conn, schemaName, institutionId, params.userId, {
        orderId: params.orderId, parcel: c.parcel, dtPayment: invoiceDate,
        entityId: params.recipientEntityId, checks: c.items,
      })
    }

    // AUTOMATISMOS do nascimento do título — composição @shared/title-automation
    // (extraída na Onda 1 da fase Primeiro Cliente, 2026-09-13): baixa por
    // regra de recebimento + boleto automático, com a MESMA política nas duas
    // portas que faturam (venda aqui, ordem de serviço no módulo service-orders).
    // Nada aqui bloqueia a nota; a data do fato gerador é a data LOCAL de hoje.
    // Roda DEPOIS do cheque, na ordem canônica de locks da regra 3 do
    // PADROES §9 (título → cheque → baixa → extrato; boleto DEPOIS): as telas
    // de Cheques e de Boletos adquirem nessa ordem, e faturar em sentido
    // contrário abriria cruzamento de locks com elas (gate socrático, M1).
    // O resultado de negócio não muda: as parcelas são disjuntas por kind — a
    // auto-baixa recusa 'Q' e 'B' (KIND_FIXED), o boleto só emite em 'B' e o
    // cheque só nasce em 'Q'.
    const automation = await applyTitleAutomation(
      conn, schemaName, institutionId, params.userId, {
        orderId: params.orderId,
        dtPayment: invoiceDate,
        parcels: parcels.map(p => ({
          parcel: p.parcel, paymentTypeId: p.paymentTypeId, amount: p.amount,
        })),
      }, params.automationConfig)

    await conn.query(
      `UPDATE \`${s}\`.tb_order SET status = 'F', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0`,
      [params.orderId, institutionId]
    )

    await conn.commit()
    return {
      orderId: params.orderId, invoiceNumber, serie: params.serie,
      model: params.model, totalValue: params.totalValue,
      parcels: parcels.length,
      autoSettled: automation.autoSettled,
      bankSlipsIssued: automation.bankSlipsIssued,
      chargeableParcels: automation.chargeable,
      ibscbs: ibscbs ? ibscbsOutcomeOf(ibscbs) : null,
    }
  } catch (err) {
    // NFE.E1.P9 (gate adversarial, achado 1; molde F2AR4-ADV-04 do cancelamento): com a porta do revive o faturamento lê a voz do
    // fisco DENTRO da transação — a conexão pode ter MORRIDO (ECONNRESET/KILL, o 503 da voz na D-F130); o rollback que rejeita
    // não substitui o erro original e a conexão quebrada é DESCARTADA (nunca volta ao pool)
    try { await conn.rollback() } catch { broken = true }
    throw err
  } finally {
    if (broken) conn.destroy()
    else conn.release()
  }
}

/**
 * D-NE248 (Valdo, 2026-11-23): o CÁLCULO do faturamento é registrado por item, inteiro — todo campo que o motor devolve tem coluna.
 * Este mapa é a cerca: é tipado pelas chaves dos resultados do motor (`Record<keyof …>`), então campo ou tributo novo no motor
 * quebra a compilação até alguém dizer onde ele é gravado. `null` = decidido que NÃO tem coluna, com o motivo ao lado.
 */
export const TAX_CALC_RECORD = Object.freeze({
  tables: {
    icms: 'tb_order_item_icms', fcp: 'tb_order_item_icms_fcp', fcpSt: 'tb_order_item_icms_fcp', ipi: 'tb_order_item_ipi',
    pisCofins: 'tb_order_item_pis | tb_order_item_cofins', issqn: 'tb_order_item_issqn',
    ii: null,   // o faturamento NÃO entrega `ii` ao motor (sem cálculo, sem registro) — nasce com o passo da importação
  } satisfies Record<keyof ItemTaxCalcResult, string | null>,
  icms: {
    base: 'base_value', aliq: 'aliq', value: 'value', operationValue: 'operation_value', deferredValue: 'deferred_value',
    deferredAliq: 'deferred_aliq', baseSt: 'base_value_st', valueSt: 'value_st', creditAliq: 'cred_calc_aliq',
    creditValue: 'cred_expl_value',
  } satisfies Record<keyof IcmsCalcResult, string>,
  fcp: { base: 'vbcfcp', value: 'vfcp' } satisfies Record<keyof FcpCalcResult, string>,
  fcpSt: { base: 'vbcfcpst', value: 'vfcpst' } satisfies Record<keyof FcpCalcResult, string>,
  ipi: { base: 'base_value', aliq: 'aliq_value', value: 'tag_value' } satisfies Record<keyof IpiCalcResult, string>,
  pisCofins: {
    kind: null,   // não é valor: escolhe a tabela (P = tb_order_item_pis, C = tb_order_item_cofins)
    base: 'base_value', aliq: 'aliq_value', value: 'tag_value',
  } satisfies Record<keyof PisCofinsCalcResult, string | null>,
  issqn: {
    base: 'base_value', aliq: 'aliq_value', value: 'tag_value', withheldValue: 'withheld_value',
  } satisfies Record<keyof IssqnCalcResult, string>,
})

/** Grava o resultado do cálculo nas tabelas de imposto por item do baseline (o mapa campo → coluna é `TAX_CALC_RECORD`). */
async function persistItemTaxes(
  conn: PoolConnection, s: string, institutionId: number,
  orderId: number, ci: ComputedItem
): Promise<void> {
  const key = [orderId, ci.item.id, institutionId]
  const t = ci.taxes

  // IBS.E9.P3 (D-IB9, D-IB133): a classificação de IBS/CBS que o item declara. Mesma chave dos registros irmãos, sem `kind`.
  // IBS.E9.P4: a base (`vBC`) do regime regular mora aqui (um valor por item); NULL = o item não foi calculado no regular — e o
  // refaturamento de um item que deixou de ser calculado LIMPA o valor antigo.
  if (ci.ibscbsClassificationCode) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_ibscbs
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          classification_code, base_value, created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         classification_code = VALUES(classification_code), base_value = VALUES(base_value), deleted = 'N', updated_at = NOW()`,
      [...key, ci.ibscbsClassificationCode, ci.ibscbsRegular?.baseValue ?? null]
    )
  }

  // IBS.E9.P4 (D-IB143): o que o motor calculou por tributo no regime regular — uma linha por tributo (U, M, C), as alíquotas e o valor
  // CONGELADOS. Mesma chave dos irmãos mais `tax`, sem `kind`. A linha existe só quando o regular calculou o item.
  if (ci.ibscbsRegular) {
    for (const t of ci.ibscbsRegular.taxes) {
      await conn.query(
        `INSERT INTO \`${s}\`.tb_order_item_ibscbs_tax
           (tb_order_id, tb_order_item_id, tb_institution_id, terminal, tax,
            nominal_rate, reduction_rate, effective_rate, tax_value, created_at, updated_at, deleted)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
         ON DUPLICATE KEY UPDATE
           nominal_rate = VALUES(nominal_rate), reduction_rate = VALUES(reduction_rate), effective_rate = VALUES(effective_rate),
           tax_value = VALUES(tax_value), deleted = 'N', updated_at = NOW()`,
        [...key, t.tax, t.nominalRate, t.reductionRate, t.effectiveRate, t.taxValue]
      )
    }
  }

  // IBS.E9.P5: o que o item do Simples no DAS declara (D-IB138 a D-IB141). Os percentuais ficam COPIADOS do mês usado: a nota não
  // muda se o cadastro mudar depois. Mesma chave dos irmãos, sem `kind`; `classification_code` mora na tabela ao lado.
  if (ci.ibscbsSimples) {
    const d = ci.ibscbsSimples
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_ibscbs_simples
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          activity_code, competence, ibs_rate, cbs_rate, base_value, ibs_value, cbs_value, created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         activity_code = VALUES(activity_code), competence = VALUES(competence), ibs_rate = VALUES(ibs_rate),
         cbs_rate = VALUES(cbs_rate), base_value = VALUES(base_value), ibs_value = VALUES(ibs_value),
         cbs_value = VALUES(cbs_value), deleted = 'N', updated_at = NOW()`,
      [...key, d.activityCode, d.competence, d.ibsRate, d.cbsRate, d.baseValue, d.ibsValue, d.cbsValue]
    )
  }

  if (t.icms || ci.icmsExtras.cst) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_icms
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          cst, origem, determ_base, determ_base_st, discharge,
          aliq_rd_base, base_value, aliq, aliq_rd, value,
          aliq_rd_base_st, base_value_st, aliq_st, value_st, mva,
          cred_calc_aliq, cred_expl_value,
          freight_value, insurance_Value, expenses_value, tb_cfop_id,
          operation_value, deferred_aliq, deferred_value,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         cst = VALUES(cst), origem = VALUES(origem),
         determ_base = VALUES(determ_base), determ_base_st = VALUES(determ_base_st),
         discharge = VALUES(discharge), aliq_rd_base = VALUES(aliq_rd_base),
         base_value = VALUES(base_value), aliq = VALUES(aliq),
         aliq_rd = VALUES(aliq_rd), value = VALUES(value),
         aliq_rd_base_st = VALUES(aliq_rd_base_st), base_value_st = VALUES(base_value_st),
         aliq_st = VALUES(aliq_st), value_st = VALUES(value_st), mva = VALUES(mva),
         cred_calc_aliq = VALUES(cred_calc_aliq), cred_expl_value = VALUES(cred_expl_value),
         freight_value = VALUES(freight_value), expenses_value = VALUES(expenses_value),
         tb_cfop_id = VALUES(tb_cfop_id),
         operation_value = VALUES(operation_value), deferred_aliq = VALUES(deferred_aliq),
         deferred_value = VALUES(deferred_value), deleted = 'N', updated_at = NOW()`,
      [...key,
       ci.icmsExtras.cst, ci.icmsExtras.origin,
       ci.icmsExtras.modBc, ci.icmsExtras.modBcSt, ci.icmsExtras.dischargeId,
       ci.icmsExtras.baseReduction,
       t.icms?.base ?? 0, t.icms?.aliq ?? 0, ci.icmsExtras.aliqReduction,
       t.icms?.value ?? 0,
       ci.icmsExtras.stBaseReduction, t.icms?.baseSt ?? null,
       t.icms?.baseSt !== undefined ? ci.icmsExtras.stAliq : null,
       t.icms?.valueSt ?? null, ci.icmsExtras.mvaPct,
       t.icms?.creditAliq ?? null, t.icms?.creditValue ?? null,
       ci.freightShare, ci.expensesShare, ci.link.cfopId,
       // D-NE248 (migration 082): o que o motor calculou e antes era descartado — NULL = o motor não calculou (nunca zero)
       t.icms?.operationValue ?? null, t.icms?.deferredAliq ?? null, t.icms?.deferredValue ?? null]
    )
  }

  if (t.fcp || t.fcpSt) {
    // tabela sem PK (baseline) — limpa antes para o refaturamento não duplicar
    await conn.query(
      `DELETE FROM \`${s}\`.tb_order_item_icms_fcp
        WHERE tb_order_id = ? AND tb_order_item_id = ? AND tb_institution_id = ?
          AND terminal = 0`,
      key
    )
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_icms_fcp
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          vbcfcp, pfcp, vfcp, vbcfcpst, pfcpst, vfcpst,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')`,
      [...key,
       t.fcp?.base ?? null, t.fcp ? percentOf(t.fcp.value, t.fcp.base) : null, t.fcp?.value ?? null,
       t.fcpSt?.base ?? null, t.fcpSt ? percentOf(t.fcpSt.value, t.fcpSt.base) : null, t.fcpSt?.value ?? null]
    )
  }

  if (t.ipi) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_ipi
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          cst, class_frame_code, base_value, aliq_value, tag_value,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, '999', ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         cst = VALUES(cst), base_value = VALUES(base_value),
         aliq_value = VALUES(aliq_value), tag_value = VALUES(tag_value), deleted = 'N', updated_at = NOW()`,
      [...key, ci.ipiCst, t.ipi.base, t.ipi.aliq, t.ipi.value]   // D-NE248 (082): o VALOR do IPI passa a ser registrado
    )
  }

  if (t.ii) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_ii
         (tb_institution_id, tb_order_id, terminal, tb_order_item_id,
          base_value, customs_expense, tag_value, iof_value,
          created_at, updated_at, deleted)
       VALUES (?, ?, 0, ?, ?, 0, ?, 0, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         base_value = VALUES(base_value), tag_value = VALUES(tag_value),
         deleted = 'N', updated_at = NOW()`,
      [institutionId, orderId, ci.item.id, t.ii.base, t.ii.iiValue]
    )
  }

  for (const pc of t.pisCofins ?? []) {
    const table = pc.kind === 'P' ? 'tb_order_item_pis' : 'tb_order_item_cofins'
    await conn.query(
      `INSERT INTO \`${s}\`.${table}
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          cst, base_value, aliq_value, tag_value,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         cst = VALUES(cst), base_value = VALUES(base_value),
         aliq_value = VALUES(aliq_value), tag_value = VALUES(tag_value),
         deleted = 'N', updated_at = NOW()`,
      [...key, pc.kind === 'P' ? ci.pisCst : ci.cofinsCst, pc.base, pc.aliq, pc.value]
    )
  }

  if (t.issqn) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_order_item_issqn
         (tb_order_id, tb_order_item_id, tb_institution_id, terminal,
          base_value, aliq_value, tag_value, listservice, tax_code, withheld_value,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         base_value = VALUES(base_value), aliq_value = VALUES(aliq_value),
         tag_value = VALUES(tag_value), listservice = VALUES(listservice),
         tax_code = VALUES(tax_code), withheld_value = VALUES(withheld_value), deleted = 'N', updated_at = NOW()`,
      [...key, t.issqn.base, t.issqn.aliq, t.issqn.value,
       ci.issqnExtras?.serviceListId ?? null, ci.issqnExtras?.municipalCode ?? null,
       t.issqn.withheldValue]   // D-NE248 (082): o ISS retido calculado passa a ser registrado
    )
  }
}

/**
 * Ramo de SERVIÇO congelado (Onda 3 — migration 058): um DPS declara UM serviço
 * (D-N2), então os itens de serviço da nota têm que partilhar o MESMO código
 * nacional (e, por construção, a mesma regra: subitem/cidade/alíquota/municipal).
 * Divergência = 422 INVOICE_SERVICE_MULTI_CODE — fature em ordens separadas.
 * Retenção: qualquer item com ISS retido marca o ramo (fonte = tomador, D-N8).
 */
export interface ServiceBranchOptions {
  /** D-N20: tribISSQN pela exigibilidade do EMITENTE; ausente = '1' tributável. */
  liability?: IssLiability
  /** LOW-9: 'I' itens (qtd x nome) · 'O' observação da nota · 'A' ambos. */
  descriptionFormat?: 'I' | 'O' | 'A'
  noteText?: string | null
}

/** xDescServ conforme a config (LOW-9); observação vazia cai nos itens para o DPS nunca sair sem descrição. */
export function serviceDescription(items: string, noteText: string | null | undefined, format: 'I' | 'O' | 'A' = 'I'): string | null {
  const note = (noteText ?? '').trim()
  const text = format === 'O' ? (note || items) : format === 'A' ? [items, note].filter(Boolean).join('\n') : items
  return text.slice(0, 2000) || null
}

export function buildServiceBranch(serviceItems: ComputedItem[], opts: ServiceBranchOptions = {}): InvoiceServiceDraft {
  const r2 = (n: number) => Math.round(n * 100) / 100
  const codes = new Set(serviceItems.map(ci => ci.issqnExtras?.nationalCode ?? ''))
  if (codes.size > 1) {
    throw new HttpError(422, 'Nota de serviço com mais de um código de tributação nacional — um DPS declara UM serviço; fature em ordens separadas',
      serviceItems.map(ci => ({ field: `item.${ci.item.id}`, message: `Código nacional ${ci.issqnExtras?.nationalCode ?? '—'}` })),
      'INVOICE_SERVICE_MULTI_CODE')
  }
  const first = serviceItems[0].issqnExtras
  if (!first || !first.nationalCode) {
    throw new HttpError(422, 'Regra de ISS sem código de tributação nacional — escolha o desdobro do Anexo B na regra',
      [{ field: `item.${serviceItems[0].item.id}`, message: 'Regra sem código nacional' }], 'SERVICE_RULE_NATIONAL_CODE_REQUIRED')
  }
  const baseIss = r2(serviceItems.reduce((sum, ci) => sum + (ci.taxes.issqn?.base ?? 0), 0))
  const issValue = r2(serviceItems.reduce((sum, ci) => sum + (ci.taxes.issqn?.value ?? 0), 0))
  const withheld = serviceItems.some(ci => (ci.taxes.issqn?.withheldValue ?? 0) > 0)
  const itemsText = serviceItems
    .map(ci => `${ci.item.quantity > 1 ? ci.item.quantity + ' x ' : ''}${(ci.item.productDescription ?? `Serviço ${ci.item.productId}`).trim()}`)
    .join('; ')
  const description = serviceDescription(itemsText, opts.noteText, opts.descriptionFormat ?? 'I')
  return {
    totalValue: r2(serviceItems.reduce((sum, ci) => sum + ci.merchandiseValue, 0)),
    serviceListId: first.serviceListId, nationalCode: first.nationalCode,
    municipalCode: first.municipalCode, cityId: first.cityId,
    baseIss, aliqIss: first.aliq, issValue, issWithheld: withheld ? 'S' : 'N', liability: opts.liability ?? '1',
    description,
  }
}

function percentOf(value: number, base: number): number {
  if (base === 0) return 0
  return Math.round((value / base) * 1000000) / 10000
}

function aggregateForMerchandise(items: ComputedItem[]) {
  const agg = {
    baseIcms: 0, icms: 0, baseIcmsSt: 0, icmsSt: 0, ipi: 0,
    freight: 0, expenses: 0, discount: 0, quantity: 0,
  }
  for (const ci of items) {
    agg.baseIcms += ci.taxes.icms?.base ?? 0
    agg.icms += ci.taxes.icms?.value ?? 0
    agg.baseIcmsSt += ci.taxes.icms?.baseSt ?? 0
    agg.icmsSt += ci.taxes.icms?.valueSt ?? 0
    agg.ipi += ci.taxes.ipi?.value ?? 0
    agg.freight += ci.freightShare
    agg.expenses += ci.expensesShare
    agg.discount += ci.item.discountValue
    agg.quantity += ci.item.quantity
  }
  for (const k of Object.keys(agg) as (keyof typeof agg)[]) {
    agg[k] = Math.round(agg[k] * 100) / 100
  }
  return agg
}
