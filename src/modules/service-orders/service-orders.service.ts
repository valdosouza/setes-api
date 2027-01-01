import { runWithOperationClock } from '@shared/time-zone'
import { walletSalesmanId } from '@shared/customer-wallet'
import { HttpError } from '@shared/errors/http-error'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import logger from '@shared/logger/logger'
import { contentionToHttpError, isInstitutionLockTimeout } from '@shared/db/contention'
import { readFiscalSeals, FiscalSeal, UNAVAILABLE_SEAL, readFrozenIbscbs } from '@shared/invoice'
import { previewServiceIbscbs } from '@shared/service-ibscbs-declaration'
import { FiscalVoiceUnavailableError } from '@shared/fiscal-voice'
import { assertSchema } from '@shared/db/schema'
import pool from '@shared/db/connection'
import {
  ServiceOrderListRow, ServiceOrderFull, OpenOrderInput, OrderItemInput,
  MonthlyRunInput, MonthlyRunReport, InvoiceInput, InvoiceResult,
  ServiceProductLookupRow, ServiceOrderCustomerLookupRow, BatchInvoiceInput, BatchInvoiceEntry,
  BatchInvoiceReport,
} from './service-orders.interface'
import {
  listOrders, getOrder, openOrder, addItem, updateItem, removeItem,
  cancelOrder, monthlyRun, generateInvoice, listProductsLookup, contractPaymentDay,
  contractBillingReference, orderExists, listCompetenceTerms,
  SERVICE_ORDER_SEARCH_CRITERIA, SERVICE_ORDER_LIST_SORTING, listCustomerLookup,
} from './service-orders.repository'

export { SERVICE_ORDER_SEARCH_CRITERIA, SERVICE_ORDER_LIST_SORTING }
import {
  ORDER_NO_CONTRACT_DUE_DAY_MSG, ORDER_NO_CONTRACT_PAYMENT_TYPE_MSG,
  ORDER_STANDALONE_DUE_DAY_MSG, ORDER_STANDALONE_PAYMENT_TYPE_MSG, ORDER_NOT_ATTEMPTED_BUSY_MSG, competenceTermsField,
  ORDER_INVOICE_UNCONFIRMED, ORDER_INVOICE_UNCONFIRMED_MSG,
} from './service-orders.messages'
import { InvoiceOutcomeUnknownError } from './service-orders.errors'
import { fifthBusinessDaySuggestion, contractDaySuggestion } from './service-orders.calc'
import { listEnabledPaymentTypes, EnabledPaymentType } from '@shared/payment-types'

/**
 * Regras do módulo service-orders: escopo SEMPRE da institution do JWT
 * (userId do JWT vai na tb_order); a máquina de estados vive no
 * repositório (lock A/F); a SUGESTÃO de vencimento é serviço puro (DP1 —
 * quem decide é o usuário).
 */

export interface ServiceOrderScope {
  schemaName:    string
  institutionId: number
  userId:        number
  role?:         string
}

export async function fetchOrders(
  status: 'A' | 'F' | '', query: ListQuery, scope: ServiceOrderScope
): Promise<PagedRows<ServiceOrderListRow>> {
  const page = await listOrders(status, query, scope.schemaName, scope.institutionId)
  // Selo fiscal: só nota emitida pela web (evento E) — a sincronizada transmite-se na origem
  const ids = page.rows.filter((r: any) => (r.status === 'F' || r.status === 'C') && Number(r.webIssued) === 1).map(r => Number(r.id))
  // F2a A3: a voz do fisco vem do `fiscal_api` pela porta (`readFiscalSeals` — vidas pela view de política + lote nota × vida)
  let fiscal: Map<number, FiscalSeal>
  try {
    fiscal = await readFiscalSeals(pool, assertSchema(scope.schemaName), scope.institutionId, ids)
  } catch (err) {
    // D-F130: voz ILEGÍVEL em execução → a LISTA degrada (o selo é informativo; o alarme com o ref já foi gravado pela porta);
    // qualquer outra falha (o ERP) segue o caminho de sempre
    if (!(err instanceof FiscalVoiceUnavailableError)) throw err
    fiscal = new Map(ids.map(id => [id, UNAVAILABLE_SEAL]))
  }
  const rows = page.rows.map(({ webIssued: _w, ...r }: any) => {
    const f = fiscal.get(Number(r.id))
    return {
      ...r,
      invoiceNumber:     r.invoiceNumber == null ? null : String(r.invoiceNumber),
      fiscalState:       f?.state ?? null,
      fiscalEnvironment: f?.environment ?? null,
      nfseNumber:        f?.nfseNumber ?? null,
    }
  })
  return { rows, total: page.total }
}

