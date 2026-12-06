import { todayFor } from '@shared/time-zone'
import { PoolConnection } from 'mysql2/promise'
import { HttpError, FieldError } from '@shared/errors/http-error'
import { assertSchema } from '@shared/db/schema'
import { findOpenCashierIdTx } from '@shared/financial-settlement'
import {
  cancelBankSlip, LAST_EVENT_KIND_SQL as LAST_SLIP_EVENT_KIND_SQL,
  stateFromLastEvent as slipStateFromLastEvent,
} from '@shared/bank-slip'
import { reverseCheckEvent, isCheckEventCurrent } from '@shared/check'
import { insertCommissions, getCommissionBalanceByItem, CommissionEntryInput } from '@shared/commission'
import { findServiceOrderForReopen, reopenServiceOrder, releaseServiceOrderCompetences } from '@shared/service-order'
import { lockInvoice, insertInvoiceEvent, LockedInvoice, InvoiceLifeSequencePort } from './invoice'
import { readInvoiceFiscal, fiscalCancelBarriers, invoiceFiscalRecord, BranchCancelBarrier } from './invoice-fiscal-effect'

/**
 * COMPOSIÇÃO "desfazer o faturamento" (prompt_cancelamento_nota.md D1–D17 +
 * parecer setes-conceito, 2026-09-08). Não reimplementa nenhuma reversão:
 * boleto (`cancelBankSlip`), cheque (`reverseCheckEvent` — que já reverte a
 * baixa do R via `reverseOnePayment`), comissão (`insertCommissions` com o
 * saldo vivo NEGATIVO — R4) e as peças de dados da nota.
 *
 * Três tempos sob a transação do CHAMADOR (o módulo envolve com
 * `withDeadlockRetry`):
 *   1. TRAVAR   pedido + nota FOR UPDATE; exige último evento E
 *   2. PLANEJAR `CancelPlan` (só leitura, com os locks): o que BLOQUEIA
 *      (D2 título baixado · D9 boleto liquidado · D8 cheque que avançou ·
 *      D10 devolução vigente) × o que vai ser desfeito; qualquer bloqueio →
 *      409 INVOICE_CANCEL_BLOCKED com `fields[]` tipado (um código só —
 *      Q-P4; a tela mostra "resolva isto antes")
 *   3. EXECUTAR  D16 como invariante ÚNICO (touchesCash → caixa aberto),
 *      depois as peças, soft-delete do financeiro aberto (D6), evento C
 *      (motivo, origem = E) e o destino da nota pelo REGISTRO FISCAL (D3/D4):
 *        - pendente (sem registro fiscal — F2a, §22.2): snapshots e ramos soft-deletados,
 *          nota `deleted='S'` (número liberado), pedido volta a 'A' (D5), OS reabre;
 *        - com registro fiscal: nota, ramos e snapshots FICAM (é o documento),
 *          pedido vira 'C' (cancelado, nunca refaturável), OS libera a competência.
 *
 * A nota de DEVOLUÇÃO (NFE.E1.P11) segue o MESMO caminho e a mesma barreira da NF-e (D-NE270); os elos por item NÃO são
 * tocados — o saldo devolvível da venda de origem volta pela leitura da D-A36 (`CURRENT_RETURN_SQL`: o evento C tira a
 * devolução da conta).
 *
 * Fora daqui: estorno de título baixado (settlements — D2), ramo SEFAZ (fase de transmissão), estoque (D11),
 * privilégio/HTTP (módulo billing — o CANCELAR da devolução é o de `order-returns`). O vínculo tb_order_item_tax_rule é do
 * PEDIDO e NÃO se toca (parecer §3).
 */

export type CancelBlockField = 'title' | 'bankSlip' | 'check' | 'return' | 'serviceOrder' | 'fiscal'

/** D-G9: título de OUTRO pedido que estava no boleto agrupado cancelado — fica independente. */
export interface ReleasedTitle {
  bankSlipId: number
  orderId: number
  parcel: number
}

export interface CancelBlock extends FieldError {
  field: CancelBlockField
  message: string
  /** Referência legível (título "pedido/parcela", nº do cheque, id do boleto/devolução). */
  ref: string
  /**
   * D-F141 (= Q-F149 (a), Valdo 2026-10-13): só no bloco `fiscal` — a barreira TIPADA (o `FiscalCancelBarrier` serializado) para a tela
   * escolher a AÇÃO (cancelar a NFS-e no fisco · aguardar · consultar · reconferir) sem interpretar a mensagem nem recriar o plano em Dart.
   * Aditivo: vai também no `fields[]` do 409 `INVOICE_CANCEL_BLOCKED`.
   */
  barrier?: FiscalBarrierView
}

