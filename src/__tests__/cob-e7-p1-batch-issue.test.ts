/// <reference types="jest" />
// COB.E7.P1.T2 (PM-62; Q-DW2 "Criar o lote", Valdo 2026-12-30): emitir de uma vez os boletos dos títulos escolhidos. O lote
// não tem regra de emissão própria: cada título passa pela emissão de hoje, e cada desfecho vira uma linha do relatório.
//
// Entram pela rota, com `issueBankSlip`, `retargetTitleCharge` e `withDeadlockRetry` verdadeiros sobre o banco dublado.
import request from 'supertest'
import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { bankSlipsApp } from '../test-setup/bank-slips-app'
import { BankSlipBatchDb, connectionLost, deadlock, lockWait } from '../test-setup/bank-slip-batch-db'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REF1'), recordCrash: jest.fn(async () => {}),
}))
// a baixa financeira tem os testes dela: aqui importa a transação do boleto em volta
jest.mock('../shared/financial-settlement/settlement-batch', () => ({
  __esModule: true, ...jest.requireActual('../shared/financial-settlement/settlement-batch'),
  settleBatchTx: jest.fn(async () => ({ settledCode: 50, statementId: 60, totalValue: 100, titles: 1, paOrders: 0 })),
}))

const db = new BankSlipBatchDb()
const app = bankSlipsApp()
afterEach(() => { expect(db.badReturns()).toEqual([]) })
beforeEach(() => {
  jest.clearAllMocks()
  db.reset()
  ;(pool as any).query.mockImplementation(db.pool.query)
  ;(pool as any).getConnection.mockImplementation(db.pool.getConnection)
})

const ref = (orderId: number, parcel = 1) => ({ orderId, parcel })
const post = (body: unknown) => request(app).post('/api/bank-slips/batch-issue').send(body as any)
const batch = async (orderIds: number[], over: Record<string, unknown> = {}) => {
  const r = await post({ agreementId: 3, titles: orderIds.map(id => ref(id)), ...over })
  expect([r.status, r.body.ok]).toEqual([200, true])
  return r.body.data
}
const counters = (d: any) => ({ requested: d.requested, issued: d.issued, refused: d.refused, retry: d.retry, unconfirmed: d.unconfirmed })
/** Nenhuma conexão esquecida: cada uma foi devolvida ou destruída, uma vez. */
const allReturned = () => db.connections.map(c => c.release.mock.calls.length + c.destroy.mock.calls.length)
const UNCONFIRMED = {
  outcome: 'unconfirmed', code: 'BANK_SLIP_ISSUE_UNCONFIRMED',
  error: 'Não deu para confirmar se o boleto deste título foi emitido: a conexão com o banco de dados caiu na hora de gravar. '
    + 'Repita o título: se o boleto já existir, a resposta traz o número dele',
}

