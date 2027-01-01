import pool from '@shared/db/connection'
import { assertSchemaName } from '@shared/field-config'
import logger from '@shared/logger/logger'
import { withDeadlockRetry } from '@shared/db/deadlock-retry'
import { isDeadlock, isLockWaitTimeout } from '@shared/db/contention'
import { BankSlipIssueUnknownError } from './bank-slips.errors'
import { OPEN_BALANCE_SQL } from '@shared/financial-settlement'
import { ListQuery, PagedRows, escapeLike, SearchCriterion, ListSorting, orderBySql } from '@shared/list'
import {
  PENDING_EFFECT_WHERE, BANK_REGISTRATION_SQL, UNREGISTERED_HAVING, IN_FLIGHT_MINUTES,
} from '@shared/bank-slip-registration'
import {
  LAST_EVENT_KIND_SQL, stateFromLastEvent, BankSlipState,
  issueBankSlip, settleBankSlip, cancelBankSlip, reverseBankSlipSettlement,
  IssueBankSlipInput, IssueBankSlipResult, SettleBankSlipInput, SettleBankSlipResult,
} from '@shared/bank-slip'
import {
  BankSlipListRow, BankSlipFull, BankSlipTitleRow, BankSlipEventRow,
  AgreementLookupRow, OpenTitleRow,
  BankSlipLookupRow,
} from './bank-slips.interface'

/**
 * Repositório do módulo bank-slips: LEITURAS (lista por estado derivado,
 * detalhe com títulos + eventos, lookups) e wrappers TRANSACIONAIS sobre a
 * peça @shared/bank-slip (emitir / liquidar / cancelar / estornar).
 */

const ACCOUNT_LABEL = `CASE WHEN a.id IS NULL THEN NULL
       ELSE CONCAT(COALESCE(b.description, ''), ' — ', COALESCE(a.agency, ''), '/', COALESCE(a.number, '')) END`

/** Nome do cliente pelo 1º título do boleto (cadeia da ordem: venda/serviço/financeiro). */
const CUSTOMER_NAME_SQL = (s: string) => `
  (SELECT COALESCE(e.nick_trade, e.name_company)
     FROM \`${s}\`.tb_bank_slip_title t
     LEFT JOIN \`${s}\`.tb_order_sale osl
       ON osl.id = t.tb_order_id AND osl.tb_institution_id = t.tb_institution_id AND osl.terminal = t.terminal
     LEFT JOIN \`${s}\`.tb_order_service osv
       ON osv.id = t.tb_order_id AND osv.tb_institution_id = t.tb_institution_id AND osv.terminal = t.terminal
     LEFT JOIN \`${s}\`.tb_order_financial ofn
       ON ofn.id = t.tb_order_id AND ofn.tb_institution_id = t.tb_institution_id AND ofn.terminal = t.terminal
     LEFT JOIN setes_central.tb_entity e
       ON e.id = COALESCE(osl.tb_customer_id, osv.tb_customer_id, ofn.tb_entity_id)
    WHERE t.tb_institution_id = bs.tb_institution_id AND t.tb_bank_slip_id = bs.id AND t.deleted = 'N'
    ORDER BY t.tb_order_id, t.parcel LIMIT 1)`

const STATE_SQL = (s: string) =>
  `CASE ${LAST_EVENT_KIND_SQL(s)} WHEN 'L' THEN 'settled' WHEN 'C' THEN 'cancelled' ELSE 'open' END`

/** D-I28: "o banco disse e nós não aplicamos" — a única regra vive em PENDING_EFFECT_WHERE (peça). */
const PENDING_EFFECTS_SQL = (s: string) =>
  `(SELECT COUNT(*) FROM \`${s}\`.tb_bank_slip_registration_event re
     WHERE re.tb_institution_id = bs.tb_institution_id AND re.tb_bank_slip_id = bs.id
       AND re.${PENDING_EFFECT_WHERE.replace(/ AND /g, ' AND re.')})`

/**
 * PESQUISA AVANÇADA — Onda 3 (§13): lista branca dos BOLETOS. O estado (derivado do último
 * evento) segue como aba e "só pendências no banco" como checkbox (D-BA33). "Cliente" casa com
 * QUALQUER cliente dos títulos do boleto: derived table `sc` 1:1 por boleto na query base (o
 * mesmo princípio da cidade dos clientes — D-BA16); a coluna da linha segue mostrando o do 1º título.
 */