/**
 * A barreira fiscal como DADO (D-F141): o tipo, o motivo do veredito da reconferência (só em `reconfirm`) e a tentativa.
 * NFE.E1.P4.T1 (aditivo): `unanswered` = a NF-e sem resposta conclusiva do fisco (D-NE270); `branch` diz de qual documento é o
 * bloqueio — vem só no da NF-e ('merchandise'); AUSENTE = NFS-e (o bloco de serviço não muda).
 */
export interface FiscalBarrierView {
  kind:    'authorized' | 'in-flight' | 'cancel-in-flight' | 'reconfirm' | 'unanswered'
  reason?: string
  attempt: number | null
  branch?: 'merchandise'
}

export interface CancelPlan {
  orderId: number
  invoice: LockedInvoice
  blocks: CancelBlock[]
  bankSlipsToCancel: number[]
  /** D-G9: títulos vizinhos liberados pelo cancelamento de boleto agrupado. */
  releasedTitles: ReleasedTitle[]
  /** Q-G3: pedido é ordem de serviço → reabre (trava D5) na execução. */
  serviceOrder: { openLock: string } | null
  /** Um por GRUPO de recebimento (settled_code): `reverseCheckEvent` reverte os irmãos junto. */
  checksToReverse: { checkId: number; event: number; number: string }[]
  commissionEntries: CommissionEntryInput[]
  /** D16: alguma linha de caixa vai ser gravada (hoje: todo R de cheque nasce na conta 0). */
  touchesCash: boolean
  /**
   * D3/D4: a nota tem REGISTRO FISCAL (`isFiscalRecord` da vigente — fato da view, D-NE56). true → a nota fica
   * viva com o evento C (número, ramos e snapshots mantidos) e o pedido vira 'C'; false →
   * nota pendente: soft-delete, número liberado, pedido volta a 'A'.
   */
  fiscalRecord: boolean
}

export interface CancelInvoiceInput {
  orderId: number
  reason: string
}

export interface CancelInvoiceResult {
  orderId: number
  invoiceNumber: string | null
  event: number
  checksReversed: number[]
  bankSlipsCancelled: number[]
  releasedTitles: ReleasedTitle[]
  commissionsCompensated: number
}

/** Tabelas de SNAPSHOT fiscal por item (derivadas — soft-delete no cancelamento). */
const ITEM_SNAPSHOT_TABLES = [
  'tb_order_item_icms', 'tb_order_item_icms_fcp', 'tb_order_item_ipi', 'tb_order_item_ii',
  'tb_order_item_pis', 'tb_order_item_cofins', 'tb_order_item_issqn',
  'tb_order_item_ibscbs',   // IBS.E9.P3: a classificação de IBS/CBS que o item declara
  'tb_order_item_ibscbs_simples',   // IBS.E9.P5: atividade, percentual e valores do Simples no DAS que o item declara
  'tb_order_item_ibscbs_tax',   // IBS.E9.P4: os valores por tributo do regime regular (uma linha por tributo; a base fica em tb_order_item_ibscbs)
] as const