describe('COB.E7.P1.T2 — um boleto por título, e o relatório diz o que houve com cada um', () => {
  it('3 títulos de 3 clientes viram 3 boletos, cada um com o vencimento e o valor do seu título', async () => {
    db.title({ orderId: 10, customerId: 901, value: 250, dtExpiration: '2099-02-10' })
      .title({ orderId: 11, customerId: 902, value: 90.5, dtExpiration: '2099-02-15' })
      .title({ orderId: 12, customerId: 903, value: 33, dtExpiration: '2099-03-01' })
    const d = await batch([10, 11, 12])
    expect(d).toEqual({
      requested: 3, issued: 3, refused: 0, retry: 0, unconfirmed: 0, stoppedBy: null, retryAfterSeconds: null,
      results: [
        { orderId: 10, parcel: 1, outcome: 'issued', slipId: 1, ourNumber: '1000', documentNumber: '10-1', value: 250, dtExpiration: '2099-02-10' },
        { orderId: 11, parcel: 1, outcome: 'issued', slipId: 2, ourNumber: '1001', documentNumber: '11-1', value: 90.5, dtExpiration: '2099-02-15' },
        { orderId: 12, parcel: 1, outcome: 'issued', slipId: 3, ourNumber: '1002', documentNumber: '12-1', value: 33, dtExpiration: '2099-03-01' },
      ],
    })
    expect(db.rows('tb_bank_slip_title').map(t => [t.tb_bank_slip_id, t.tb_order_id])).toEqual([[1, 10], [2, 11], [3, 12]])
    expect(db.rows('tb_bank_slip_event').map(e => [e.tb_bank_slip_id, e.kind, e.source, e.tb_user_id])).toEqual([[1, 'E', 'M', 7], [2, 'E', 'M', 7], [3, 'E', 'M', 7]])
    expect(allReturned()).toEqual([1, 1, 1])
  })

  it('dois títulos do MESMO cliente viram dois boletos: juntar é da emissão agrupada', async () => {
    db.title({ orderId: 10, customerId: 901 }).title({ orderId: 10, parcel: 2, customerId: 901 })
    const d = await batch([], { titles: [ref(10), ref(10, 2)] })
    expect(d.results.map((r: any) => [r.parcel, r.slipId, r.documentNumber])).toEqual([[1, 1, '10-1'], [2, 2, '10-2']])
  })

  it('a pagar, quitado, inexistente e com boleto vigente saem recusados com o código de hoje, e os outros seguem', async () => {
    db.title({ orderId: 10, operation: 'D' }).title({ orderId: 11, paid: 100 }).title({ orderId: 13 }).title({ orderId: 14 })
    await batch([13])
    const d = await batch([10, 11, 12, 13, 14])
    expect(counters(d)).toEqual({ requested: 5, issued: 1, refused: 4, retry: 0, unconfirmed: 0 })
    expect(d.results).toEqual([
      { orderId: 10, parcel: 1, outcome: 'refused', code: 'TITLE_NOT_RECEIVABLE', error: 'Título 10/1 é a pagar — boleto só cobra recebíveis' },
      { orderId: 11, parcel: 1, outcome: 'refused', code: 'TITLE_SETTLED', error: 'Título 11/1 já está quitado' },
      { orderId: 12, parcel: 1, outcome: 'refused', code: 'TITLE_NOT_FOUND', error: 'Título 12/1 não encontrado' },
      { orderId: 13, parcel: 1, outcome: 'refused', code: 'TITLE_HAS_OPEN_SLIP', error: 'Título 13/1 já tem o boleto 1 vigente' },
      expect.objectContaining({ orderId: 14, outcome: 'issued', slipId: 2 }),
    ])
  })

  it('a recusa com campo traz o campo: duas formas de boleto e nenhuma escolhida; escolhida, emite e destina o título', async () => {
    db.slipTypes = [{ id: 6, description: 'Boleto' }, { id: 8, description: 'Boleto Inter' }]
    db.title({ orderId: 10, paymentTypeId: 1 })
    const d = await batch([10])
    expect(d.results[0]).toMatchObject({
      outcome: 'refused', code: 'BANK_SLIP_PAYMENT_TYPE_AMBIGUOUS',
      fields: [{ field: 'paymentTypeId', message: '6 - Boleto' }, { field: 'paymentTypeId', message: '8 - Boleto Inter' }],
    })
    expect((await batch([10], { paymentTypeId: 8 })).issued).toBe(1)
    expect(db.rows('tb_financial')[0].tb_payment_types_id).toBe(8)
  })

  it('título repetido no corpo conta uma vez, na posição da primeira', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    const d = await batch([11, 10, 11])
    expect(counters(d)).toEqual({ requested: 2, issued: 2, refused: 0, retry: 0, unconfirmed: 0 })
    expect(d.results.map((r: any) => r.orderId)).toEqual([11, 10])
  })

  it('carteira que não existe: 200, e todas as linhas dizem o mesmo motivo', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    const d = await batch([10, 11], { agreementId: 99 })
    expect(d.results.map((r: any) => [r.outcome, r.code])).toEqual([['refused', 'AGREEMENT_NOT_FOUND'], ['refused', 'AGREEMENT_NOT_FOUND']])
  })

  it.each([
    ['sem títulos', { agreementId: 3, titles: [] }, 'titles'],
    ['vencimento no corpo (o lote usa o de cada título)', { agreementId: 3, titles: [ref(10)], dtExpiration: '2099-02-10' }, '(body)'],
    ['vencimento no título', { agreementId: 3, titles: [{ ...ref(10), dtExpiration: '2099-02-10' }] }, 'titles.0'],
    ['sem carteira', { titles: [ref(10)] }, 'agreementId'],
  ])('corpo inválido é 400, e nada é tentado: %s', async (_name, body, field) => {
    db.title({ orderId: 10 })
    const r = await post(body)
    expect([r.status, r.body.code, r.body.fields[0].field]).toEqual([400, 'VALIDATION_FAILED', field])
    expect(db.connections).toHaveLength(0)
  })

  it('o log do lote leva os contadores, e nenhum dado de título', async () => {
    db.title({ orderId: 10 })
    await batch([10, 11])
    expect((logger.info as jest.Mock).mock.calls).toEqual([['Lote de emissão de boletos', {
      institutionId: 1, requested: 2, issued: 1, refused: 1, retry: 0, unconfirmed: 0, stoppedBy: null,
    }]])
  })
})

