import { isAuthorized, isFiscalRecord, serviceAuthorityIbscbsOf } from 'fiscal-api/reading'
import type { ServiceTransmissionView, ReadQueryable } from 'fiscal-api/reading'
import { readServiceAuthorityOfLife } from '@shared/fiscal-voice'
import { assertSchema } from '@shared/db/schema'
import {
  ServiceTitleCheckVerdict, ServiceAuthorityValues, ServiceTitleCheckError, centsOfCanonical, textOfCents, serviceTitleCheckVerdict,
} from './verdict'

/**
 * A CONFERÊNCIA NA LEITURA (setes-api:IBS.E9.P2, mudança 4; D-IB148, D-IB151 a D-IB154): o veredito da nota, calculado a cada leitura
 * (nunca gravado), com o que o ERP e o fisco têm agora e o ato do usuário sobre a tentativa conferida.
 *
 * - **A nota**: só a que tem o ramo de serviço (`tb_invoice_service`), inclusive o pedido com mercadoria e serviço (D-IB151). Sem o
 *   ramo, não há conferência (`null`).
 * - **O fisco**: os valores da tentativa VIGENTE, pela porta `@shared/fiscal-voice` e pelo seletor do núcleo. Vigente que não está
 *   autorizada (predicado `isAuthorized` do núcleo), ou sem linha na view, dá "não conferido" (D-IB152).
 * - **O ERP**: o líquido que o ERP mandou para a DPS (D-IB153). A DPS que a nfse-api monta leva `vServ` = `total_value` do ramo, sem
 *   desconto nem retenção federal, e marca só o ISS retido (`tpRetISSQN` 2 quando `iss_withheld` = 'S' — nfse-api
 *   `src/facts/service-facts.ts:390-395`, 7f0d355). Pela RF-PRC-09 o fisco tira o ISS retido do `vLiq`; o líquido do ERP é então
 *   `total_value − iss_value` com o ISS retido, e `total_value` sem ele.
 * - **Os complementos**: os títulos complementares já gerados NA VIDA da nota (D-IB150). O cancelamento apaga as parcelas e encerra a
 *   vida; na vida nova não há complemento.
 * - **O regime**: só é lido quando a diferença daria `diverge-maior` (rede de segurança da D-IB154, A-8): quem chama dá a leitura.
 * - **A pendência**: `diverge-menor` é sempre pendência (sem ato); `diverge-maior` é pendência até o ato da tentativa conferida.
 */

export type ServiceTitleCheckActKind = 'acknowledged' | 'complement'

export interface ServiceTitleCheckAct {
  kind: ServiceTitleCheckActKind
  userId: number
  /** UTC do banco, 'YYYY-MM-DD HH:MM:SS' (quem responde passa à hora do estabelecimento). */
  createdAt: string | null
  /** A parcela gerada pelo complemento; `null` na ciência. */
  complementParcel: number | null
}

export interface ServiceTitleCheckView {
  /** A tentativa conferida: a vigente da vida; `null` sem vigente. */
  attempt: number | null
  verdict: ServiceTitleCheckVerdict
  /** `vTotNF − (líquido + complementos)`, com sinal; `null` sem os valores do fisco. */
  difference: string | null
  authority: ServiceAuthorityValues | null
  erpNetValue: string
  complementsValue: string
  /** O ato do usuário sobre a tentativa conferida, ou `null`. */
  act: ServiceTitleCheckAct | null
  /** Pendência visível (D-IB12): `diverge-menor`, ou `diverge-maior` sem o ato da tentativa. */
  pending: boolean
}

export interface ServiceTitleCheckInputs {
  schemaName: string
  institutionId: number
  orderId: number
  lifeEvent: number
  /** A tentativa vigente da NFS-e na vida (`readInvoiceFiscal`). */
  current: ServiceTransmissionView | null
  /** O Simples com IBS/CBS no DAS vale na data da nota (A-8) — só chamada para o `diverge-maior`. */
  simplesDasActive: () => Promise<boolean>
}

const ACT_KINDS: readonly string[] = ['acknowledged', 'complement']

