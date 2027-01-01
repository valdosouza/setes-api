/// <reference types="jest" />
// COB.E5.P2 (Q-R5.1, Valdo 2026-11-03: abortar no 1º ocupado): toda ordem do lote começa pela MESMA trava, a da
// institution (`lockInstitutionCounters`). Com ela presa, cada ordem do bloco esperava 10 s, duas vezes, para perder —
// um bloco de 50 levava ~18 minutos. Agora a 1ª espera que estoura nessa trava para o lote: as ordens seguintes voltam
// `retryable`, sem passada extra e sem espera. A ordem presa por OUTRO motivo segue com a passada extra da D25.
//
// Entram pela porta pública do lote, com `generateInvoice`, `lockInstitutionCounters` e `withDeadlockRetry`
// verdadeiros sobre uma conexão dublada. Não há relógio aqui: a prova é CONTAR as tentativas da trava.
import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { operationNow } from '../shared/time-zone'
import { setLockWaitSupported } from '../shared/db/counters'
import { batchInvoice } from '../modules/service-orders/service-orders.controller'
import { invoiceOrderBatch } from '../modules/service-orders/service-orders.service'
import { ServiceOrderBatchDb, fact, scope, lockWait, deadlock } from '../test-setup/service-order-batch-db'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({
  __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))
