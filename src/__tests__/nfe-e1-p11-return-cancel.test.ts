/// <reference types="jest" />
// NFE.E1.P11.T1 (PM-38; Q-NFE-P1-3 do setes-app; Q-P11-1): a nota de DEVOLUÇÃO faturada cancela no local, pela MESMA barreira da NF-e
// da venda (D-NE270): autorizada, em voo, cancelamento sem resposta e sem resposta conclusiva barram; nunca transmitida, rejeitada,
// homologação, denegada e cancelada no fisco liberam. O destino é o da venda (D3/D4/D5; Q-CA1, Q-CA5): sem registro fiscal a nota
// some e a devolução volta a 'A' (Q-P11-1: "Volta a aberta" — e refatura, `nfe-e1-p11-return-rebill.test.ts`); com registro a nota
// fica e a devolução vira 'C'. Os elos por item NÃO são tocados (D-A36: o evento C tira a devolução da conta do saldo devolvível).
// A âncora soft-deletada (D-A31) cancela igual. A venda de origem continua barrada pela devolução aberta (inclusive a reaberta) ou
// faturada, e deixa de ser barrada pela devolução 'C' (Q-P7 + D10 com `o.status <> 'C'`). Molde: `invoice-cancel.test.ts`.
import { cancelInvoice, buildCancelPlan } from '../shared/invoice'
import { CURRENT_RETURN_SQL } from '../shared/order-return'
import { rawMerchandiseRow } from '../test-setup/fiscal-voice-rows'