export async function fetchOrder(
  id: number, scope: ServiceOrderScope
): Promise<ServiceOrderFull> {
  const found = await getOrder(id, scope.schemaName, scope.institutionId)
  if (!found) throw new HttpError(404, `Ordem de serviço ${id} não encontrada`)
  const { terminal, ...order } = found          // o terminal liga a OS ao ramo da nota (L6) — não vai ao JSON
  return { ...order, ibscbs: await ibscbsOfOrder(order, terminal, scope) }
}

/** IB-3 (D-IB76): prevista na OS aberta (com itens) · congelada na faturada/cancelada (ramo da nota) · null sem nada a mostrar. */
async function ibscbsOfOrder(
  order: Omit<ServiceOrderFull, 'ibscbs'>, terminal: number, scope: ServiceOrderScope,
): Promise<ServiceOrderFull['ibscbs']> {
  const s = assertSchema(scope.schemaName)
  try {
    if (order.status === 'A') {
      if (order.items.length === 0) return null
      const preview = await previewServiceIbscbs(pool, s, scope.institutionId, order.items.map(i => Number(i.productId)))
      return preview ? { preview, frozen: null } : null
    }
    if (!order.invoiceNumber) return null
    const frozen = await readFrozenIbscbs(pool, s, scope.institutionId, order.id, terminal)
    return frozen ? { preview: null, frozen } : null
  } catch (err) {
    // D-IB87: só exibição — degrada TIPADA (nunca 500 no detalhe, nunca null ambíguo com "sem serviço"); alarme com rótulo fixo
    logger.error('Declaração IBS/CBS indisponível no detalhe da OS (D-IB87)', {
      institutionId: scope.institutionId, orderId: order.id, status: order.status, code: (err as any)?.code ?? null,
      kind: (err as any)?.name ?? null,   // gate do delta (L4): TypeError de programação × erro do banco — sem a mensagem
    })
    return { preview: null, frozen: null, unavailable: true }
  }
}

export async function createOrder(
  input: OpenOrderInput, scope: ServiceOrderScope
): Promise<number> {
  return openOrder(input, scope.schemaName, scope.institutionId, scope.userId)
}

export async function createItem(
  orderId: number, input: OrderItemInput, scope: ServiceOrderScope
): Promise<number> {
  return addItem(orderId, input, scope.schemaName, scope.institutionId)
}

export async function editItem(
  orderId: number, itemId: number, input: OrderItemInput,
  scope: ServiceOrderScope
): Promise<void> {
  await updateItem(orderId, itemId, input, scope.schemaName, scope.institutionId)
}

export async function deleteItem(
  orderId: number, itemId: number, scope: ServiceOrderScope
): Promise<void> {
  await removeItem(orderId, itemId, scope.schemaName, scope.institutionId)
}

export async function removeOrder(
  orderId: number, scope: ServiceOrderScope
): Promise<void> {
  await cancelOrder(orderId, scope.schemaName, scope.institutionId)
}

export async function runMonthly(
  input: MonthlyRunInput, scope: ServiceOrderScope
): Promise<MonthlyRunReport> {
  return monthlyRun(input, scope.schemaName, scope.institutionId, scope.userId)
}