describe('COB.E7.P1.T2 — falha que não é recusa: o lote segue e manda repetir', () => {
  it('título em uso por outra pessoa sai `retry`, e os outros são emitidos', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 }).title({ orderId: 12 })
    db.onQuery = (sql, params) => { if (/INNER JOIN `setes_setes`\.tb_financial_bills b/.test(sql) && params[1] === 11) throw lockWait() }
    const d = await batch([10, 11, 12])
    expect(d.results.map((r: any) => r.outcome)).toEqual(['issued', 'retry', 'issued'])
    expect(d.results[1]).toEqual({ orderId: 11, parcel: 1, outcome: 'retry', code: 'RESOURCE_BUSY', error: 'Registro em uso por outra operação — tente novamente' })
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('o banco de dados cai antes de gravar: `retry`, sem a mensagem dele na linha e com o erro no log', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    db.onQuery = (sql, _p, conn) => { if (/INSERT INTO .*tb_bank_slip_event/.test(sql.replace(/\s+/g, ' ')) && conn === 0) throw connectionLost() }
    const d = await batch([10, 11])
    expect(d.results[0]).toEqual({ orderId: 10, parcel: 1, outcome: 'retry', code: 'INTERNAL_ERROR', error: 'Falha técnica ao emitir este boleto: nada foi gravado. Tente de novo' })
    expect(d.results[1].outcome).toBe('issued')
    expect(JSON.stringify(d)).not.toMatch(/Connection lost/)
    expect((logger.error as jest.Mock).mock.calls[0][1]).toMatchObject({ institutionId: 1, orderId: 10, parcel: 1, err: expect.objectContaining({ code: 'PROTOCOL_CONNECTION_LOST' }) })
    // a conexão morta não volta ao pool
    expect([db.connections[0].destroy.mock.calls.length, db.connections[0].release.mock.calls.length]).toEqual([1, 0])
  })

  it('o banco de dados não entrega conexão para um título: só ele sai `retry`', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    db.onConnect = n => { if (n === 1) throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:3306'), { code: 'ECONNREFUSED' }) }
    const d = await batch([10, 11])
    expect(d.results.map((r: any) => r.outcome)).toEqual(['retry', 'issued'])
    expect(JSON.stringify(d)).not.toMatch(/ECONNREFUSED|10\.0\.0\.9/)
  })
})

