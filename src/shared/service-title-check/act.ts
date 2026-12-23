import type { PoolConnection } from 'mysql2/promise'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { assertSchema } from '@shared/db/schema'
import { billNumberOf } from '@shared/bill-number'
import { lockInvoice, readInvoiceFiscal } from '@shared/invoice'
import { readServiceTitleCheck, ServiceTitleCheckActKind } from './conference'

/**
 * O ATO da conferência dos títulos da NFS-e (setes-api:IBS.E9.P2, mudança 5; D-IB12, D-IB148 a D-IB150, P-IBS-24).
 *
 * - **Quando**: só no `diverge-maior` da tentativa que o usuário viu (`attempt`), uma vez por tentativa. O `diverge-menor` não tem ato:
 *   fecha com o cancelamento ou o refaturamento (D-IB148). Uma tentativa nova reabre a conferência (o ato é da tentativa).
 * - **Ciência** (`acknowledged`): só registra; nenhum título muda nem nasce (D-IB12).
 * - **Complemento** (`complement`): só com a opção `B` da empresa (`billing`/`service_total_divergence`, D-IB149). Nasce a parcela
 *   nova do MESMO pedido, depois da última viva (D-IB150), com a diferença, o vencimento do ato e a forma de pagamento e o kind da
 *   última parcela viva (P-IBS-24; A-4: o kind que a nota gravou, nunca um fixo). Em aberto: sem baixa nem boleto automáticos. Sai
 *   com o cancelamento da nota, como as outras (`invoice-cancel.ts`). O ato fica (histórico da tentativa).
 * - **Ordem**: a opção e o regime chegam lidos ANTES da transação (`getConfigContentFor` nunca com transação aberta); a trava da nota
 *   é o 1º comando (D-F121); a conferência é recalculada sob a trava. Só INSERT na tabela do ato (A-5, cerca própria).
 */

/** A opção da empresa que liga o título complementar (seed 88: `A=Só avisar;B=Permitir título complementar`, padrão `A`). */
export const SERVICE_TOTAL_DIVERGENCE_COMPLEMENT = 'B'

export interface ServiceTitleCheckActInput {
  orderId: number
  /** A tentativa que o usuário viu na conferência. */
  attempt: number
  kind: ServiceTitleCheckActKind
  /** Vencimento do título complementar ('YYYY-MM-DD'); obrigatório no complemento. */
  dueDate?: string | null
}

export interface ServiceTitleCheckActContext {
  /** O conteúdo da opção `billing`/`service_total_divergence` (null = padrão, `A`). */
  option: string | null
  /** O Simples com IBS/CBS no DAS vale na data da nota (A-8). */
  simplesDasActive: boolean
}

export interface ServiceTitleCheckActResult {
  orderId: number
  attempt: number
  kind: ServiceTitleCheckActKind
  /** A diferença do ato (`vTotNF − (líquido + complementos)`), em texto. */
  difference: string
  /** A parcela gerada pelo complemento; `null` na ciência. */
  complementParcel: number | null
  /** UTC do banco ('YYYY-MM-DD HH:MM:SS'). */
  createdAt: string | null
}

const notApplicable = (msg: string) => new HttpError(422, msg, undefined, ErrorCodes.SERVICE_TITLE_CHECK_NOT_APPLICABLE)