export async function buildCancelPlan(
  conn: PoolConnection, s: string, institutionId: number, orderId: number
): Promise<CancelPlan> {
  // 1. travar o pedido (status derivado: só 'F' tem nota viva)
  const [ord] = await conn.query<any[]>(
    `SELECT status FROM \`${s}\`.tb_order
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N' FOR UPDATE`,
    [orderId, institutionId]
  )
  if (!ord[0]) throw new HttpError(404, `Pedido ${orderId} não encontrado`, undefined, 'ORDER_NOT_FOUND')
  if (String(ord[0].status) !== 'F') {
    throw new HttpError(409, `Pedido ${orderId} não está faturado`, undefined, 'INVOICE_NOT_CANCELLABLE')
  }
  const invoice = await lockInvoice(conn, s, institutionId, orderId)
  if (invoice.lastKind == null) {
    // Q-P1: nota sem história = produzida fora da web (sync) — o cancelamento
    // não chegaria ao Firebird; cancela-se na origem.
    throw new HttpError(409, 'Nota sem evento de emissão na web (sincronizada) — cancele na origem',
      undefined, 'INVOICE_NOT_CANCELLABLE')
  }
  if (invoice.lastKind !== 'E') {
    throw new HttpError(409, `Nota ${invoice.number ?? orderId} já cancelada`, undefined, 'INVOICE_NOT_CANCELLABLE')
  }
  // Q-A2 (Valdo 2026-09-09): cinto do `status` até existirem os eventos T/A —
  // status é ESPELHO, mas 'A'/'F' escrito fora da peça (sync, Q-G6) não é
  // "pendente": recusa em vez de soft-deletar documento marcado autorizado.
  if (String(invoice.status) !== '0') {
    throw new HttpError(409,
      `Nota ${invoice.number ?? orderId} com status '${invoice.status}' — só nota pendente cancela nesta onda`,
      undefined, 'INVOICE_NOT_CANCELLABLE')
  }

  // NFE.E1.P11 (PM-38, Q-P11-1): a nota de DEVOLUÇÃO faturada cancela aqui, como a da venda — mesma barreira da NF-e (D-NE270,
  // 2f abaixo) e mesmo destino (D3/D4/D5: sem registro fiscal a devolução volta a 'A' e refatura; com registro vira 'C'). Até o
  // P11 esta guarda recusava (409, "Onda 2"). A âncora continua TRAVADA aqui (a ordem das travas não muda: pedido → nota →
  // âncora → títulos; o D10 do cancelamento da VENDA trava a âncora antes do pedido da devolução — ordem inversa que já existia, e o
  // deadlock possível sai pelo `withDeadlockRetry`; o D10 relido decide certo) e lida SEM o filtro `deleted` (D-A31: a âncora soft-deletada também é devolução — cancela igual; depois o
  // refaturamento a recusa, `RETURN_ANCHOR_INCONSISTENT`). Os elos `tb_order_item_return` NÃO são tocados: o evento C tira a
  // devolução da conta do saldo devolvível da venda de origem (D-A36, `CURRENT_RETURN_SQL`).
  await conn.query<any[]>(
    `SELECT 1 FROM \`${s}\`.tb_order_stock_adjust_return
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 FOR UPDATE`,
    [orderId, institutionId]
  )
  const blocks: CancelBlock[] = []

  // Q-G3 (Valdo 2026-09-09: "a nota da OS deve ser cancelável"): ordem de
  // serviço faturada volta a ABERTA — a trava D5 (1 OS aberta por cliente) é
  // conferida AQUI, sob lock, antes de qualquer gravação. Pedido de venda → null.
  // O bloqueio da trava é decidido DEPOIS da leitura fiscal (2f): só quem reabre a OS precisa dela.
  const serviceOrder = await findServiceOrderForReopen(conn, s, institutionId, orderId)

  // C1 (gate socrático): o plano decide gravação, então toma o MESMO lock que
  // os escritores concorrentes — baixa manual (settleBatchTx), baixa de
  // cheque (settleOneTitle) e emissão de boleto (lockTitle) travam
  // tb_financial FOR UPDATE. Ordem vigente: pedido → título → CHEQUE →
  // payment (a mesma da peça do cheque e da tela de Baixas — M-1 da Rodada 2;
  // boletos e devoluções depois). As leituras abaixo também travam
  // (REPEATABLE READ veria o snapshot anterior).
  await conn.query(
    `SELECT parcel FROM \`${s}\`.tb_financial
      WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND deleted = 'N'
      ORDER BY parcel FOR UPDATE`,
    [institutionId, orderId]
  )

  // 2a. cheques recebidos NESTA vida da nota (evento R do pedido ainda não
  // neutralizado por X — C2: os R das vidas anteriores já foram estornados
  // no cancelamento delas e não contam): reversíveis ou bloqueio. Lidos ANTES
  // das baixas — ordem canônica do financeiro cheque → baixa, a MESMA da peça
  // do cheque (lockCheck → eventos → payment) e da tela de Baixas (D-G7); ler
  // payments primeiro invertia o ciclo (M-1 do gate socrático da Rodada 2).
  const [receipts] = await conn.query<any[]>(
    `SELECT e.tb_check_id AS checkId, e.event, e.parcel, e.payment_event AS paymentEvent,
            e.settled_code AS settledCode, c.number
       FROM \`${s}\`.tb_check_event e
       JOIN \`${s}\`.tb_check c ON c.id = e.tb_check_id AND c.tb_institution_id = e.tb_institution_id
      WHERE e.tb_institution_id = ? AND e.tb_order_id = ? AND e.kind = 'R' AND e.deleted = 'N'
        AND NOT EXISTS (SELECT 1 FROM \`${s}\`.tb_check_event x
                         WHERE x.tb_institution_id = e.tb_institution_id AND x.tb_check_id = e.tb_check_id
                           AND x.kind = 'X' AND x.origin_event = e.event AND x.deleted = 'N')
      ORDER BY e.settled_code, e.tb_check_id, e.event FOR UPDATE`,
    [institutionId, orderId]
  )
  // 2b. baixas VIVAS do pedido (FOR UPDATE — C1). O conjunto decide o que o
  // cancelamento estorna: só R em custódia com baixa viva (D-G7a abaixo).
  const [payments] = await conn.query<any[]>(
    `SELECT parcel, event, paid_value AS paidValue
       FROM \`${s}\`.tb_financial_payment
      WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0
        AND status = 'N' AND deleted = 'N'
      ORDER BY parcel, event FOR UPDATE`,
    [institutionId, orderId]
  )
  const alivePaymentKeys = new Set<string>(payments.map(p => `${Number(p.parcel)}|${Number(p.event)}`))
  // D-G7a (Valdo 2026-09-09): "cheque que já transitou não pode interferir no
  // cancelamento — em momento algum". O cancelamento só estorna o R cujo
  // GRUPO (D9: um settled_code por parcela/baixa) está INTEIRO em custódia e
  // cuja baixa está VIVA. Cheque que transitou (depositado/descontado/usado)
  // fica como está e quem decide é a BAIXA (D2): título baixado → bloqueio de
  // título apontando a tela de Baixas (que desfaz a baixa e cancela só os R
  // em custódia — reversePaymentWithChecks). R vigente cuja baixa já morreu
  // (Baixas D-G7 ou dado legado) → nada a estornar: a vida do cheque segue no
  // módulo de cheque.
  type Member = { checkId: number; event: number; number: string; current: boolean }
  const groups = new Map<string, Member[]>()
  for (const r of receipts) {
    const current = await isCheckEventCurrent(conn, s, institutionId, Number(r.checkId), Number(r.event))
    const paymentKey = `${Number(r.parcel)}|${Number(r.paymentEvent)}`
    const members = groups.get(paymentKey) ?? []
    members.push({ checkId: Number(r.checkId), event: Number(r.event), number: String(r.number), current })
    groups.set(paymentKey, members)
  }
  const chequePaymentKeys = new Set<string>()
  const transitedByPayment = new Map<string, string[]>()
  const checksToReverse: CancelPlan['checksToReverse'] = []
  for (const [paymentKey, members] of groups) {
    if (!alivePaymentKeys.has(paymentKey)) continue
    const transited = members.filter(m => !m.current).map(m => m.number)
    if (transited.length > 0) {
      transitedByPayment.set(paymentKey, transited)
      continue
    }
    chequePaymentKeys.add(paymentKey)
    checksToReverse.push({ checkId: members[0].checkId, event: members[0].event, number: members[0].number })
  }

  // 2c. títulos com baixa VIVA que não seja o R de cheque acima (D2/D7 — estornar antes).
  // D28 (Q-P7 da fase Primeiro Cliente, Valdo 2026-09-19 — MANTER): a baixa
  // AUTOMÁTICA (título que nasceu baixado pela regra de recebimento da forma —
  // caso da mensalidade em espécie/PIX) bloqueia IGUAL à manual. Não é
  // cascata como a do cheque em custódia: o cheque é PORTADOR da dívida e
  // ainda não virou dinheiro; a baixa por regra é dinheiro que ENTROU conforme
  // o combinado, e desfazê-la é ato do financeiro com rastro próprio (estorno),
  // não efeito colateral de cancelar a nota. O 409 diz exatamente o que fazer.
  for (const p of payments) {
    const key = `${Number(p.parcel)}|${Number(p.event)}`
    if (chequePaymentKeys.has(key)) continue
    const transited = transitedByPayment.get(key)
    blocks.push({
      field: 'title', ref: `${orderId}/${Number(p.parcel)}`,
      message: transited
        ? `Título ${orderId}/${Number(p.parcel)} está baixado com cheque que já transitou (${transited.join(', ')}) — estorne a baixa na tela de Baixas antes`
        : `Título ${orderId}/${Number(p.parcel)} tem baixa de ${Number(p.paidValue).toFixed(2)} — estorne a baixa antes`,
    })
  }

  // 2c. boletos dos títulos desta nota: aberto → cancelar; liquidado → bloqueio (D9/D-B5)
  const [slips] = await conn.query<any[]>(
    `SELECT DISTINCT bs.id, ${LAST_SLIP_EVENT_KIND_SQL(s, 'bs')} AS lastKind,
            (SELECT COUNT(*) FROM \`${s}\`.tb_bank_slip_title t2
              WHERE t2.tb_institution_id = bs.tb_institution_id AND t2.tb_bank_slip_id = bs.id
                AND t2.deleted = 'N' AND t2.tb_order_id <> ?) AS otherOrders
       FROM \`${s}\`.tb_bank_slip_title t
       JOIN \`${s}\`.tb_bank_slip bs
         ON bs.id = t.tb_bank_slip_id AND bs.tb_institution_id = t.tb_institution_id AND bs.deleted = 'N'
      WHERE t.tb_institution_id = ? AND t.tb_order_id = ? AND t.terminal = 0 AND t.deleted = 'N'
      ORDER BY bs.id FOR UPDATE`,
    [orderId, institutionId, orderId]
  )
  const bankSlipsToCancel: number[] = []
  const groupedSlipIds: number[] = []
  for (const sl of slips) {
    const state = slipStateFromLastEvent(sl.lastKind)
    if (state === 'settled') {
      blocks.push({
        field: 'bankSlip', ref: String(sl.id),
        message: `Boleto ${sl.id} está liquidado — estorne a liquidação antes`,
      })
    } else if (state === 'open') {
      bankSlipsToCancel.push(Number(sl.id))
      if (Number(sl.otherOrders ?? 0) > 0) groupedSlipIds.push(Number(sl.id))
    }
  }
  // D-G9 (Valdo 2026-09-09): boleto AGRUPADO com título de OUTRO pedido é
  // CANCELADO (C) e os títulos vizinhos ficam INDEPENDENTES — sem boleto
  // vigente sobre eles, livres para nova cobrança ou baixa por outro meio
  // (D-B1 só olha boleto vigente). O vínculo tb_bank_slip_title é história do
  // boleto (imutável) e fica; a resposta LISTA os títulos liberados — nada
  // acontece em silêncio (achado MEDIUM do gate adversarial).
  const releasedTitles: ReleasedTitle[] = []
  if (groupedSlipIds.length > 0) {
    const [rel] = await conn.query<any[]>(
      `SELECT tb_bank_slip_id AS bankSlipId, tb_order_id AS orderId, parcel
         FROM \`${s}\`.tb_bank_slip_title
        WHERE tb_institution_id = ? AND tb_bank_slip_id IN (?) AND tb_order_id <> ? AND deleted = 'N'
        ORDER BY tb_bank_slip_id, tb_order_id, parcel FOR UPDATE`,
      [institutionId, groupedSlipIds, orderId]
    )
    for (const r of rel) {
      releasedTitles.push({ bankSlipId: Number(r.bankSlipId), orderId: Number(r.orderId), parcel: Number(r.parcel) })
    }
  }

  // 2d. devoluções vigentes apontando para esta nota: a ordem viva que não é 'C' (Q-P7; `status` aceita nulo, e o nulo barra como antes do
  // NFE.E1.P11 — gates do P11) — a aberta, inclusive a REABERTA (cancelada sem
  // registro fiscal, NFE.E1.P11), barra; a 'C' (cancelada com registro fiscal) não conta (D-A36). O status vem do JOIN travado (lido
  // fresco); a `CURRENT_RETURN_SQL` não serve aqui (subconsulta na view leria o retrato antigo — regra 13 do §11 do PADROES_BANCO.md —
  // e não barraria a reaberta, cuja nota tem o último evento 'C').
  const [returns] = await conn.query<any[]>(
    // `number` = o que a tela de Devoluções mostra (a.number) — subconsulta NÃO travante: a ordem dos locks (C1) não muda
    `SELECT r.id,
            (SELECT a.number FROM \`${s}\`.tb_order_stock_adjust a
              WHERE a.id = r.id AND a.tb_institution_id = r.tb_institution_id
                AND a.terminal = r.terminal AND a.deleted = 'N') AS number
       FROM \`${s}\`.tb_order_stock_adjust_return r
       JOIN \`${s}\`.tb_order o
         ON o.id = r.id AND o.tb_institution_id = r.tb_institution_id
        AND o.terminal = r.terminal AND o.deleted = 'N' AND COALESCE(o.status, '') <> 'C'
      WHERE r.tb_institution_id = ? AND r.tb_order_id_ori = ? AND r.deleted = 'N'
      ORDER BY r.id FOR UPDATE`,
    [institutionId, orderId]
  )
  for (const rt of returns) {
    blocks.push({
      field: 'return', ref: String(rt.id),
      message: `Devolução ${rt.number ?? rt.id} aponta para esta nota — cancele a devolução antes`,   // o número da tela, nunca o id interno (D-F187)
    })
  }

  // 2f. FISCO — F2a, etapa A3 (D-F11/D-F28/D-F29, §22.2): o setes-api LÊ a voz onde ela é escrita (views do `fiscal_api`, porta
  // `@shared/fiscal-voice`) e decide pelos PREDICADOS do núcleo — nunca pergunta ao fisco (D-F4) nem decide por coluna crua.
  // A leitura vem DEPOIS da trava da nota (`lockInvoice` acima, depois do pedido — D-F121) e é ESCOPADA pela vida que o lockInvoice
  // devolveu com 1 linha exigida (D-F119/D-F126). Nunca transmitida, R, F conclusivo ou C do fisco → cancela local (a voz C vigente
  // É o caminho do efeito — D-F28: o app pediu o cancelamento à nfse-api e agora manda o C local); viva → espera; autorizada em
  // produção → cancele primeiro no fisco (nfse-api); F por consulta em produção sem PROVA da reconferência → reconfira na nfse-api.
  // NFE.E1.P4.T1: a nota com ramo de MERCADORIA (modelo 55) lê também a voz da NF-e; a conjugada compõe os dois ramos — um bloco
  // `fiscal` por ramo que barra (serviço primeiro). A nota só de serviço faz exatamente a leitura de sempre.
  const fiscal = await readInvoiceFiscal(conn, institutionId, orderId, invoice.lifeEvent, { merchandise: invoice.model === '55' })
  for (const b of fiscalCancelBarriers(fiscal)) blocks.push(fiscalBlock(b))
  // D3/D4 do cancelamento (Valdo, reafirmada 2026-09-29 após a 1ª NFS-e cancelada em produção):
  // nota com REGISTRO FISCAL (a NFS-e existiu no fisco) NUNCA some: fica viva com o evento C, mantém número,
  // ramos e snapshots, e o pedido vira 'C' (cancelado — nunca volta a não faturado; fiel ao PED-01 do legado).
  // Critério pelo FATO do núcleo (`isFiscalRecord` da vigente — D-NE56: registro pelo fisco EM PRODUÇÃO; Q-CA5: a de homologação
  // não tem valor jurídico e segue o caminho da pendente). Nota (8) da F2a: NUNCA pela presença da chave (na NF-e ela é nossa).
  const fiscalRecord = invoiceFiscalRecord(fiscal)
  // Q-G3: a trava D5 só importa para quem REABRE a OS — nota com registro fiscal não reabre
  if (!fiscalRecord && serviceOrder?.blockingOrderId != null) {
    blocks.push({
      field: 'serviceOrder', ref: String(serviceOrder.blockingOrderId),
      // o NÚMERO da OS (o que a lista mostra), nunca o id interno — o operador não acharia a "8010" onde a tela diz "7373"
      message: `Cliente já tem a ordem de serviço ${serviceOrder.blockingOrderNumber ?? serviceOrder.blockingOrderId} aberta — feche-a antes de cancelar a nota desta`,
    })
  }

  // 2e. comissão: compensação pelo SALDO vivo por item (Q-P8)
  const balances = await getCommissionBalanceByItem(conn, s, institutionId, orderId)
  const commissionEntries: CommissionEntryInput[] = balances.map(b => ({
    kind: 'F', orderId, orderItemId: b.orderItemId, orderItemKind: b.orderItemKind,
    customerId: b.customerId, salesmanId: b.salesmanId,
    baseValue: 0, aliq: b.aliq, value: -b.balance,
  }))

  return {
    orderId, invoice, blocks, bankSlipsToCancel, releasedTitles,
    serviceOrder: serviceOrder ? { openLock: serviceOrder.openLock } : null,
    checksToReverse, commissionEntries,
    touchesCash: checksToReverse.length > 0,
    fiscalRecord,
  }
}