describe('COB.E7.P1.T2 — a resposta da gravação se perdeu: quem diz se o boleto existe é o banco de dados', () => {
  const single = (body: Record<string, unknown> = {}) => request(app).post('/api/bank-slips').send({ agreementId: 3, titles: [ref(10)], ...body })
  /** A resposta do COMMIT da conexão `conn` se perde: gravou (`after`) ou não (`before`). */
  const loseCommit = (moment: 'before' | 'after', conn = 0, err: () => Error = connectionLost) => {
    db.onCommit = (m, c) => { if (m === moment && c === conn) throw err() }
  }

  it('gravou e a conexão caiu: sai `issued`, no lote', async () => {
    db.title({ orderId: 10, value: 250 }).title({ orderId: 11 })
    loseCommit('after')
    const d = await batch([10, 11])
    expect(d.results[0]).toEqual({ orderId: 10, parcel: 1, outcome: 'issued', slipId: 1, ourNumber: '1000', documentNumber: '10-1', value: 250, dtExpiration: '2099-02-10' })
    expect(d.results[1].outcome).toBe('issued')
    expect(db.openSlipsOf(10)).toEqual([1])
    expect(allReturned()).toEqual([1, 1, 1])
  })

  it('gravou e a conexão caiu: sai 201, na emissão individual', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    const r = await single()
    expect([r.status, r.body.data]).toEqual([201, { id: 1, ourNumber: '1000', documentNumber: '10-1', value: 100, dtExpiration: '2099-02-10', titles: 1 }])
  })

  it('a conexão caiu ANTES de gravar: `retry`, e o título segue sem boleto', async () => {
    db.title({ orderId: 10 })
    loseCommit('before')
    const d = await batch([10])
    expect(d.results[0]).toMatchObject({ outcome: 'retry', code: 'INTERNAL_ERROR' })
    expect(db.rows('tb_bank_slip')).toEqual([])
  })

  it('outro erro no COMMIT, com a conexão viva, também é conferido', async () => {
    db.title({ orderId: 10 })
    loseCommit('after', 0, () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
    expect((await batch([10])).issued).toBe(1)
  })

  it('a conferência é por OUTRA conexão, atrás da trava do boleto, e só começa com a primeira já devolvida', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    let free = -1
    db.onConnect = n => { if (n === 2) free = allReturned()[0] }
    await batch([10])
    expect(free).toBe(1)
    const reads = db.log.filter(l => l.conn === 1)
    expect(reads[0].sql).toMatch(/FROM `setes_setes`\.tb_bank_slip bs[\s\S]*FOR UPDATE$/)
    expect(reads.every(l => /^\s*SELECT/.test(l.sql))).toBe(true)
    expect(db.connections[1].commit).not.toHaveBeenCalled()
  })

  it.each([
    ['outro nosso número', (b: any) => { b.our_number = '9999' }],
    ['outro documento', (b: any) => { b.document_number = '77-1' }],
    ['outra carteira', (b: any) => { b.tb_bank_charge_agreement_id = 4 }],
    ['outra pessoa', (b: any) => { b.tb_user_id = 8 }],
    ['outra empresa', (b: any) => { b.tb_institution_id = 2 }],
  ])('o boleto com o mesmo id, mas com %s, é de outra emissão: não é o meu', async (_name, change) => {
    db.title({ orderId: 10 })
    db.onCommit = (m, c) => { if (m === 'after' && c === 0) { db.edit('tb_bank_slip', rows => change(rows[0])); throw connectionLost() } }
    expect((await batch([10])).results[0].outcome).toBe('retry')
  })

  it('o boleto com o mesmo id, mas de outro título, também não é o meu', async () => {
    db.title({ orderId: 10 })
    db.onCommit = (m, c) => { if (m === 'after' && c === 0) { db.edit('tb_bank_slip_title', rows => { rows[0].tb_order_id = 77 }); throw connectionLost() } }
    expect((await batch([10])).results[0].outcome).toBe('retry')
  })

  it('o agrupado também é conferido, pelos títulos dele', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    loseCommit('after')
    const r = await single({ titles: [ref(11), ref(10)], dtExpiration: '2099-02-20' })
    expect([r.status, r.body.data.titles, r.body.data.documentNumber]).toEqual([201, 2, '1'])
  })

  it('o banco de dados não responde à conferência: `unconfirmed` no lote, depois de três tentativas, e o lote segue', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    loseCommit('after')
    db.onConnect = n => { if (n >= 2 && n <= 4) throw connectionLost() }
    const d = await batch([10, 11])
    expect(d.results[0]).toEqual({ orderId: 10, parcel: 1, ...UNCONFIRMED })
    expect(counters(d)).toEqual({ requested: 2, issued: 1, refused: 0, retry: 0, unconfirmed: 1 })
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ orderId: 10, err: expect.objectContaining({ name: 'BankSlipIssueUnknownError' }) }))
  })

  it('sem confirmação, a emissão individual segue no 500 de hoje', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    db.onConnect = n => { if (n >= 2) throw connectionLost() }
    const r = await single()
    expect([r.status, r.body]).toEqual([500, { error: 'Erro interno', code: 'INTERNAL', ref: 'REF1' }])
  })

  it('a conferência que falha uma vez e responde na segunda vale', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    db.onConnect = n => { if (n === 2) throw connectionLost() }
    expect((await batch([10])).issued).toBe(1)
  })

  it('espera de trava estourada na conferência não se repete: `unconfirmed`, e não "em uso"', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    db.onQuery = (_s, _p, conn) => { if (conn === 1) throw lockWait() }
    expect((await batch([10])).results[0]).toMatchObject(UNCONFIRMED)
    expect(db.connections).toHaveLength(2)
    expect(allReturned()).toEqual([1, 1])
  })

  it('deadlock na conferência não emite de novo: o boleto é um só', async () => {
    db.title({ orderId: 10 })
    loseCommit('after')
    db.onQuery = (_s, _p, conn) => { if (conn !== undefined && conn >= 1) throw deadlock() }
    expect((await batch([10])).results[0]).toMatchObject(UNCONFIRMED)
    expect(db.rows('tb_bank_slip')).toHaveLength(1)
    expect(db.log.filter(l => /INSERT INTO `setes_setes`\.tb_bank_slip\s/.test(l.sql))).toHaveLength(1)
  })

  it('deadlock no próprio COMMIT segue repetido, como hoje: nada foi gravado, e o boleto é um só', async () => {
    db.title({ orderId: 10 })
    loseCommit('before', 0, deadlock)
    expect((await batch([10])).issued).toBe(1)
    expect(db.rows('tb_bank_slip')).toHaveLength(1)
    expect(db.log.some(l => /tb_bank_slip bs/.test(l.sql) && /our_number = \?/.test(l.sql))).toBe(false)
  })
})