export const BANK_SLIP_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'customerName', kind: 'text', labelKey: 'search.bank-slips.customerName', expr: 'sc.customer_names' },
  { key: 'ourNumber', kind: 'text', labelKey: 'search.bank-slips.ourNumber', expr: 'bs.our_number' },
  { key: 'documentNumber', kind: 'text', labelKey: 'search.bank-slips.documentNumber', expr: 'bs.document_number' },
  { key: 'dtEmission', kind: 'date', labelKey: 'search.bank-slips.dtEmission', expr: 'bs.dt_emission', storage: 'date' },
  { key: 'dtExpiration', kind: 'date', labelKey: 'search.bank-slips.dtExpiration', expr: 'bs.dt_expiration', storage: 'date' },
  { key: 'value', kind: 'money', labelKey: 'search.bank-slips.value', expr: 'bs.value' },
  { key: 'agreement', kind: 'lookup', labelKey: 'search.bank-slips.agreement',
    expr: 'bs.tb_bank_charge_agreement_id', lookup: '/api/bank-slips/agreement-lookup' },
]

/** ORDENAÇÃO da lista (SETES-APP#54; PAG.E3.P3). O nome do cliente é calculado com o
 * schema no texto: ordena pelo APELIDO da coluna, o mesmo valor que a linha mostra. */
export const BANK_SLIP_LIST_SORTING: ListSorting = {
  options: [
    { key: 'code', labelKey: 'sort.bank-slips.code', expr: 'bs.id', initialDirection: 'desc' },
    { key: 'customerName', labelKey: 'sort.bank-slips.customerName', expr: 'customerName', initialDirection: 'asc' },
    // texto de tamanho variável: completa com zeros para ordenar como número
    { key: 'ourNumber', labelKey: 'sort.bank-slips.ourNumber',
      expr: "LPAD(NULLIF(bs.our_number, ''), 30, '0')", initialDirection: 'desc' },
    { key: 'dtExpiration', labelKey: 'sort.bank-slips.dtExpiration',
      expr: 'bs.dt_expiration', initialDirection: 'desc' },
    { key: 'value', labelKey: 'sort.bank-slips.value', expr: 'bs.value', initialDirection: 'desc' },
  ],
  defaultOrder: 'bs.dt_expiration DESC',
  tieBreak:     'bs.id DESC',
}

/** Clientes de TODOS os títulos do boleto, 1 linha por boleto (escopo pela institution — `?`). */
const SLIP_CUSTOMERS_JOIN = (s: string) => `
     LEFT JOIN (SELECT t.tb_institution_id, t.tb_bank_slip_id,
                       GROUP_CONCAT(DISTINCT COALESCE(ce.nick_trade, ce.name_company) SEPARATOR ' | ') AS customer_names
                  FROM \`${s}\`.tb_bank_slip_title t
                  LEFT JOIN \`${s}\`.tb_order_sale osl
                    ON osl.id = t.tb_order_id AND osl.tb_institution_id = t.tb_institution_id AND osl.terminal = t.terminal
                  LEFT JOIN \`${s}\`.tb_order_service osv
                    ON osv.id = t.tb_order_id AND osv.tb_institution_id = t.tb_institution_id AND osv.terminal = t.terminal
                  LEFT JOIN \`${s}\`.tb_order_financial ofn
                    ON ofn.id = t.tb_order_id AND ofn.tb_institution_id = t.tb_institution_id AND ofn.terminal = t.terminal
                  LEFT JOIN setes_central.tb_entity ce
                    ON ce.id = COALESCE(osl.tb_customer_id, osv.tb_customer_id, ofn.tb_entity_id)
                 WHERE t.tb_institution_id = ? AND t.deleted = 'N'
                 GROUP BY t.tb_institution_id, t.tb_bank_slip_id) sc
       ON sc.tb_institution_id = bs.tb_institution_id AND sc.tb_bank_slip_id = bs.id`

/**
 * Lista PAGINADA por estado derivado (HAVING sobre alias — COUNT via
 * subquery, molde settlements.listBills). ORDER BY estável (D8).
 */