export async function invoiceOrder(
  orderId: number, input: InvoiceInput, scope: ServiceOrderScope
): Promise<InvoiceResult> {
  return generateInvoice(orderId, input, scope.schemaName, scope.institutionId, scope.userId)
}

/**
 * LOTE da cobrança mensal (D6/D7, Valdo 2026-09-13). Cada ordem fatura na
 * PRÓPRIA transação (a de `generateInvoice`) — o lote não é "tudo ou nada":
 * a que falha entra no relatório com o motivo e o lote segue, igual ao que a
 * rotina mensal já faz com `errors[]`. Ids repetidos na seleção contam UMA
 * vez (a 2ª passada receberia 409 de ordem já faturada e poluiria o
 * relatório com um erro que o operador não cometeu).
 *
 * CONDIÇÕES DO CONTRATO (D13/D14, Valdo 2026-09-13 — "cada ordem vencer no dia
 * do seu contrato" + a forma é do contrato): o mesmo desenho vale para o
 * vencimento e para a FORMA DE PAGAMENTO — ausente no corpo, vem do contrato da
 * ordem; presente, é override do operador para o lote inteiro; sem combinação no
 * contrato, a ordem é RECUSADA com motivo, nunca faturada com um palpite.
 *
 * VENCIMENTO: sem `dtExpiration` no corpo, cada ordem vence no `payment_day`
 * do SEU contrato, no mês seguinte à última competência injetada nela — é o
 * modo normal da cobrança mensal, porque o dia combinado é de cada cliente.
 * Com `dtExpiration`, o operador sobrepõe e a data vale para o lote inteiro.
 * Ordem sem contrato (OS avulsa) ou com contratos que DIVERGEM no dia não tem
 * "dia do contrato": é RECUSADA com motivo legível, nunca faturada com uma
 * data inventada pelo sistema. A recusa por competências que não combinam mostra
 * cada uma delas em `fields[]` (COB.E5.P1 — Q-R5.3/Q-R5.4, Valdo 2026-11-11).
 *
 * TRAVA DA EMPRESA (COB.E5.P2 — Q-R5.1, Valdo 2026-11-03: "abortar no 1º
 * ocupado"): toda ordem começa pela mesma linha da institution. Se a espera por
 * ela estoura, as ordens seguintes esperariam o mesmo tanto para perder — o lote
 * PARA ali. As que faltavam voltam `retryable` sem serem tentadas; as já
 * faturadas ficam faturadas, cada uma na sua transação.
 *
 * BANCO QUE CAI (COB.E5.P3 — PM-82, Valdo 2027-01-01): a falha é da ordem em que aconteceu, e o lote segue; o relatório
 * das já faturadas nunca se perde. Se a conexão cai na resposta da gravação, a ordem sai como o banco disser que ela
 * ficou — e, se não der para confirmar, com um aviso próprio (`unconfirmed`), nunca como "falha inesperada". A espera
 * pela trava da empresa que estoura NA CONFIRMAÇÃO não para o lote: a ordem seguinte a encontra, e é ela que o para.
 */