describe('COB.E7.P1.T2 (guarda) — a emissão individual e as outras ações respondem como hoje', () => {
  it('a individual: 201 com os dados do boleto, e a recusa com o status dela', async () => {
    db.title({ orderId: 10 })
    const body = { agreementId: 3, titles: [ref(10)], dtExpiration: '2099-05-05' }
    const ok = await request(app).post('/api/bank-slips').send(body)
    expect([ok.status, ok.body.data.dtExpiration]).toEqual([201, '2099-05-05'])
    const again = await request(app).post('/api/bank-slips').send(body)
    expect([again.status, again.body]).toEqual([409, { error: 'Título 10/1 já tem o boleto 1 vigente', code: 'TITLE_HAS_OPEN_SLIP' }])
  })

  it('o erro do rollback não esconde mais o original: a recusa sai com o motivo, e a conexão quebrada é destruída', async () => {
    db.title({ orderId: 10, paid: 100 })
    const getConnection = (pool as any).getConnection as jest.Mock
    getConnection.mockImplementation(async () => {
      const c = await db.pool.getConnection()
      c.rollback.mockRejectedValue(new Error('rollback falhou'))
      return c
    })
    const r = await request(app).post('/api/bank-slips').send({ agreementId: 3, titles: [ref(10)] })
    expect([r.status, r.body.code]).toEqual([409, 'TITLE_SETTLED'])
    expect([db.connections[0].destroy.mock.calls.length, db.connections[0].release.mock.calls.length]).toEqual([1, 0])
  })
})

