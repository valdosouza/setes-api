/// <reference types="jest" />
// COB.E5.P3 (PM-82, Valdo 2027-01-01): o lote nunca esconde uma ordem já faturada. Dois buracos do laço que não eram do
// COB.E5.P2: (1) as duas leituras de antes do faturamento (a ordem existe? quais as condições?) rodavam fora da proteção
// por ordem — o banco caindo numa delas derrubava o relatório INTEIRO, com ordens já faturadas dentro; (2) a conexão
// que cai na resposta do COMMIT fazia a ordem gravada sair como "Falha inesperada".
//
// Entram pela porta pública do lote, com `generateInvoice` e `withDeadlockRetry` verdadeiros sobre o banco dublado.
import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { setLockWaitSupported } from '../shared/db/counters'
import { invoiceOrderBatch } from '../modules/service-orders/service-orders.service'
import { ServiceOrderBatchDb, fact, scope, lockWait, connectionLost } from '../test-setup/service-order-batch-db'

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
const TECHNICAL = { ok: false, code: 'INTERNAL_ERROR', error: 'Falha inesperada ao faturar esta ordem' }

/** Lote com as condições no corpo (o caso comum do override). */
const batch = (orderIds: number[], over: Record<string, unknown> = {}) =>
  invoiceOrderBatch({ orderIds, parcels: 1, dtExpiration: '2026-10-05', paymentTypeId: 6, ...over } as any, scope)

/** Lote sem condições no corpo: cada ordem lê as do contrato. */
const batchFromContract = (orderIds: number[]) => {
  db.facts = orderIds.map(id => fact({ tb_order_id: id }))
  return batch(orderIds, { dtExpiration: undefined, paymentTypeId: undefined })
}

beforeEach(() => {
  jest.clearAllMocks()
  db.reset()
  setLockWaitSupported(true)                                   // o modo de produção (MariaDB ≥ 10.3): FOR UPDATE WAIT 10
  ;((pool as any).query as jest.Mock).mockImplementation(db.pool.query)
  ;((pool as any).getConnection as jest.Mock).mockImplementation(db.pool.getConnection)
})

describe('COB.E5.P3 — o banco cai na consulta de UMA ordem: o relatório das outras chega inteiro', () => {
  it('ao perguntar se a 2ª existe → só ela sai com erro; a 1ª e a 3ª saem FATURADAS', async () => {
    db.onExistsRead = orderId => { if (orderId === 11) throw connectionLost() }

    const r = await batch([10, 11, 12])

    expect(r).toMatchObject({ requested: 3, invoiced: 2, failed: 1, retryable: 0 })
    expect(r.results.map(x => [x.orderId, x.ok])).toEqual([[10, true], [11, false], [12, true]])
    expect(r.results[0]).toMatchObject({ invoiceNumber: '12', totalValue: 150, dtExpiration: '2026-10-05', paymentTypeId: 6 })
    expect(r.results[1]).toEqual({ orderId: 11, ...TECHNICAL, dtExpiration: '2026-10-05', paymentTypeId: 6 })
  })

  it('ao ler as condições do contrato da 2ª → idem, e a linha não inventa vencimento nem forma', async () => {
    db.onTermsRead = orderId => { if (orderId === 11) throw connectionLost() }

    const r = await batchFromContract([10, 11, 12])

    expect(r.results.map(x => [x.orderId, x.ok])).toEqual([[10, true], [11, false], [12, true]])
    expect(r.results[1]).toEqual({ orderId: 11, ...TECHNICAL })
    expect(JSON.parse(JSON.stringify(r.results[1]))).toEqual({ orderId: 11, ...TECHNICAL })   // como a tela recebe
  })

  it('na ÚLTIMA, com as outras já faturadas → elas continuam no relatório', async () => {
    db.onExistsRead = orderId => { if (orderId === 12) throw connectionLost() }

    const r = await batch([10, 11, 12])

    expect(db.commits).toBe(2)
    expect(r).toMatchObject({ requested: 3, invoiced: 2, failed: 1 })
  })

  it('na passada extra → a ordem que voltava sai com erro, e nada do que foi faturado se perde', async () => {
    let reads = 0
    db.onOrderLock = orderId => { if (orderId === 10) throw lockWait() }      // a 10 ganha a passada extra
    db.onExistsRead = orderId => { if (orderId === 10 && ++reads === 2) throw connectionLost() }

    const r = await batch([10, 11, 12])

    expect(reads).toBe(2)
    expect(r).toMatchObject({ requested: 3, invoiced: 2, failed: 1, retryable: 0 })
    expect(r.results[0]).toMatchObject({ orderId: 10, ...TECHNICAL })
  })

  it('o banco fora do ar daí em diante → uma linha por ordem, todas com erro, e a 1ª segue faturada', async () => {
    db.onExistsRead = orderId => { if (orderId > 10) throw connectionLost() }

    const r = await batch([10, 11, 12, 13])

    expect(r).toMatchObject({ requested: 4, invoiced: 1, failed: 3, retryable: 0 })
    expect(r.results.map(x => x.orderId)).toEqual([10, 11, 12, 13])
  })

  it('a falha vai ao log com a ordem e o erro do banco; o operador não vê o texto do banco', async () => {
    const down = connectionLost()
    db.onExistsRead = orderId => { if (orderId === 11) throw down }

    const r = await batch([10, 11])

    expect(logger.error).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith('Falha técnica no lote de faturamento', { institutionId: 1, orderId: 11, err: down })
    expect(JSON.stringify(r)).not.toContain('Connection lost')
  })

  it('guarda: ordem inexistente e recusa por condição saem como antes, sem ir ao log', async () => {
    db.missingOrders.add(11)
    db.facts = [fact({ tb_order_id: 10 })]                     // a 12 é avulsa: sem dia combinado

    const r = await batch([10, 11, 12], { dtExpiration: undefined, paymentTypeId: undefined })

    expect(r.results[0]).toMatchObject({ orderId: 10, ok: true })
    expect(r.results[1]).toEqual({ orderId: 11, ok: false, code: 'ORDER_NOT_FOUND', error: 'Ordem de serviço 11 não encontrada' })
    expect(r.results[2]).toMatchObject({ orderId: 12, ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(logger.error).not.toHaveBeenCalled()
  })
})