/** O líquido que o ERP mandou para a DPS (D-IB153), em texto canônico; `null` = a nota não tem o ramo de serviço. */
export async function erpServiceNetValue(
  q: ReadQueryable, schemaName: string, institutionId: number, orderId: number,
): Promise<string | null> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT CAST(total_value AS CHAR) AS totalValue, CAST(iss_value AS CHAR) AS issValue, iss_withheld AS issWithheld
       FROM \`${s}\`.tb_invoice_service
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
    [orderId, institutionId]) as [any[], unknown]
  const r = rows[0]
  if (!r) return null
  const total = centsOfCanonical('tb_invoice_service.total_value', r.totalValue)
  if (r.issWithheld !== 'S') return textOfCents(total)
  const net = total - centsOfCanonical('tb_invoice_service.iss_value', r.issValue)
  if (net < 0n) throw new ServiceTitleCheckError('tb_invoice_service (total − ISS retido)', textOfCents(net))
  return textOfCents(net)
}

/** A soma dos complementos já gerados na VIDA da nota (D-IB150), em texto canônico ('0.00' sem complemento). */
export async function complementsOfLife(
  q: ReadQueryable, schemaName: string, institutionId: number, orderId: number, lifeEvent: number,
): Promise<string> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT CAST(CAST(COALESCE(SUM(difference_value), 0) AS DECIMAL(17,2)) AS CHAR) AS total
       FROM \`${s}\`.tb_invoice_title_check_act
      WHERE tb_institution_id = ? AND tb_invoice_id = ? AND terminal = 0 AND life_event = ?
        AND act_kind = 'complement' AND deleted = 'N'`,
    [institutionId, orderId, lifeEvent]) as [any[], unknown]
  const total = rows[0]?.total ?? '0.00'
  centsOfCanonical('tb_invoice_title_check_act.difference_value (soma)', total)   // falha alto fora do formato
  return total
}

/** O ato sobre UMA tentativa (no máximo um — a chave da tabela), ou `null`. */
export async function actOfAttempt(
  q: ReadQueryable, schemaName: string, institutionId: number, orderId: number, attempt: number,
): Promise<ServiceTitleCheckAct | null> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT act_kind AS kind, tb_user_id AS userId, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS createdAt,
            complement_parcel AS complementParcel
       FROM \`${s}\`.tb_invoice_title_check_act
      WHERE tb_institution_id = ? AND tb_invoice_id = ? AND terminal = 0 AND attempt = ? AND deleted = 'N'`,
    [institutionId, orderId, attempt]) as [any[], unknown]
  const r = rows[0]
  if (!r) return null
  if (!ACT_KINDS.includes(r.kind)) throw new ServiceTitleCheckError('tb_invoice_title_check_act.act_kind', r.kind)
  return {
    kind: r.kind, userId: Number(r.userId), createdAt: r.createdAt ?? null,
    complementParcel: r.complementParcel == null ? null : Number(r.complementParcel),
  }
}

/** Os valores do fisco da vigente — `null` sem vigente autorizada ou sem a linha dela (D-IB152). */
export async function authorityOfCurrent(
  q: ReadQueryable, institutionId: number, orderId: number, lifeEvent: number, current: ServiceTransmissionView | null,
): Promise<ServiceAuthorityValues | null> {
  // gate adversarial (HIGH): só o REGISTRO fiscal em produção conta (`isFiscalRecord`, D-NE56; Q-CA5: homologação não tem valor
  // jurídico) — o filtro de ambiente é de quem consome (cabeçalho do seletor do núcleo), como no cancelamento e na dispensa
  if (!current || !isAuthorized(current) || !isFiscalRecord(current)) return null
  const rows = await readServiceAuthorityOfLife(q, institutionId, orderId, lifeEvent)
  const found = serviceAuthorityIbscbsOf(current, rows)
  return found
    ? { totalInvoiceValue: found.totalInvoiceValue, ibsTotalValue: found.ibsTotalValue, cbsValue: found.cbsValue }
    : null
}

/** A conferência da nota, ou `null` sem o ramo de serviço. Leitura sem trava. */
export async function readServiceTitleCheck(q: ReadQueryable, inputs: ServiceTitleCheckInputs): Promise<ServiceTitleCheckView | null> {
  const { schemaName, institutionId, orderId, lifeEvent, current } = inputs
  const erpNetValue = await erpServiceNetValue(q, schemaName, institutionId, orderId)
  if (erpNetValue === null) return null
  const authority = await authorityOfCurrent(q, institutionId, orderId, lifeEvent, current)
  const complementsValue = await complementsOfLife(q, schemaName, institutionId, orderId, lifeEvent)
  let result = serviceTitleCheckVerdict({ authority, erpNetValue, complementsValue, simplesDasActive: false })
  if (result.verdict === 'diverge-maior' && await inputs.simplesDasActive()) {
    result = serviceTitleCheckVerdict({ authority, erpNetValue, complementsValue, simplesDasActive: true })
  }
  const attempt = current?.attempt ?? null
  const act = attempt === null ? null : await actOfAttempt(q, schemaName, institutionId, orderId, attempt)
  const pending = result.verdict === 'diverge-menor' || (result.verdict === 'diverge-maior' && act === null)
  return { attempt, verdict: result.verdict, difference: result.difference, authority, erpNetValue, complementsValue, act, pending }
}