export async function invoiceOrderBatch(
  input: BatchInvoiceInput, scope: ServiceOrderScope
): Promise<BatchInvoiceReport> {
  const ids = [...new Set(input.orderIds)]
  const results: BatchInvoiceEntry[] = []
  let institutionBusy = false
  const onInstitutionBusy = () => { institutionBusy = true }
  // Q-TZ9: relógio POR ORDEM — um lote que cruza a meia-noite não fatura com o "ontem"
  const attempt = async (orderId: number): Promise<BatchInvoiceEntry> => withCompetenceTerms(
    await runWithOperationClock(new Date(), () => invoiceOneInBatch(orderId, input, scope, onInstitutionBusy)), scope)

  for (const orderId of ids) {
    results.push(institutionBusy
      ? { orderId, ok: false, error: ORDER_NOT_ATTEMPTED_BUSY_MSG, code: 'RESOURCE_BUSY' }
      : await attempt(orderId))
  }

  // D25 (Q-P3, Valdo 2026-09-19): ordem recusada por CONTENÇÃO ganha UMA passada
  // extra ao final do lote — o que a prendia (alguém mexendo só nela, um deadlock
  // esgotado, o cliente trocado no meio) normalmente já passou. Uma só: a 2ª derrota vira `retryable` e a
  // decisão de repetir é do operador (a tela mantém a ordem marcada). Sem
  // estado novo, sem fila: é o mesmo caminho, duas vezes. Com a trava da EMPRESA
  // presa (COB.E5.P2) não há passada extra para ninguém: ela esperaria a mesma trava.
  for (let i = 0; i < results.length; i++) {
    if (results[i].ok || results[i].code !== 'RESOURCE_BUSY') continue
    if (!institutionBusy) results[i] = await attempt(results[i].orderId)
    if (!results[i].ok && results[i].code === 'RESOURCE_BUSY') results[i] = { ...results[i], retryable: true }
  }

  const faturadas = results.filter(r => r.ok)
  return {
    requested: ids.length,
    invoiced: faturadas.length,
    failed: results.length - faturadas.length,
    // D26 (Q-P5): QUALQUER parcela sem cobrança conta — a parcial inclusive.
    uncharged: faturadas.filter(
      r => (r.chargedParcels ?? 0) < (r.chargeableParcels ?? 0)).length,
    partiallyCharged: faturadas.filter(
      r => (r.chargedParcels ?? 0) > 0
        && (r.chargedParcels ?? 0) < (r.chargeableParcels ?? 0)).length,
    retryable: results.filter(r => r.retryable === true).length,
    unconfirmed: results.filter(r => r.code === ORDER_INVOICE_UNCONFIRMED).length,
    // D-IB65 (fase IBS/CBS, IB-2): quantas faturadas levam o grupo IBS/CBS e quantas saíram SEM ele — antes da
    // obrigação a omissão não é erro, mas não pode passar sem ninguém ver (envio voluntário desligado em dezembro)
    ibscbsDeclared: faturadas.filter(r => r.ibscbs?.declared === true).length,
    ibscbsOmitted:  faturadas.filter(r => r.ibscbs?.declared === false).length,
    results,
  }
}

/** As recusas por condição: as duas portas (antes e dentro da transação) usam os mesmos códigos. */
const COMPETENCE_TERMS_CODES: ReadonlySet<string> = new Set(['ORDER_NO_CONTRACT_DUE_DAY', 'ORDER_NO_CONTRACT_PAYMENT_TYPE'])

/**
 * COB.E5.P1 (Q-R5.3): acrescenta à recusa por condição o detalhe de cada competência da ordem. Um ponto só, DEPOIS do
 * desfecho, porque a recusa vem de duas portas; na de dentro, a transação já foi desfeita. É exibição: se a leitura
 * falhar, a recusa sai com o motivo e o lote segue (D7) — o relatório das ordens já faturadas nunca se perde por ela.
 */
async function withCompetenceTerms(
  entry: BatchInvoiceEntry, scope: ServiceOrderScope
): Promise<BatchInvoiceEntry> {
  if (entry.ok || !COMPETENCE_TERMS_CODES.has(entry.code ?? '')) return entry
  try {
    const terms = await listCompetenceTerms(entry.orderId, scope.schemaName, scope.institutionId)
    return terms.length > 0 ? { ...entry, fields: terms.map(competenceTermsField) } : entry   // avulsa: nada a mostrar
  } catch (err) {
    logger.error('Detalhe das competências indisponível na recusa do lote (COB.E5.P1)', {
      institutionId: scope.institutionId, orderId: entry.orderId, err,
    })
    return entry
  }
}

/**
 * UMA ordem do lote: resolve as condições, fatura e traduz o desfecho em linha — nunca lança (D7). `onInstitutionBusy`
 * avisa o laço de que a espera que estourou foi a da trava da empresa — o aviso é interno e nunca entra no relatório.
 */