/** O bloco `fiscal` do plano — a mensagem aponta a AÇÃO (na API fiscal do ramo ou esperar), nunca "consulte" no setes-api (D-F4). */
function fiscalBlock(branchBarrier: BranchCancelBarrier): CancelBlock {
  if (branchBarrier.branch === 'merchandise') return merchandiseFiscalBlock(branchBarrier.barrier)
  const b = branchBarrier.barrier
  const nfse = 'nfseNumber' in b && b.nfseNumber ? `NFS-e ${b.nfseNumber}` : 'NFS-e'
  const ref = String(b.attempt ?? '')
  const barrier: FiscalBarrierView = { kind: b.kind, attempt: b.attempt ?? null, ...(b.kind === 'reconfirm' ? { reason: b.reason } : {}) }
  switch (b.kind) {
    case 'authorized':
      return { field: 'fiscal', ref, barrier, message: `${nfse} autorizada no fisco (tentativa ${b.attempt}) — cancele a NFS-e no fisco primeiro (o fisco fala primeiro)` }
    case 'cancel-in-flight':
      return { field: 'fiscal', ref, barrier, message: `Pedido de cancelamento ao fisco sem resposta (tentativa ${b.attempt}) — consulte a NFS-e no fisco para reconciliar antes` }
    case 'in-flight':
      return { field: 'fiscal', ref, barrier, message: `Transmissão ao fisco em andamento (tentativa ${b.attempt}) — aguarde a voz do fisco antes` }
    case 'reconfirm':
      return { field: 'fiscal', ref, barrier, message: `Envio interrompido sem prova de que a NFS-e não existe (${b.reason}) — reconfira a NFS-e no fisco antes de cancelar a nota` }
  }
}