export async function listBankSlips(
  status: BankSlipState | '', query: ListQuery, schemaName: string, institutionId: number,
  opts: { pendingOnly?: boolean; unregisteredOnly?: boolean } = {}
): Promise<PagedRows<BankSlipListRow>> {
  assertSchemaName(schemaName)
  const s = schemaName
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const havingParts = [
    status ? 'state = ?' : '',
    opts.pendingOnly ? 'pendingBankEffects > 0' : '',
    opts.unregisteredOnly ? UNREGISTERED_HAVING : '',
  ].filter(Boolean)
  const bankRegistration = `${BANK_REGISTRATION_SQL(s, IN_FLIGHT_MINUTES)} AS bankRegistration`
  const having = havingParts.length ? `HAVING ${havingParts.join(' AND ')}` : ''
  const where =
    `FROM \`${s}\`.tb_bank_slip bs
     LEFT JOIN \`${s}\`.tb_bank_account a
            ON a.id = bs.tb_bank_account_id AND a.tb_institution_id = bs.tb_institution_id
     LEFT JOIN setes_central.tb_bank b ON b.id = a.tb_bank_id
     ${SLIP_CUSTOMERS_JOIN(s)}
     WHERE bs.tb_institution_id = ? AND bs.deleted = 'N'
       AND (? IS NULL OR bs.our_number LIKE ? OR bs.document_number LIKE ?)${query.criteria.sql}`
  // ordem dos `?`: o da derived table `sc` (institution) vem ANTES do WHERE no texto
  const params: any[] = [institutionId, institutionId, like, like, like, ...query.criteria.params]
  const havingParams = status ? [status] : []

  const [rows] = await pool.query<any[]>(
    `SELECT bs.id, bs.our_number AS ourNumber, bs.document_number AS documentNumber,
            DATE_FORMAT(bs.dt_emission, '%Y-%m-%d') AS dtEmission,
            DATE_FORMAT(bs.dt_expiration, '%Y-%m-%d') AS dtExpiration,
            bs.value, ${STATE_SQL(s)} AS state,
            ${ACCOUNT_LABEL} AS bankAccountLabel,
            ${CUSTOMER_NAME_SQL(s)} AS customerName,
            (SELECT COUNT(*) FROM \`${s}\`.tb_bank_slip_title t
              WHERE t.tb_institution_id = bs.tb_institution_id AND t.tb_bank_slip_id = bs.id
                AND t.deleted = 'N') AS titles,
            ${PENDING_EFFECTS_SQL(s)} AS pendingBankEffects,
            ${bankRegistration}
     ${where}
     ${having}
     ORDER BY ${orderBySql(BANK_SLIP_LIST_SORTING, query.sort)}
     LIMIT ? OFFSET ?`,
    [...params, ...havingParams, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total FROM (
       SELECT ${STATE_SQL(s)} AS state, ${PENDING_EFFECTS_SQL(s)} AS pendingBankEffects${opts.unregisteredOnly ? `, ${bankRegistration}` : ''} ${where} ${having}
     ) t`,
    [...params, ...havingParams]
  )
  return { rows, total: Number(count[0].total) }
}

export async function getBankSlip(
  id: number, schemaName: string, institutionId: number
): Promise<BankSlipFull | null> {
  assertSchemaName(schemaName)
  const s = schemaName
  const [rows] = await pool.query<any[]>(
    `SELECT bs.id, bs.our_number AS ourNumber, bs.document_number AS documentNumber,
            DATE_FORMAT(bs.dt_emission, '%Y-%m-%d') AS dtEmission,
            DATE_FORMAT(bs.dt_expiration, '%Y-%m-%d') AS dtExpiration,
            bs.value, ${LAST_EVENT_KIND_SQL(s)} AS lastKind,
            ${ACCOUNT_LABEL} AS bankAccountLabel,
            ${CUSTOMER_NAME_SQL(s)} AS customerName,
            bs.tb_bank_charge_agreement_id AS agreementId,
            bs.tb_bank_account_id AS bankAccountId, bs.accept,
            bs.aliq_discount AS aliqDiscount, bs.discount_value AS discountValue,
            DATE_FORMAT(bs.dt_discount_until, '%Y-%m-%d') AS dtDiscountUntil,
            bs.aliq_interest AS aliqInterest, bs.aliq_late AS aliqLate,
            bs.value_late_min AS valueLateMin, bs.aliq_fine AS aliqFine,
            bs.value_fine AS valueFine, bs.value_rate AS valueRate,
            bs.instruction, bs.protest_days AS protestDays
       FROM \`${s}\`.tb_bank_slip bs
       LEFT JOIN \`${s}\`.tb_bank_account a
              ON a.id = bs.tb_bank_account_id AND a.tb_institution_id = bs.tb_institution_id
       LEFT JOIN setes_central.tb_bank b ON b.id = a.tb_bank_id
      WHERE bs.id = ? AND bs.tb_institution_id = ? AND bs.deleted = 'N'`,
    [id, institutionId]
  )
  if (!rows[0]) return null
  const [titleRows] = await pool.query<any[]>(
    `SELECT t.tb_order_id AS orderId, t.parcel, t.value, fb.number,
            DATE_FORMAT(f.dt_expiration, '%Y-%m-%d') AS dtExpiration,
            COALESCE(e.nick_trade, e.name_company) AS entityName
       FROM \`${s}\`.tb_bank_slip_title t
       LEFT JOIN \`${s}\`.tb_financial f
         ON f.tb_institution_id = t.tb_institution_id AND f.tb_order_id = t.tb_order_id
        AND f.terminal = t.terminal AND f.parcel = t.parcel
       LEFT JOIN \`${s}\`.tb_financial_bills fb
         ON fb.tb_institution_id = t.tb_institution_id AND fb.tb_order_id = t.tb_order_id
        AND fb.terminal = t.terminal AND fb.parcel = t.parcel AND fb.deleted = 'N'
       LEFT JOIN \`${s}\`.tb_order_sale osl
         ON osl.id = t.tb_order_id AND osl.tb_institution_id = t.tb_institution_id AND osl.terminal = t.terminal
       LEFT JOIN \`${s}\`.tb_order_service osv
         ON osv.id = t.tb_order_id AND osv.tb_institution_id = t.tb_institution_id AND osv.terminal = t.terminal
       LEFT JOIN \`${s}\`.tb_order_financial ofn
         ON ofn.id = t.tb_order_id AND ofn.tb_institution_id = t.tb_institution_id AND ofn.terminal = t.terminal
       LEFT JOIN setes_central.tb_entity e
         ON e.id = COALESCE(osl.tb_customer_id, osv.tb_customer_id, ofn.tb_entity_id)
      WHERE t.tb_institution_id = ? AND t.tb_bank_slip_id = ? AND t.deleted = 'N'
      ORDER BY t.tb_order_id, t.parcel`,
    [institutionId, id]
  )
  const [events] = await pool.query<any[]>(
    `SELECT event, kind, DATE_FORMAT(dt_record, '%Y-%m-%d') AS dtRecord, source,
            settled_code AS settledCode, paid_value AS paidValue, bank_code AS bankCode,
            bank_message AS bankMessage, origin_event AS originEvent, note,
            tb_user_id AS userId
       FROM \`${s}\`.tb_bank_slip_event
      WHERE tb_institution_id = ? AND tb_bank_slip_id = ? AND deleted = 'N'
      ORDER BY event`,
    [institutionId, id]
  )
  const r = rows[0]
  const { lastKind, ...header } = r
  return {
    ...header, state: stateFromLastEvent(lastKind),
    titles: titleRows.length,
    titleRows: titleRows as BankSlipTitleRow[],
    events: events as BankSlipEventRow[],
  }
}

/** Lookup: carteiras ATIVAS (D8) com a conta corrente. */
export async function listAgreementsLookup(
  schemaName: string, institutionId: number
): Promise<AgreementLookupRow[]> {
  assertSchemaName(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT ag.id, ag.agreement, ${ACCOUNT_LABEL} AS bankAccountLabel,
            CASE WHEN ag.our_number_next IS NULL THEN 'N' ELSE 'S' END AS hasRange
       FROM \`${schemaName}\`.tb_bank_charge_agreement ag
       LEFT JOIN \`${schemaName}\`.tb_bank_account a
              ON a.id = ag.tb_bank_account_id AND a.tb_institution_id = ag.tb_institution_id
       LEFT JOIN setes_central.tb_bank b ON b.id = a.tb_bank_id
      WHERE ag.tb_institution_id = ? AND ag.active = 'S' AND ag.deleted = 'N'
      ORDER BY ag.id`,
    [institutionId]
  )
  return rows
}

/** Quantos títulos a lista mostra de uma vez; além disso, o filtro é que reduz. */
export const OPEN_TITLES_MAX = 100

/**
 * Lookup: títulos a RECEBER abertos sem boleto vigente (candidatos à emissão). Traz UM a mais que o máximo, para quem chama
 * saber que a lista foi cortada (COB.E7.P1.T8). Título `PA` com operação de crédito não é cobrança de cliente: é a
 * compensação de parceria (`settlement-batch`) ou a devolução ao fornecedor (`billing.context`).
 */
export async function listOpenTitles(
  filter: string, customerId: number | null, schemaName: string, institutionId: number,
  due: { from?: string | null; to?: string | null } = {}
): Promise<OpenTitleRow[]> {
  assertSchemaName(schemaName)
  const s = schemaName
  const like = filter ? `%${escapeLike(filter)}%` : null
  const from = due.from ?? null
  const to = due.to ?? null
  const [rows] = await pool.query<any[]>(
    `SELECT * FROM (
       SELECT f.tb_order_id AS orderId, f.parcel, fb.number,
              COALESCE(osl.tb_customer_id, osv.tb_customer_id, ofn.tb_entity_id) AS customerId,
              COALESCE(e.nick_trade, e.name_company) AS entityName,
              DATE_FORMAT(f.dt_expiration, '%Y-%m-%d') AS dtExpiration,
              ${OPEN_BALANCE_SQL(s, 'f')} AS balance,
              pt.description AS paymentTypeDescription, pt.kind AS paymentTypeKind,
              (SELECT COUNT(*) FROM \`${s}\`.tb_bank_slip_title t
                 INNER JOIN \`${s}\`.tb_bank_slip bs
                    ON bs.id = t.tb_bank_slip_id AND bs.tb_institution_id = t.tb_institution_id
                   AND bs.deleted = 'N'
                WHERE t.tb_institution_id = f.tb_institution_id AND t.tb_order_id = f.tb_order_id
                  AND t.terminal = f.terminal AND t.parcel = f.parcel AND t.deleted = 'N'
                  AND ${LAST_EVENT_KIND_SQL(s)} NOT IN ('L', 'C')) AS openSlips
         FROM \`${s}\`.tb_financial f
         INNER JOIN \`${s}\`.tb_financial_bills fb
            ON fb.tb_institution_id = f.tb_institution_id AND fb.tb_order_id = f.tb_order_id
           AND fb.terminal = f.terminal AND fb.parcel = f.parcel AND fb.deleted = 'N'
         LEFT JOIN \`${s}\`.tb_order_sale osl
           ON osl.id = f.tb_order_id AND osl.tb_institution_id = f.tb_institution_id AND osl.terminal = f.terminal
         LEFT JOIN \`${s}\`.tb_order_service osv
           ON osv.id = f.tb_order_id AND osv.tb_institution_id = f.tb_institution_id AND osv.terminal = f.terminal
         LEFT JOIN \`${s}\`.tb_order_financial ofn
           ON ofn.id = f.tb_order_id AND ofn.tb_institution_id = f.tb_institution_id AND ofn.terminal = f.terminal
         LEFT JOIN setes_central.tb_entity e
           ON e.id = COALESCE(osl.tb_customer_id, osv.tb_customer_id, ofn.tb_entity_id)
         LEFT JOIN setes_central.tb_payment_types pt ON pt.id = f.tb_payment_types_id
        WHERE f.tb_institution_id = ? AND f.terminal = 0 AND f.deleted = 'N'
          AND COALESCE(fb.operation, 'C') <> 'D' AND COALESCE(fb.kind, '') <> 'PA'
          AND (? IS NULL OR e.nick_trade LIKE ? OR e.name_company LIKE ? OR fb.number LIKE ?)
          AND (? IS NULL OR f.dt_expiration >= ?) AND (? IS NULL OR f.dt_expiration <= ?)
     ) x
     WHERE x.balance > 0 AND x.openSlips = 0
       AND (? IS NULL OR x.customerId = ?)
     ORDER BY x.dtExpiration, x.orderId, x.parcel
     LIMIT ${OPEN_TITLES_MAX + 1}`,
    [institutionId, like, like, like, like, from, from, to, to, customerId, customerId]
  )
  return rows.map(({ openSlips, ...r }) => r) as OpenTitleRow[]
}

// ---------------------------------------------------------------------
// Ações — transação única sobre a peça compartilhada
// ---------------------------------------------------------------------

/** D-B4 (Rodada 2 do boleto, 2026-09-04): mesmo retry em deadlock do faturamento — ver `@shared/db/deadlock-retry`. */
const BANK_SLIP_DEADLOCK_ATTEMPTS = 3

/**
 * `confirm` (COB.E7.P1): o que fazer quando TUDO foi escrito e só o COMMIT voltou com erro — em geral, a conexão que caiu
 * antes da resposta. Sem ele, o erro sobe como sempre. O deadlock no COMMIT não é dúvida: o InnoDB desfez, e o retry refaz.
 */
async function inTx<T>(
  label: string, meta: Record<string, unknown>, fn: (conn: any) => Promise<T>,
  confirm?: (written: T, commitError: unknown) => Promise<T>
): Promise<T> {
  return withDeadlockRetry(label, meta, BANK_SLIP_DEADLOCK_ATTEMPTS, async () => {
    const conn = await pool.getConnection()
    let broken = false
    let written: { result: T } | null = null
    let commitError: unknown
    try {
      await conn.beginTransaction()
      written = { result: await fn(conn) }
      await conn.commit()
      return written.result
    } catch (err) {
      // o rollback que falha (conexão morta) não esconde o erro original, e a conexão quebrada não volta ao pool
      try { await conn.rollback() } catch { broken = true }
      if (!confirm || !written || isDeadlock(err)) throw err
      commitError = err
    } finally {
      if (broken) conn.destroy()
      else conn.release()
    }
    // só com a conexão já devolvida: presa, ela seguraria a trava que a confirmação espera
    return confirm(written.result, commitError)
  })
}

/** Depois de uma queda, o pool ainda pode entregar outra conexão morta: a tentativa seguinte pega outra. */
const CONFIRM_ATTEMPTS = 3

/**
 * O boleto DESTA emissão está gravado? Lê atrás da trava da linha dele: se o servidor ainda está terminando a transação
 * perdida, a leitura espera, em vez de dizer "não existe" cedo demais. O id sozinho não basta: se a emissão não ficou, o
 * mesmo id pode ser do boleto que outra pessoa emitiu em seguida.
 */
async function isSlipRecorded(
  r: IssueBankSlipResult, input: IssueBankSlipInput, schemaName: string, institutionId: number, userId: number
): Promise<boolean> {
  const conn = await pool.getConnection()
  let broken = false
  try {
    await conn.beginTransaction()
    const [mine] = await conn.query<any[]>(
      `SELECT bs.id FROM \`${schemaName}\`.tb_bank_slip bs
        WHERE bs.id = ? AND bs.tb_institution_id = ? AND bs.our_number = ? AND bs.document_number = ?
          AND bs.tb_bank_charge_agreement_id = ? AND bs.tb_user_id = ? AND bs.deleted = 'N' FOR UPDATE`,
      [r.id, institutionId, r.ourNumber, r.documentNumber, input.agreementId, userId]
    )
    if (mine.length === 0) return false
    const [links] = await conn.query<any[]>(
      `SELECT tb_order_id AS orderId, parcel FROM \`${schemaName}\`.tb_bank_slip_title
        WHERE tb_institution_id = ? AND tb_bank_slip_id = ? AND terminal = 0 AND deleted = 'N'`,
      [institutionId, r.id]
    )
    const keys = (titles: { orderId: number; parcel: number }[]) => titles.map(t => `${t.orderId}-${t.parcel}`).sort().join()
    return keys(links as any[]) === keys(input.titles)
  } finally {
    try { await conn.rollback() } catch { broken = true }
    if (broken) conn.destroy()
    else conn.release()
  }
}

/**
 * COB.E7.P1 (PM-62; molde do COB.E5.P3): o COMMIT da emissão voltou com erro, e o erro do driver não diz se o boleto ficou.
 * Tratá-lo como falha esconderia um boleto EMITIDO. Quem diz é o banco de dados, por outra conexão.
 *
 * Nenhum erro da confirmação sobe cru: um deadlock solto faria o `withDeadlockRetry` emitir de novo, e o título já emitido
 * voltaria recusado com TITLE_HAS_OPEN_SLIP.
 */
async function confirmIssue(
  r: IssueBankSlipResult, commitError: unknown, input: IssueBankSlipInput,
  schemaName: string, institutionId: number, userId: number
): Promise<IssueBankSlipResult> {
  logger.warn('Gravação da emissão do boleto voltou com erro — conferindo no banco de dados', { institutionId, slipId: r.id, err: commitError })
  for (let attempt = 1; ; attempt++) {
    let recorded: boolean
    try {
      recorded = await isSlipRecorded(r, input, schemaName, institutionId, userId)
    } catch (err) {
      // a espera de trava que estoura não se repete: seria esperar o mesmo tanto outra vez
      if (attempt >= CONFIRM_ATTEMPTS || isLockWaitTimeout(err)) throw new BankSlipIssueUnknownError(r.id, commitError, err)
      await new Promise(done => setTimeout(done, 200 * attempt))
      continue
    }
    if (recorded) return r
    throw commitError
  }
}

export function issue(
  input: IssueBankSlipInput, schemaName: string, institutionId: number, userId: number
): Promise<IssueBankSlipResult> {
  assertSchemaName(schemaName)
  return inTx('emissão de boleto', { institutionId },
    conn => issueBankSlip(conn, schemaName, institutionId, userId, input),
    (written, commitError) => confirmIssue(written, commitError, input, schemaName, institutionId, userId))
}

export function settle(
  input: SettleBankSlipInput, schemaName: string, institutionId: number, userId: number
): Promise<SettleBankSlipResult> {
  assertSchemaName(schemaName)
  return inTx('liquidação de boleto', { institutionId, slipId: input.slipId },
    conn => settleBankSlip(conn, schemaName, institutionId, userId, input))
}

export function cancel(
  id: number, note: string | null, schemaName: string, institutionId: number, userId: number
): Promise<number> {
  assertSchemaName(schemaName)
  return inTx('cancelamento de boleto', { institutionId, slipId: id },
    conn => cancelBankSlip(conn, schemaName, institutionId, userId, id, note))
}

export function reverse(
  id: number, reason: string, schemaName: string, institutionId: number, userId: number
) {
  assertSchemaName(schemaName)
  return inTx('estorno de boleto', { institutionId, slipId: id },
    conn => reverseBankSlipSettlement(conn, schemaName, institutionId, userId, id, reason))
}

/** Carteiras de cobrança para o critério "carteira" — ativas E inativas (a pesquisa é sobre histórico, D-BA42). */
export async function listAgreementSearchLookup(
  filter: string, schemaName: string, institutionId: number
): Promise<BankSlipLookupRow[]> {
  assertSchemaName(schemaName)
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT ag.id,
            CONCAT(ag.agreement, ' — ', COALESCE(${ACCOUNT_LABEL}, ''),
                   CASE WHEN ag.active = 'N' THEN ' (inativa)' ELSE '' END) AS name
       FROM \`${schemaName}\`.tb_bank_charge_agreement ag
       LEFT JOIN \`${schemaName}\`.tb_bank_account a
              ON a.id = ag.tb_bank_account_id AND a.tb_institution_id = ag.tb_institution_id
       LEFT JOIN setes_central.tb_bank b ON b.id = a.tb_bank_id
      WHERE ag.tb_institution_id = ? AND ag.deleted = 'N'
        AND (? IS NULL OR ag.agreement LIKE ? OR b.description LIKE ?)
      ORDER BY ag.active DESC, ag.agreement, ag.id
      LIMIT 50`,
    [institutionId, like, like, like]
  )
  return rows as BankSlipLookupRow[]
}