async function invoiceOneInBatch(
  orderId: number, input: BatchInvoiceInput, scope: ServiceOrderScope, onInstitutionBusy: () => void
): Promise<BatchInvoiceEntry> {
  let dtExpiration  = input.dtExpiration
  let paymentTypeId = input.paymentTypeId
  // COB.E5.P3 (PM-82): TUDO o que lê ou grava por esta ordem fica DENTRO da proteção dela. As leituras de antes do
  // faturamento rodavam fora: o banco caindo numa delas derrubava o lote, e o relatório das ordens já faturadas se perdia.
  try {
    // A consulta do contrato roda ANTES do faturamento, então uma ordem que nem
    // existe saía com "acerte o contrato do cliente" quando o corpo não trazia
    // as condições, e com "ordem não encontrada" quando trazia (gate
    // adversarial). O motivo tem que ser o mesmo nos dois caminhos.
    const existe = await orderExists(orderId, scope.schemaName, scope.institutionId)
    if (!existe) {
      return {
        orderId, ok: false,
        error: `Ordem de serviço ${orderId} não encontrada`,
        code:  'ORDER_NOT_FOUND',
      }
    }

    // O contrato é consultado UMA vez por ordem e só quando falta alguma
    // condição — informar as duas no corpo é override total (D13/D14). D23: o
    // que volta são as condições CONGELADAS no fato da competência, não as do
    // contrato vivo. Esta leitura (fora da transação) serve à recusa ANTECIPADA
    // com motivo e ao relatório; a que GRAVA é reconferida dentro da transação
    // de `generateInvoice`, sob o lock da ordem (M1 do gate socrático R5).
    const termsFromContract = { dtExpiration: !dtExpiration, paymentTypeId: !paymentTypeId }
    if (!dtExpiration || !paymentTypeId) {
      const ref = await contractBillingReference(orderId, scope.schemaName, scope.institutionId)

      if (!dtExpiration) {
        if (!ref?.paymentDay) {
          // achado 1 do gate adversarial R5: OS avulsa (nenhum fato) × fatos que
          // DIVERGEM (contrato editado entre dois meses não faturados) são becos
          // diferentes — "acerte o contrato" não resolve o segundo (D23)
          return {
            orderId, ok: false,
            error: ref ? ORDER_NO_CONTRACT_DUE_DAY_MSG : ORDER_STANDALONE_DUE_DAY_MSG,
            code:  'ORDER_NO_CONTRACT_DUE_DAY',
          }
        }
        const [ano, mes] = ref.competence.split('-').map(Number)
        dtExpiration = contractDaySuggestion(ano, mes, ref.paymentDay)
      }

      if (!paymentTypeId) {
        if (!ref?.paymentTypeId) {
          return {
            orderId, ok: false, dtExpiration,
            error: ref ? ORDER_NO_CONTRACT_PAYMENT_TYPE_MSG : ORDER_STANDALONE_PAYMENT_TYPE_MSG,
            code:  'ORDER_NO_CONTRACT_PAYMENT_TYPE',
          }
        }
        paymentTypeId = ref.paymentTypeId
      }
    }

    // D30: cobrança recorrente é UMA parcela — o DTO já recusa outro valor; aqui
    // é cinto para quem chamar o service por fora da rota.
    const r = await invoiceOrder(orderId,
      { ...input, parcels: 1, dtExpiration, paymentTypeId, termsFromContract }, scope)
    // D26: os dois desfechos da automação são disjuntos por `kind` (a auto-baixa
    // recusa 'B', o boleto só sai em 'B'), então somar não conta parcela em dobro;
    // o teto pelo denominador é cinto contra um produtor futuro que quebre isso.
    const chargeable = r.chargeableParcels ?? r.parcels
    const charged = Math.min((r.autoSettled ?? 0) + (r.bankSlipsIssued ?? 0), chargeable)
    return {
      // o que foi GRAVADO (reconferido na transação) — não o que a leitura de fora viu
      orderId, ok: true,
      dtExpiration: r.dtExpiration ?? dtExpiration, paymentTypeId: r.paymentTypeId ?? paymentTypeId,
      invoiceNumber: r.invoiceNumber, totalValue: r.totalValue,
      autoSettled: r.autoSettled, bankSlipsIssued: r.bankSlipsIssued,
      chargedParcels: charged, chargeableParcels: chargeable,
      ibscbs: r.ibscbs,
    }
  } catch (err) {
    // CONTENÇÃO não é erro técnico (D-A3, transversal): fora do lote ela
    // vira 409 RESOURCE_BUSY no handleError — aqui o catch é ANTES da
    // fronteira, então a tradução tem que ser feita à mão, senão a ordem que
    // só precisa ser reenviada chega ao operador como bug (gate adversarial,
    // achado 2).
    if (isInstitutionLockTimeout(err)) onInstitutionBusy()
    const contencao = contentionToHttpError(err)
    const e = contencao ?? (err as HttpError)
    const negocio = contencao !== null || err instanceof HttpError
    if (!negocio) {
      // Erro técnico de verdade: vai a log com o stack — o operador recebe
      // um motivo genérico, nunca detalhe interno.
      logger.error('Falha técnica no lote de faturamento', {
        institutionId: scope.institutionId, orderId, err,
      })
    }
    // COB.E5.P3: a resposta da gravação se perdeu e o banco não confirmou — a ordem pode estar FATURADA: nem falha, nem recusa
    if (err instanceof InvoiceOutcomeUnknownError) {
      return {
        orderId, ok: false, dtExpiration, paymentTypeId,
        error: ORDER_INVOICE_UNCONFIRMED_MSG, code: ORDER_INVOICE_UNCONFIRMED,
      }
    }
    return {
      orderId, ok: false, dtExpiration, paymentTypeId,
      error: negocio ? e.message : 'Falha inesperada ao faturar esta ordem',
      code:  negocio ? e.code : 'INTERNAL_ERROR',
    }
  }
}