/**
 * O bloco `fiscal` do ramo de MERCADORIA (NF-e) — NFE.E1.P4.T1. `barrier.branch = 'merchandise'` diz ao app de qual documento é o
 * bloqueio (o bloco de serviço segue SEM o campo — ausente = NFS-e, como sempre foi).
 */
function merchandiseFiscalBlock(b: Extract<BranchCancelBarrier, { branch: 'merchandise' }>['barrier']): CancelBlock {
  const ref = String(b.attempt)
  const barrier: FiscalBarrierView = { kind: b.kind, attempt: b.attempt, branch: 'merchandise' }
  switch (b.kind) {
    case 'authorized':
      return { field: 'fiscal', ref, barrier, message: `NF-e autorizada no fisco (tentativa ${b.attempt}) — cancele a NF-e no fisco primeiro (o fisco fala primeiro)` }
    case 'cancel-in-flight':
      return { field: 'fiscal', ref, barrier, message: `Pedido de cancelamento da NF-e ao fisco sem resposta (tentativa ${b.attempt}) — consulte a NF-e no fisco para reconciliar antes` }
    case 'in-flight':
      return { field: 'fiscal', ref, barrier, message: `Transmissão da NF-e ao fisco em andamento (tentativa ${b.attempt}) — aguarde a voz do fisco antes` }
    case 'unanswered':
      return { field: 'fiscal', ref, barrier, message: `Transmissão da NF-e sem resposta conclusiva do fisco (tentativa ${b.attempt}) — consulte a situação da NF-e no fisco antes de cancelar a nota` }
  }
}