jest.mock('../shared/financial-settlement', () => ({ __esModule: true, findOpenCashierIdTx: jest.fn() }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFP11C1'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/bank-slip', () => ({
  __esModule: true,
  cancelBankSlip: jest.fn(),
  LAST_EVENT_KIND_SQL: (s: string, a = 'bs') => `(SELECT 'E')`,
  stateFromLastEvent: (k: string | null) => (k === 'L' ? 'settled' : k === 'C' ? 'cancelled' : 'open'),
}))
jest.mock('../shared/check', () => ({ __esModule: true, reverseCheckEvent: jest.fn(), isCheckEventCurrent: jest.fn() }))
jest.mock('../shared/commission', () => ({ __esModule: true, insertCommissions: jest.fn(), getCommissionBalanceByItem: jest.fn() }))

const fs = jest.requireMock('../shared/financial-settlement') as any
const chk = jest.requireMock('../shared/check') as any
const com = jest.requireMock('../shared/commission') as any

const RETURN = 6700           // a devolução (ordem de ajuste com âncora)
const SALE = 6600             // a venda de origem
const scope = ['setes_setes', 1, 7] as const

function fakeConn() { return { query: jest.fn() } }
beforeEach(() => {
  jest.clearAllMocks()
  com.getCommissionBalanceByItem.mockResolvedValue([])
  chk.isCheckEventCurrent.mockResolvedValue(true)
  com.insertCommissions.mockResolvedValue([1])
  fs.findOpenCashierIdTx.mockResolvedValue(5)
})

/** As 12 leituras do plano da nota do 55 (pedido F, nota viva com E), na ordem; `anchor` padrão = a da devolução. */
const PLAN_QUERIES = 12
function planQueries(conn: any, o: {
  orderId?: number; anchor?: any[]; payments?: any[]; returns?: any[]; merchandiseFiscal?: any[]
} = {}) {
  conn.query
    .mockResolvedValueOnce([[{ status: 'F' }]])                                                                  // 0 pedido
    .mockResolvedValueOnce([[{ id: o.orderId ?? RETURN, number: null, serie: '1', model: '55', value: '30.00', status: '0' }]])   // 1 nota
    .mockResolvedValueOnce([[{ lifeEvent: 1, lastEvent: 1, lastKind: 'E' }]])                                     // 2 vida
    .mockResolvedValueOnce([o.anchor ?? [{ 1: 1 }]])                                                              // 3 âncora
    .mockResolvedValueOnce([[]])                                                                                  // 4 OS?
    .mockResolvedValueOnce([[{ parcel: 1 }]])                                                                     // 5 trava do financeiro
    .mockResolvedValueOnce([[]])                                                                                  // 6 cheques R
    .mockResolvedValueOnce([o.payments ?? []])                                                                    // 7 baixas
    .mockResolvedValueOnce([[]])                                                                                  // 8 boletos
    .mockResolvedValueOnce([o.returns ?? []])                                                                     // 9 D10
    .mockResolvedValueOnce([[]])                                                                                  // 10 voz NFS-e
    .mockResolvedValueOnce([o.merchandiseFiscal ?? []])                                                           // 11 voz NF-e
}
/** Depois do plano: MAX(event)+1 devolve 2; o resto responde vazio. */
const execTail = (conn: any) =>
  conn.query.mockImplementation(async (sql: string) => (/MAX\(event\)/.test(String(sql)) ? [[{ nextEvent: 2 }]] : [[]]))
const isWrite = (sql: unknown) => /^\s*(INSERT|UPDATE|DELETE)/.test(String(sql))
const sqlsOf = (conn: any): string[] => conn.query.mock.calls.map((c: any) => String(c[0]))

const nfe = (over: any = {}) => rawMerchandiseRow({ invoiceId: RETURN, lifeEvent: 1, ...over })
const unrecorded = (over: any = {}) =>
  nfe({ authorityRecorded: 'N', lastKind: null, lastCode: null, lastEvent: null, lastDh: null, lastEventAt: null, lastSource: null, ...over })

/** Roda o cancelamento até o fim e devolve as consultas e a porta da vida que acaba. */
async function cancel(o: Parameters<typeof planQueries>[1] = {}) {
  const conn = fakeConn()
  planQueries(conn, o)
  execTail(conn)
  const port = jest.fn(async () => {
    expect(conn.query.mock.calls.filter((c: any) => isWrite(c[0]))).toEqual([])   // antes da 1ª gravação
  })
  const r = await cancelInvoice(conn as any, ...scope, { orderId: RETURN, reason: 'erro na devolução' }, port)
  return { r, conn, port, sqls: sqlsOf(conn) }
}
async function refused(o: Parameters<typeof planQueries>[1]) {
  const conn = fakeConn()
  planQueries(conn, o)
  const port = jest.fn()
  const err: any = await cancelInvoice(conn as any, ...scope, { orderId: RETURN, reason: 'erro' }, port).then(() => null, e => e)
  expect(err).toMatchObject({ statusCode: 409, code: 'INVOICE_CANCEL_BLOCKED' })
  expect(conn.query).toHaveBeenCalledTimes(PLAN_QUERIES)                       // só o plano — nada gravado
  expect(port).not.toHaveBeenCalled()
  return err
}
const fiscalOf = (err: any) => (err.fields ?? []).filter((f: any) => f.field === 'fiscal').map((f: any) => f.barrier)

/** O destino SEM registro fiscal: nota S, devolução volta a 'A', evento C, elos intocados, porta chamada uma vez. */
function expectReopened(x: Awaited<ReturnType<typeof cancel>>) {
  expect(x.r).toMatchObject({ orderId: RETURN, event: 2 })
  expect(x.port).toHaveBeenCalledTimes(1)
  expect(x.port).toHaveBeenCalledWith(x.conn, 'setes_setes', 1, RETURN)
  expect(x.sqls.some(q => /INSERT INTO `setes_setes`\.tb_invoice_event/.test(q))).toBe(true)
  expect(x.sqls.some(q => /UPDATE `setes_setes`\.tb_invoice SET deleted = 'S'/.test(q))).toBe(true)
  expect(x.sqls[x.sqls.length - 1]).toMatch(/UPDATE `setes_setes`\.tb_order SET status = 'A'/)
  expect(x.sqls.some(q => /tb_order SET status = 'C'/.test(q))).toBe(false)
  expect(x.sqls.some(q => /^\s*(UPDATE|DELETE)\b[\s\S]*tb_order_item_return/.test(q))).toBe(false)
  expect(x.sqls.some(q => /^\s*(UPDATE|DELETE)\b[\s\S]*tb_order_stock_adjust_return/.test(q))).toBe(false)
}
/** O destino COM registro fiscal: a nota fica (sem soft-delete, ramos e snapshots), evento C, devolução 'C'. */
function expectClosed(x: Awaited<ReturnType<typeof cancel>>) {
  expect(x.r).toMatchObject({ orderId: RETURN, event: 2 })
  expect(x.port).toHaveBeenCalledTimes(1)
  expect(x.sqls.some(q => /INSERT INTO `setes_setes`\.tb_invoice_event/.test(q))).toBe(true)
  expect(x.sqls.some(q => /tb_invoice SET deleted = 'S'/.test(q))).toBe(false)
  expect(x.sqls.some(q => /tb_invoice_(merchandise|service) SET deleted = 'S'/.test(q))).toBe(false)
  expect(x.sqls.some(q => /tb_order_item_(icms|icms_fcp|ipi|ii|pis|cofins|issqn|ibscbs\w*) SET deleted/.test(q))).toBe(false)
  expect(x.sqls[x.sqls.length - 1]).toMatch(/UPDATE `setes_setes`\.tb_order SET status = 'C'/)
  expect(x.sqls.some(q => /tb_order SET status = 'A'/.test(q))).toBe(false)
  expect(x.sqls.some(q => /^\s*(UPDATE|DELETE)\b[\s\S]*tb_order_item_return/.test(q))).toBe(false)
}

describe('NFE.E1.P11.T1 — cancelar a nota da devolução (barreira da NF-e, D-NE270)', () => {
  it('1. nunca transmitida: cancela; nota S, devolução volta a A, evento C, elos intocados, a porta antes da 1ª gravação', async () => {
    expectReopened(await cancel())
  })

  it('2. rejeitada (R/225): igual à nunca transmitida', async () => {
    expectReopened(await cancel({ merchandiseFiscal: [unrecorded({ lastKind: 'R', lastCode: '225', lastSource: 'P' })] }))
  })

  it('3. autorizada em produção: 409 com o bloco fiscal `authorized` do ramo de mercadoria', async () => {
    expect(fiscalOf(await refused({ merchandiseFiscal: [nfe()] }))).toEqual([{ kind: 'authorized', attempt: 1, branch: 'merchandise' }])
  })

  it('4. sem resposta conclusiva (F): 409 `unanswered`', async () => {
    expect(fiscalOf(await refused({ merchandiseFiscal: [unrecorded({ lastKind: 'F' })] })))
      .toEqual([{ kind: 'unanswered', attempt: 1, branch: 'merchandise' }])
  })

  it('4b. em voo (sem voz) e em processamento (P): 409 `in-flight`', async () => {
    for (const row of [unrecorded(), unrecorded({ lastKind: 'P' })]) {
      jest.clearAllMocks()
      expect(fiscalOf(await refused({ merchandiseFiscal: [row] }))).toEqual([{ kind: 'in-flight', attempt: 1, branch: 'merchandise' }])
    }
  })

  it('4c. autorizada em HOMOLOGAÇÃO: não barra e não é registro (Q-CA5) — cancela como a nunca transmitida', async () => {
    expectReopened(await cancel({ merchandiseFiscal: [nfe({ environment: 'H' })] }))
  })

  it('4d. denegada em produção (D/110, só nota antiga — RF-NFE-82): não barra e é registro — a nota fica e a devolução vira C', async () => {
    expectClosed(await cancel({ merchandiseFiscal: [nfe({ lastKind: 'D', lastCode: '110' })] }))
  })

  it('4e. cancelamento sem resposta (K): 409 `cancel-in-flight`', async () => {
    expect(fiscalOf(await refused({ merchandiseFiscal: [nfe({ lastKind: 'K' })] })))
      .toEqual([{ kind: 'cancel-in-flight', attempt: 1, branch: 'merchandise' }])
  })

  it('5. cancelada no fisco (C/135 e C/155, produção): cancela; a nota FICA com o evento C e a devolução vira C', async () => {
    for (const code of ['135', '155']) {
      jest.clearAllMocks()
      expectClosed(await cancel({ merchandiseFiscal: [nfe({ lastKind: 'C', lastCode: code })] }))
    }
  })

  it('6. âncora SOFT-DELETADA com a ordem viva (D-A31): lida e travada sem o filtro `deleted`, e o cancelamento segue até o evento C', async () => {
    const x = await cancel({ anchor: [{ 1: 1 }] })
    expect(x.sqls[3]).toMatch(/FROM `setes_setes`\.tb_order_stock_adjust_return/)
    expect(x.sqls[3]).not.toMatch(/deleted/)
    expect(x.sqls[3]).toMatch(/FOR UPDATE/)
    expectReopened(x)
  })

  it('7. comissão: a devolução com comissão NEGATIVA gera a compensação POSITIVA', async () => {
    com.getCommissionBalanceByItem.mockResolvedValueOnce([
      { orderItemId: 1, orderItemKind: 'P', salesmanId: 3, customerId: 209, aliq: 5, balance: -12.5 },
    ])
    const x = await cancel()
    expect(x.r.commissionsCompensated).toBe(1)
    expect(com.insertCommissions.mock.calls[0][3]).toEqual([expect.objectContaining({
      kind: 'F', orderId: RETURN, orderItemId: 1, value: 12.5, aliq: 5,
    })])
  })

  it('8. títulos: o título aberto da devolução é soft-deletado; o título BAIXADO barra (D2)', async () => {
    const x = await cancel()
    const after = x.sqls.slice(PLAN_QUERIES)
    expect(after[0]).toMatch(/UPDATE `setes_setes`\.tb_financial SET deleted = 'S'/)
    expect(after[1]).toMatch(/tb_financial_bills SET deleted = 'S'/)
    jest.clearAllMocks()
    const err = await refused({ payments: [{ parcel: 1, event: 1, paidValue: '30.00' }] })
    expect(err.fields).toEqual([expect.objectContaining({ field: 'title', ref: `${RETURN}/1` })])
  })
})

describe('NFE.E1.P11 — a venda de origem e o saldo devolvível', () => {
  it('9. D10: a devolução viva barra a venda só se não for C (o status nulo barra) — o SQL tem `COALESCE(o.status, \'\') <> \'C\'`, e o bloco traz o número da tela', async () => {
    const conn = fakeConn()
    planQueries(conn, { orderId: SALE, anchor: [], returns: [{ id: RETURN, number: '412' }] })
    const plan = await buildCancelPlan(conn as any, 'setes_setes', 1, SALE)
    const d10 = sqlsOf(conn)[9].replace(/\s+/g, ' ')
    expect(d10).toMatch(/FROM `setes_setes`\.tb_order_stock_adjust_return r JOIN `setes_setes`\.tb_order o ON o\.id = r\.id .* AND o\.deleted = 'N' AND COALESCE\(o\.status, ''\) <> 'C' WHERE .* FOR UPDATE/)
    expect(plan.blocks).toEqual([expect.objectContaining({
      field: 'return', ref: String(RETURN), message: 'Devolução 412 aponta para esta nota — cancele a devolução antes',
    })])
  })

  it('10. saldo: a `CURRENT_RETURN_SQL` tira da conta a ordem morta e a nota cujo último evento é C (D-A36) — nada é reescrito', () => {
    const sql = CURRENT_RETURN_SQL('setes_x', 'r').replace(/\s+/g, ' ')
    expect(sql).toMatch(/FROM `setes_x`\.tb_order adj WHERE adj\.id = r\.tb_order_id .* AND adj\.deleted = 'N'\)/)
    expect(sql).toMatch(/SELECT lv\.last_kind FROM `setes_x`\.vw_invoice_life lv .*lv\.tb_invoice_id = r\.tb_order_id .*\), 'E'\) <> 'C'$/)
  })
})