/**
 * SUGESTÃO de vencimento (DP1: quem decide é o usuário — isto é só o default).
 * D12 (Valdo 2026-09-13): quando a ordem veio de CONTRATO, o default é o dia
 * de vencimento do contrato; sem ordem, ou com contratos que divergem no dia,
 * cai no 5º dia útil genérico.
 */
export async function expirationSuggestion(
  year: number, month: number, scope: ServiceOrderScope, orderId?: number
): Promise<string> {
  if (orderId) {
    const dia = await contractPaymentDay(orderId, scope.schemaName, scope.institutionId)
    if (dia !== null) return contractDaySuggestion(year, month, dia)
  }
  return fifthBusinessDaySuggestion(year, month)
}

/** Critérios da pesquisa avançada da lista de OS (D-BA2 — sem expressão SQL). */
export function fetchServiceOrderSearchCriteria(): PublicSearchCriterion[] {
  return publicCriteria(SERVICE_ORDER_SEARCH_CRITERIA)
}

/** Q-BA13 (Valdo 2026-09-30): a carteira travada do vendedor vale aqui também
 *  (peça @shared/customer-wallet — a carteira é da PESSOA, não da tela). */
export async function fetchCustomerLookup(
  filter: string, scope: ServiceOrderScope
): Promise<ServiceOrderCustomerLookupRow[]> {
  const salesmanId = await walletSalesmanId({ ...scope, role: scope.role ?? '' })
  return listCustomerLookup(filter, scope.schemaName, scope.institutionId, salesmanId)
}

export async function fetchProductsLookup(
  filter: string, scope: ServiceOrderScope
): Promise<ServiceProductLookupRow[]> {
  return listProductsLookup(filter, scope.schemaName, scope.institutionId)
}

/** D-PV2: formas HABILITADAS (o faturamento só aceita as habilitadas — `assertPaymentRules`). */
export async function fetchPaymentTypesLookup(filter: string, scope: ServiceOrderScope): Promise<EnabledPaymentType[]> {
  return listEnabledPaymentTypes(pool, scope.schemaName, scope.institutionId, filter)
}