/**
 * `beforeLifeEnds` (NFE.E1.P9 — D-NE307, ADV-02 do P6): a porta OBRIGATÓRIA da cópia do número para a tabela de controle de
 * sequência — chamada DEPOIS das recusas do plano (bloqueios e caixa) e ANTES da primeira gravação, nas duas saídas (a nota que
 * some e a que fica viva com registro em produção). Quem chama a preenche (`billing.service` → `syncInvoiceSequence`). A voz é
 * conclusiva aqui: o plano recusa a NF-e sem resposta (D-NE270).
 */
export async function cancelInvoice(
  conn: PoolConnection, schemaName: string, institutionId: number, userId: number,
  input: CancelInvoiceInput, beforeLifeEnds: InvoiceLifeSequencePort,
): Promise<CancelInvoiceResult> {
  const s = assertSchema(schemaName)
  const reason = String(input.reason ?? '').trim()
  if (!reason) {
    throw new HttpError(400, 'Motivo do cancelamento é obrigatório',
      [{ field: 'reason', message: 'Obrigatório' }], 'INVOICE_REASON_REQUIRED')
  }
  const plan = await buildCancelPlan(conn, s, institutionId, input.orderId)
  if (plan.blocks.length > 0) {
    throw new HttpError(409, 'Cancelamento bloqueado — resolva as pendências listadas antes',
      plan.blocks, 'INVOICE_CANCEL_BLOCKED')
  }
  // D16 — invariante ÚNICO: qualquer linha de caixa exige caixa aberto do operador.
  // (reverseOnePayment/reverseCheckEvent NÃO exigem: herdam a sessão do original — D-G3.)
  if (plan.touchesCash) {
    const cashierId = await findOpenCashierIdTx(conn, schemaName, institutionId, userId)
    if (cashierId == null) {
      throw new HttpError(409, 'Nenhum caixa aberto — abra o caixa para estornar o(s) cheque(s) desta nota',
        undefined, 'NO_OPEN_CASHIER')
    }
  }
  const note = `Cancelamento da nota ${plan.invoice.number ?? input.orderId}: ${reason}`.slice(0, 255)

  // NFE.E1.P9 (D-NE307): o número que o fisco registrou vai para a tabela de controle ANTES de a vida acabar — a nota ainda
  // está viva e travada pelo plano. O evento C e a observação acima seguem com o número de ANTES da cópia (mensagens do P4).
  await beforeLifeEnds(conn, s, institutionId, input.orderId)

  // 3. executar — peças existentes, nada reimplementado
  const bankSlipsCancelled: number[] = []
  for (const slipId of plan.bankSlipsToCancel) {
    await cancelBankSlip(conn, schemaName, institutionId, userId, slipId, note)
    bankSlipsCancelled.push(slipId)
  }
  const checksReversed: number[] = []
  for (const c of plan.checksToReverse) {
    const r = await reverseCheckEvent(conn, schemaName, institutionId, userId, {
      checkId: c.checkId, event: c.event, reason: note.slice(0, 100),
    })
    checksReversed.push(...r.affectedCheckIds)
  }
  if (plan.commissionEntries.length > 0) {
    await insertCommissions(conn, schemaName, institutionId, plan.commissionEntries)
  }
  // D6: financeiro ABERTO some (soft-delete); os payments/statements já estão todos 'E' (D2 + X)
  await conn.query(
    `UPDATE \`${s}\`.tb_financial SET deleted = 'S', updated_at = NOW()
      WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND deleted = 'N'`,
    [institutionId, input.orderId]
  )
  await conn.query(
    `UPDATE \`${s}\`.tb_financial_bills SET deleted = 'S', updated_at = NOW()
      WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND deleted = 'N'`,
    [institutionId, input.orderId]
  )
  // D3: snapshots fiscais por item e ramos só somem da nota PENDENTE — na nota com registro
  // fiscal eles SÃO o documento (o XML autorizado os declara) e ficam (legado: "impostos por
  // item ficam"). O vínculo tb_order_item_tax_rule é do PEDIDO e fica sempre.
  if (!plan.fiscalRecord) {
    for (const table of ITEM_SNAPSHOT_TABLES) {
      await conn.query(
        `UPDATE \`${s}\`.${table} SET deleted = 'S', updated_at = NOW()
          WHERE tb_order_id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
        [input.orderId, institutionId]
      )
    }
    for (const table of ['tb_invoice_merchandise', 'tb_invoice_service'] as const) {
      await conn.query(
        `UPDATE \`${s}\`.${table} SET deleted = 'S', updated_at = NOW()
          WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
        [input.orderId, institutionId]
      )
    }
  }
  const event = await insertInvoiceEvent(conn, s, institutionId, input.orderId, userId, {
    kind: 'C', dtRecord: await todayFor(schemaName, institutionId, conn), note: reason, originEvent: plan.invoice.lastEvent,
    snapshot: {
      number: plan.invoice.number, serie: plan.invoice.serie,
      model: plan.invoice.model, value: plan.invoice.value,
    },
  })
  // F2a (D-F28/D-F110): nenhum VÍNCULO do efeito na voz — a voz é do fisco (no `fiscal_api`, que o ERP só lê). A pendência é
  // DERIVADA (voz C da vida × nota não-C — `fiscalEffectOf`): com este evento C a nota deixa de estar pendente por construção.
  if (plan.fiscalRecord) {
    // D3/D4 (Q-CA1/Q-CA4, Valdo 2026-09-29): nota com registro fiscal FICA — viva, com o evento C
    // (estado derivado = cancelada), número mantido (não volta ao MAX+1). O pedido vira 'C':
    // cancelado, somente leitura, NUNCA refaturável (a nota tem o id do pedido; faturar de novo =
    // pedido/OS NOVO) — legado PED-01: PED_FATURADO='C'.
    await conn.query(
      `UPDATE \`${s}\`.tb_order SET status = 'C', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0`,
      [input.orderId, institutionId]
    )
    // Q-CA2: OS da rotina mensal devolve a competência ao contrato — o mês continua devido e a
    // rotina pode injetá-lo numa OS nova; a OS cancelada vira história (princípio da D-A29)
    if (plan.serviceOrder) {
      await releaseServiceOrderCompetences(conn, schemaName, institutionId, input.orderId)
    }
  } else {
    // D3: nota pendente cancelada some da numeração (D4) e das listas; a trilha fica no evento
    await conn.query(
      `UPDATE \`${s}\`.tb_invoice SET deleted = 'S', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0`,
      [input.orderId, institutionId]
    )
    // D5: pedido volta a aberto (número e negociação intactos; refaturável)
    await conn.query(
      `UPDATE \`${s}\`.tb_order SET status = 'A', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0`,
      [input.orderId, institutionId]
    )
    // Q-G3: ordem de serviço volta a ABERTA (trava D5 restaurada — editável de novo)
    if (plan.serviceOrder) {
      await reopenServiceOrder(conn, schemaName, institutionId, input.orderId, plan.serviceOrder.openLock)
    }
  }
  return {
    orderId: input.orderId, invoiceNumber: plan.invoice.number, event,
    checksReversed, bankSlipsCancelled, releasedTitles: plan.releasedTitles,
    commissionsCompensated: plan.commissionEntries.length,
  }
}