describe('COB.E7.P1.T2 (guarda) — liquidar, cancelar e estornar respondem como hoje', () => {
  const settled = (id: number) => db.slip({ id }).edit('tb_bank_slip_event', rows => rows.push({
    tb_institution_id: 1, tb_bank_slip_id: id, event: 2, kind: 'L', settled_code: 50, deleted: 'N',
  }))
  const ACTIONS: [string, () => unknown, object, string][] = [
    ['settle', () => db.slip({ id: 262 }), { paidValue: 100, dtPayment: '2026-12-30' }, 'EL'],
    ['cancel', () => db.slip({ id: 262 }), {}, 'EC'],
    ['reverse', () => settled(262), { reason: 'engano' }, 'ELX'],
  ]
  const kinds = () => db.rows('tb_bank_slip_event').map(e => e.kind).join('')

  it.each(ACTIONS)('%s: grava o evento e responde 201', async (action, seed, body, after) => {
    seed()
    const r = await request(app).post(`/api/bank-slips/262/${action}`).send(body)
    expect([r.status, r.body.ok, kinds()]).toEqual([201, true, after])
  })

  it.each(ACTIONS)('%s: a resposta da gravação se perdeu, e o erro sobe como hoje, sem conferência', async (action, seed, body) => {
    seed()
    db.onCommit = m => { if (m === 'after') throw connectionLost() }
    const r = await request(app).post(`/api/bank-slips/262/${action}`).send(body)
    expect([r.status, r.body.code, db.connections.length]).toEqual([500, 'INTERNAL', 1])
    const raised = (logger.error as jest.Mock).mock.calls.map(c => JSON.stringify(c, (_k, v) => (v instanceof Error ? v.message : v))).join()
    expect(raised).toMatch(/Connection lost/)
  })
})

describe('COB.E7.P1.T4 — os limites do lote de emissão', () => {
  it('passados 20 segundos, nenhum título novo começa: os que faltam saem `retry`, com `time`', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 }).title({ orderId: 12 })
    const start = Date.now()
    const now = jest.spyOn(Date, 'now')
    try {
      db.onCommit = m => { if (m === 'after') now.mockReturnValue(start + 25_000) }
      const d = await batch([10, 11, 12])
      expect(d).toMatchObject({ requested: 3, issued: 1, retry: 2, stoppedBy: 'time', retryAfterSeconds: null })
      expect(d.results[1]).toEqual({ orderId: 11, parcel: 1, outcome: 'retry', code: 'BATCH_STOPPED', error: 'Título não tentado: o tempo desta chamada acabou' })
      expect(db.connections).toHaveLength(1)
    } finally { now.mockRestore() }
  })

  it('50 títulos passam; 51 é 400, e nada é emitido', async () => {
    const titles = Array.from({ length: 51 }, (_, i) => { db.title({ orderId: 100 + i }); return ref(100 + i) })
    const r = await post({ agreementId: 3, titles })
    expect([r.status, r.body.fields[0].field, db.connections.length]).toEqual([400, 'titles', 0])
    expect((await post({ agreementId: 3, titles: titles.slice(0, 50) })).body.data.issued).toBe(50)
  })

  it('repetir o mesmo bloco inteiro não emite de novo (guarda)', async () => {
    db.title({ orderId: 10 }).title({ orderId: 11 })
    await batch([10, 11])
    const again = await batch([10, 11])
    expect(again.results.map((r: any) => r.code)).toEqual(['TITLE_HAS_OPEN_SLIP', 'TITLE_HAS_OPEN_SLIP'])
    expect([db.openSlipsOf(10).length, db.openSlipsOf(11).length]).toEqual([1, 1])
  })
})