export async function recordServiceTitleCheckAct(
  conn: PoolConnection, schemaName: string, institutionId: number, userId: number,
  input: ServiceTitleCheckActInput, ctx: ServiceTitleCheckActContext,
): Promise<ServiceTitleCheckActResult> {
  const s = assertSchema(schemaName)
  if (input.kind === 'complement' && (ctx.option ?? 'A') !== SERVICE_TOTAL_DIVERGENCE_COMPLEMENT) {
    throw new HttpError(422, 'O título complementar está desligado na configuração da empresa (só avisar)',
      undefined, ErrorCodes.SERVICE_TITLE_COMPLEMENT_DISABLED)
  }
  if (input.kind === 'complement' && !input.dueDate) {
    throw new HttpError(400, 'Vencimento do título complementar é obrigatório', [{ field: 'dueDate', message: 'Obrigatório' }],
      ErrorCodes.VALIDATION_FAILED)
  }
  const invoice = await lockInvoice(conn, s, institutionId, input.orderId)   // 404 INVOICE_NOT_FOUND; a trava é o 1º comando
  if (invoice.lifeEvent == null) throw notApplicable(`Nota ${invoice.number ?? input.orderId} sem vida no ERP web — não há conferência`)
  if (invoice.lastKind === 'C') throw notApplicable(`Nota ${invoice.number ?? input.orderId} está cancelada — não há conferência`)
  const { current } = await readInvoiceFiscal(conn, institutionId, input.orderId, invoice.lifeEvent)
  const check = await readServiceTitleCheck(conn, {
    schemaName, institutionId, orderId: input.orderId, lifeEvent: invoice.lifeEvent, current,
    simplesDasActive: async () => ctx.simplesDasActive,
  })
  if (!check) throw notApplicable(`Nota ${invoice.number ?? input.orderId} sem o ramo de serviço — não há conferência`)
  if (check.attempt === null) throw notApplicable(`Nota ${invoice.number ?? input.orderId} sem tentativa da NFS-e — não há conferência`)
  if (check.attempt !== input.attempt) {
    throw new HttpError(409, 'A conferência mudou desde que foi lida (outra tentativa da NFS-e) — leia de novo',
      undefined, ErrorCodes.SERVICE_TITLE_CHECK_CHANGED)
  }
  if (check.act) {
    throw new HttpError(409, 'Esta tentativa da NFS-e já tem o ato da conferência', undefined, ErrorCodes.SERVICE_TITLE_ACT_EXISTS)
  }
  if (check.verdict !== 'diverge-maior' || check.authority === null || check.difference === null) {
    throw new HttpError(422, `O ato só vale quando o fisco cobrou mais que o ERP (a conferência diz ${check.verdict})`,
      undefined, ErrorCodes.SERVICE_TITLE_ACT_NOT_ALLOWED)
  }

  let complementParcel: number | null = null
  if (input.kind === 'complement') {
    // gate adversarial (MEDIUM): a última parcela viva sai do FINANCEIRO sozinho, travada (pedido → título, como o cancelamento) —
    // nunca pelo JOIN com o título, que esconderia uma parcela viva sem título e poria o n+1 em cima dela
    const [lastFin] = await conn.query<any[]>(
      `SELECT parcel, tb_payment_types_id AS paymentTypeId
         FROM \`${s}\`.tb_financial
        WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND deleted = 'N'
        ORDER BY parcel DESC LIMIT 1 FOR UPDATE`,
      [institutionId, input.orderId])
    const noParcel = () => new HttpError(422,
      'O pedido não tem parcela viva de onde tirar a forma de pagamento do título complementar',
      undefined, ErrorCodes.SERVICE_TITLE_COMPLEMENT_NO_PARCEL)
    if (!lastFin[0]) throw noParcel()
    const lastParcel = Number(lastFin[0].parcel)
    complementParcel = lastParcel + 1
    const [bills] = await conn.query<any[]>(
      `SELECT parcel, kind, operation, deleted
         FROM \`${s}\`.tb_financial_bills
        WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND parcel IN (?, ?) FOR UPDATE`,
      [institutionId, input.orderId, lastParcel, complementParcel])
    const lastBill = bills.find(b => Number(b.parcel) === lastParcel && b.deleted === 'N')
    if (!lastBill) throw noParcel()
    // D-IB12 / §7: o upsert só REVIVE linha morta; um título vivo no n+1 (sem financeiro vivo) nunca é sobrescrito
    if (bills.some(b => Number(b.parcel) === complementParcel && b.deleted === 'N')) {
      throw new HttpError(409, `A parcela ${complementParcel} do pedido já tem título vivo — o complemento não o sobrescreve`,
        undefined, ErrorCodes.SERVICE_TITLE_COMPLEMENT_PARCEL_TAKEN)
    }
    const last = [{ paymentTypeId: lastFin[0].paymentTypeId, kind: lastBill.kind, operation: lastBill.operation }]
    // a linha morta da mesma parcela (de uma vida anterior com mais parcelas) REVIVE com os valores do complemento, no molde do faturamento
    await conn.query(
      `INSERT INTO \`${s}\`.tb_financial
         (tb_institution_id, tb_order_id, terminal, parcel, dt_expiration,
          tb_payment_types_id, tag_value, created_at, updated_at, deleted)
       VALUES (?, ?, 0, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         dt_expiration = VALUES(dt_expiration), tb_payment_types_id = VALUES(tb_payment_types_id),
         tag_value = VALUES(tag_value), deleted = 'N', updated_at = NOW()`,
      [institutionId, input.orderId, complementParcel, input.dueDate, last[0].paymentTypeId, check.difference])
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
      [institutionId, input.orderId, complementParcel, billNumberOf(input.orderId, invoice.number, complementParcel),
       last[0].kind, last[0].operation])
  }

  await conn.query(
    `INSERT INTO \`${s}\`.tb_invoice_title_check_act
       (tb_institution_id, tb_invoice_id, terminal, attempt, life_event, act_kind,
        total_invoice_value, ibs_total_value, cbs_value, erp_net_value, complements_value, difference_value,
        complement_parcel, tb_user_id, created_at, updated_at, deleted)
     VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')`,
    [institutionId, input.orderId, check.attempt, invoice.lifeEvent, input.kind,
     check.authority.totalInvoiceValue, check.authority.ibsTotalValue, check.authority.cbsValue,
     check.erpNetValue, check.complementsValue, check.difference, complementParcel, userId])
  const [now] = await conn.query<any[]>(`SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS createdAt`)
  return {
    orderId: input.orderId, attempt: check.attempt, kind: input.kind, difference: check.difference, complementParcel,
    createdAt: now[0]?.createdAt ?? null,
  }
}