jest.mock('../shared/service-ibscbs-declaration', () => ({
  __esModule: true,
  declareServiceIbscbs: jest.fn().mockResolvedValue({ group: null, nbs: null, omitted: ['not-classified'] }),
  previewServiceIbscbs: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/invoice-series', () => ({ __esModule: true, invoiceSerieFor: jest.fn().mockResolvedValue('1') }))
jest.mock('../shared/invoice', () => ({
  __esModule: true, issueInvoice: jest.fn(async () => ({ invoiceNumber: '12', event: 1 })),
}))
jest.mock('../shared/title-automation', () => ({
  __esModule: true,
  applyTitleAutomation: jest.fn().mockResolvedValue({ autoSettled: 0, bankSlipsIssued: 1, chargeable: 1 }),
  resolveTitleAutomationConfig: jest.fn().mockResolvedValue({ autoBankSlip: false }),
}))
jest.mock('../shared/order-billing', () => ({ __esModule: true, upsertOrderBilling: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../shared/order-installment', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/order-installment'),
  assertPaymentRules: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/service-tax-rule', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/service-tax-rule'),
  resolveServiceTaxRule: jest.fn(async () => ({
    id: 2, cityId: 4004, cityName: 'CURITIBA', serviceListId: '1.02', aliq: 5, municipalCode: '0102', nationalCode: '010201', active: 'S',
  })),
}))
jest.mock('../shared/entity', () => ({
  __esModule: true, getEntityFiscalFull: jest.fn(async () => ({ addresses: [{ main: 'S', tbCityId: 4004 }] })),
}))
jest.mock('../shared/entity-tax/entity-tax.repository', () => ({ __esModule: true, getEntityTax: jest.fn().mockResolvedValue(null) }))

const db = new ServiceOrderBatchDb()
const BUSY = 'Registro em uso por outra operação — tente novamente'
const NOT_ATTEMPTED = 'Ordem não tentada: o lote parou porque outra operação da empresa está em andamento'
const ids = (n: number, from = 10) => Array.from({ length: n }, (_, i) => from + i)

/** Lote com as condições no corpo (o caso comum do override). */
const batch = (orderIds: number[], over: Record<string, unknown> = {}) =>
  invoiceOrderBatch({ orderIds, parcels: 1, dtExpiration: '2026-10-05', paymentTypeId: 6, ...over } as any, scope)

beforeEach(() => {
  jest.clearAllMocks()
  db.reset()
  setLockWaitSupported(true)                                   // o modo de produção (MariaDB ≥ 10.3): FOR UPDATE WAIT 10
  ;((pool as any).query as jest.Mock).mockImplementation(db.pool.query)
  ;((pool as any).getConnection as jest.Mock).mockImplementation(db.pool.getConnection)
})

describe('COB.E5.P2 — a trava da empresa para o lote', () => {
  it('presa já na 1ª de 50 ordens → UMA espera só, e as 50 voltam para tentar de novo', async () => {
    db.onInstitutionLock = () => { throw lockWait() }

    const r = await batch(ids(50))

    expect(db.institutionLocks).toBe(1)                        // nem as outras 49, nem a passada extra
    expect(r).toMatchObject({ requested: 50, invoiced: 0, failed: 50, retryable: 50 })
    expect(r.results.map(x => x.orderId)).toEqual(ids(50))
    expect(r.results[0]).toEqual({                             // a que esbarrou: foi tentada, e diz o que teria usado
      orderId: 10, ok: false, code: 'RESOURCE_BUSY', retryable: true, error: BUSY, dtExpiration: '2026-10-05', paymentTypeId: 6,
    })
    for (const row of r.results.slice(1)) {                    // as outras nem foram tentadas — e a linha diz isso
      expect(row).toEqual({ orderId: row.orderId, ok: false, code: 'RESOURCE_BUSY', retryable: true, error: NOT_ATTEMPTED })
    }
    expect(logger.error).not.toHaveBeenCalled()                // contenção não é falha técnica
  })

  it('presa na 3ª → as duas primeiras ficam FATURADAS, e da 3ª em diante voltam', async () => {
    db.onInstitutionLock = attempt => { if (attempt >= 3) throw lockWait() }

    const r = await batch(ids(5))

    expect(db.institutionLocks).toBe(3)
    expect(db.commits).toBe(2)
    expect(r).toMatchObject({ requested: 5, invoiced: 2, failed: 3, retryable: 3 })
    expect(r.results.map(x => [x.orderId, x.ok, x.error])).toEqual([
      [10, true, undefined], [11, true, undefined], [12, false, BUSY], [13, false, NOT_ATTEMPTED], [14, false, NOT_ATTEMPTED],
    ])
    for (const row of r.results.slice(0, 2)) expect(row.retryable).toBeUndefined()
  })

  it('a não tentada não lê nada do banco: nem se existe, nem as condições', async () => {
    db.facts = ids(3).map(id => fact({ tb_order_id: id }))
    db.onInstitutionLock = () => { throw lockWait() }

    const r = await batch(ids(3), { dtExpiration: undefined, paymentTypeId: undefined })

    expect(r).toMatchObject({ failed: 3, retryable: 3 })
    const touched = new Set(db.log.flatMap(q => q.params.filter(p => ids(3).includes(p))))
    expect([...touched]).toEqual([10])
  })

  it('ordem presa ANTES por outro motivo perde a passada extra: ela esperaria a mesma trava', async () => {
    db.onOrderLock = orderId => { if (orderId === 10) throw lockWait() }
    db.onInstitutionLock = attempt => { if (attempt >= 3) throw lockWait() }

    const r = await batch(ids(4))

    expect(db.institutionLocks).toBe(3)                        // 10, 11 e 12; nenhuma volta à 10
    expect(r).toMatchObject({ invoiced: 1, failed: 3, retryable: 3 })
    expect(r.results.map(x => [x.orderId, x.retryable, x.error])).toEqual([
      [10, true, BUSY], [11, undefined, undefined], [12, true, BUSY], [13, true, NOT_ATTEMPTED],
    ])
  })

  it('a presa antes com texto PRÓPRIO (cliente trocado no meio) conserva o motivo dela', async () => {
    db.customerOf = (orderId, via) => (orderId === 10 && via === 'conn' ? 999 : 263)
    db.onInstitutionLock = attempt => { if (attempt >= 2) throw lockWait() }

    const r = await batch(ids(3))

    expect(r.results.map(x => [x.orderId, x.code, x.retryable, x.error])).toEqual([
      [10, 'RESOURCE_BUSY', true, 'Cliente da OS mudou durante o faturamento — tente de novo'],
      [11, 'RESOURCE_BUSY', true, BUSY],
      [12, 'RESOURCE_BUSY', true, NOT_ATTEMPTED],
    ])
  })

  it('o log do lote conta as `retryable`: um bloco parado não parece um bloco de recusas', async () => {
    db.onInstitutionLock = () => { throw lockWait() }
    const res = { json: jest.fn(), status: jest.fn().mockReturnThis() }
    const req = {
      body: { orderIds: [10, 11], dtExpiration: '2026-10-05', paymentTypeId: 6 },
      institution: { schemaName: scope.schemaName, institutionId: scope.institutionId, userId: scope.userId },
    }

    await batchInvoice(req as any, res as any)

    expect(res.json).toHaveBeenCalledWith({ ok: true, data: expect.objectContaining({ failed: 2, retryable: 2 }) })
    expect(logger.info).toHaveBeenCalledWith('Lote de faturamento de OS', {
      institutionId: 1, requested: 2, invoiced: 0, failed: 2, retryable: 2, unconfirmed: 0,
    })
  })

  it('recusada por regra antes da trava fica como estava, sem `retryable`', async () => {
    db.missingOrders.add(10)
    db.onInstitutionLock = () => { throw lockWait() }

    const r = await batch(ids(3))

    expect(r.results[0]).toEqual({ orderId: 10, ok: false, code: 'ORDER_NOT_FOUND', error: 'Ordem de serviço 10 não encontrada' })
    expect(r).toMatchObject({ failed: 3, retryable: 2 })
  })

  it('presa DURANTE a passada extra → a passada para; todas foram tentadas, então nenhuma sai como "não tentada"', async () => {
    db.onOrderLock = orderId => { if (orderId !== 12) throw lockWait() }
    db.onInstitutionLock = attempt => { if (attempt >= 4) throw lockWait() }   // 3 da 1ª passada; a 4ª é a volta à 10

    const r = await batch(ids(3))

    expect(db.institutionLocks).toBe(4)                        // a 11 não volta
    expect(r.results.map(x => [x.orderId, x.ok, x.retryable, x.error])).toEqual([
      [10, false, true, BUSY], [11, false, true, BUSY], [12, true, undefined, undefined],
    ])
  })

  it('o bloco seguinte é outra requisição: a parada de um não sobra para o outro', async () => {
    db.onInstitutionLock = attempt => { if (attempt === 1) throw lockWait() }

    const blocked = await batch([10, 11])
    const next = await batch([12, 13])

    expect(blocked).toMatchObject({ invoiced: 0, retryable: 2 })
    expect(next).toMatchObject({ invoiced: 2, retryable: 0 })
  })
})

describe('COB.E5.P2 — quem NÃO para o lote (guarda da D25 e da D7)', () => {
  it('ordem presa por alguém que mexe só nela → o lote segue, e ela ganha a passada extra', async () => {
    let first = true
    db.onOrderLock = orderId => { if (orderId === 11 && first) { first = false; throw lockWait() } }

    const r = await batch(ids(3))

    expect(db.orderLocks).toEqual([10, 11, 12, 11])
    expect(r).toMatchObject({ invoiced: 3, failed: 0, retryable: 0 })
  })

  it('a ordem que continua presa nas duas passadas volta `retryable`, e as outras faturam', async () => {
    db.onOrderLock = orderId => { if (orderId === 11) throw lockWait() }

    const r = await batch(ids(3))

    expect(db.orderLocks).toEqual([10, 11, 12, 11])
    expect(r).toMatchObject({ invoiced: 2, failed: 1, retryable: 1 })
    expect(r.results[1]).toMatchObject({ orderId: 11, code: 'RESOURCE_BUSY', retryable: true, error: BUSY })
  })

  it('cliente trocado no meio também é RESOURCE_BUSY, mas não é a trava da empresa: o lote segue e a ordem volta', async () => {
    db.customerOf = (orderId, via) => (orderId === 10 && via === 'conn' && db.orderLocks.length === 1 ? 999 : 263)

    const r = await batch(ids(3))

    expect(db.orderLocks).toEqual([10, 11, 12, 10])
    expect(r).toMatchObject({ invoiced: 3, failed: 0, retryable: 0 })
  })

  it('cada tentativa tem o relógio dela (Q-TZ9): o lote que cruza a meia-noite não fatura com o "ontem"', async () => {
    const seen: string[] = []
    jest.useFakeTimers({
      now: new Date('2026-10-01T02:59:00Z'),
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    })
    try {
      db.onOrderLock = () => {
        seen.push(operationNow()!.toISOString())
        jest.setSystemTime(new Date('2026-10-01T03:01:00Z'))   // meia-noite em São Paulo, com a 1ª ordem em andamento
      }
      await batch(ids(2))
    } finally { jest.useRealTimers() }

    expect(seen).toEqual(['2026-10-01T02:59:00.000Z', '2026-10-01T03:01:00.000Z'])
  })

  it('deadlock esgotado, até na própria trava da empresa, não é espera estourada: o lote segue', async () => {
    db.onInstitutionLock = attempt => { if (attempt <= 3) throw deadlock() }   // as 3 tentativas do retry da ordem 10

    const r = await batch(ids(3))

    expect(r).toMatchObject({ invoiced: 3, failed: 0, retryable: 0 })          // a 10 entrou na passada extra
    expect(db.orderLocks).toEqual([11, 12, 10])
  })

  it('falha técnica na trava da empresa não para o lote nem vira "tente de novo"', async () => {
    db.onInstitutionLock = attempt => { if (attempt === 1) throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }

    const r = await batch(ids(2))

    expect(r.results[0]).toMatchObject({ orderId: 10, ok: false, code: 'INTERNAL_ERROR' })
    expect(r.results[0].retryable).toBeUndefined()
    expect(r.results[1]).toMatchObject({ orderId: 11, ok: true })
  })
})
