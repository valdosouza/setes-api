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
import { issueInvoice } from '../shared/invoice'
import { recordCrash } from '../shared/errors/crash.repository'
import { batchInvoice, invoice } from '../modules/service-orders/service-orders.controller'
import { invoiceOrderBatch } from '../modules/service-orders/service-orders.service'
import { ServiceOrderBatchDb, fact, scope, lockWait, deadlock, connectionLost } from '../test-setup/service-order-batch-db'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({
  __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REF1'), recordCrash: jest.fn(async () => {}),
}))
jest.mock('../shared/service-ibscbs-declaration', () => ({
  __esModule: true,
  declareServiceIbscbs: jest.fn().mockResolvedValue({ group: null, nbs: null, omitted: ['not-classified'] }),
  previewServiceIbscbs: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/invoice-series', () => ({ __esModule: true, invoiceSerieFor: jest.fn().mockResolvedValue('1') }))
// a nota é dublada, mas o EVENTO dela é gravado pela peça verdadeira: é por ele que a confirmação reconhece a nota
jest.mock('../shared/invoice', () => ({
  __esModule: true,
  issueInvoice: jest.fn(async (conn: any, s: string, institutionId: number, userId: number, input: any) => ({
    invoiceNumber: '12', revived: false,
    event: await jest.requireActual('../shared/invoice/invoice').insertInvoiceEvent(conn, s, institutionId, input.orderId, userId, {
      kind: 'E', dtRecord: input.dtEmission,
      snapshot: { number: '12', serie: input.serie, model: input.model, value: input.totalValue },
    }),
  })),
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

const UNCONFIRMED = {
  ok: false, code: 'ORDER_INVOICE_UNCONFIRMED',
  error: 'Não deu para confirmar se esta ordem foi faturada: a conexão com o banco caiu na hora de gravar. '
    + 'Confira a ordem; se ela ainda estiver aberta, fature de novo',
}

/** A conexão cai no COMMIT da ordem, uma vez: `after` = o banco gravou e a resposta se perdeu; `before` = não gravou. */
const loseCommit = (orderId: number, moment: 'before' | 'after', onLoss: () => void = () => {}, down: Error = connectionLost()) => {
  let lost = false
  db.onCommit = (m, id) => { if (!lost && id === orderId && m === moment) { lost = true; onLoss(); throw down } }
  return down
}
/** Quantas vezes o lote tentou FATURAR a ordem (a confirmação não conta: ela não emite nota). */
const issued = (orderId: number) => (issueInvoice as jest.Mock).mock.calls.filter(c => c[4].orderId === orderId).length
const sqlOf = (conn: number) => db.log.filter(q => q.conn === conn).map(q => q.sql.replace(/\s+/g, ' ').trim())

/** O pedido do controller, com o estabelecimento da sessão. */
const http = (over: Record<string, unknown>) => ({
  req: {
    params: {}, query: {},
    institution: { schemaName: scope.schemaName, institutionId: scope.institutionId, userId: scope.userId }, ...over,
  } as any,
  res: { json: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis() } as any,
})

describe('COB.E5.P3 — a conexão cai na hora de gravar: a ordem FATURADA nunca sai como falha', () => {
  it('o banco gravou e a resposta se perdeu → a linha é a de uma faturada qualquer, com todos os campos', async () => {
    const down = loseCommit(11, 'after')

    const r = await batch([10, 11, 12])

    expect(r).toMatchObject({ requested: 3, invoiced: 3, failed: 0, retryable: 0, unconfirmed: 0 })
    expect(r.results[1]).toEqual({ ...r.results[0], orderId: 11 })
    expect(r.results[1]).toMatchObject({ invoiceNumber: '12', dtExpiration: '2026-10-05', paymentTypeId: 6, chargedParcels: 1 })
    expect(issued(11)).toBe(1)
    expect(logger.error).not.toHaveBeenCalled()                // faturou: não é falha — mas a queda fica no log
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { institutionId: 1, orderId: 11, err: down })
  })

  it.each([
    ['a rede derruba a conexão (RST)', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', fatal: true })],
    ['o prazo da rede estoura', Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT', fatal: true })],
    ['o erro vem sem código, com a conexão viva', new Error('Packets out of order')],
  ])('qualquer erro no COMMIT é conferido no banco, não só a conexão fechada: %s → faturada', async (_, down) => {
    loseCommit(11, 'after', undefined, down)

    const r = await batch([10, 11])

    expect(r.results[1]).toEqual({ ...r.results[0], orderId: 11 })
    expect(r).toMatchObject({ invoiced: 2, failed: 0, unconfirmed: 0 })
  })

  it('a conexão da confirmação cai DEPOIS de responder → vale a resposta, e a conexão é descartada', async () => {
    loseCommit(11, 'after')
    db.onRollback = conn => { if (conn === 1) throw connectionLost() }

    const r = await batch([11])

    expect(r.results[0]).toMatchObject({ orderId: 11, ok: true, invoiceNumber: '12' })
    expect(db.connections).toHaveLength(2)
    expect(db.connections[1].destroy).toHaveBeenCalledTimes(1)
  })

  it('a confirmação é outra conexão, pedida depois de a 1ª ser descartada; espera as mesmas travas e só LÊ', async () => {
    loseCommit(11, 'after')

    await batch([11])

    const [first, second] = db.connections
    expect(db.connections).toHaveLength(2)
    expect(first.destroy).toHaveBeenCalledTimes(1)             // o rollback falhou nela: nunca volta ao pool
    expect(first.release).not.toHaveBeenCalled()
    expect(first.destroy.mock.invocationCallOrder[0]).toBeLessThan(second.beginTransaction.mock.invocationCallOrder[0])
    const sql = sqlOf(1)
    expect(sql[0]).toBe('SELECT id FROM setes_central.tb_institution WHERE id = ? FOR UPDATE WAIT 10')
    expect(sql[1]).toMatch(/^SELECT o\.status .* FOR UPDATE$/)
    expect(sql.filter(q => !q.startsWith('SELECT'))).toEqual([])
    expect(second.commit).not.toHaveBeenCalled()
    expect(second.rollback).toHaveBeenCalledTimes(1)
    expect(second.release).toHaveBeenCalledTimes(1)
  })

  it('o banco não responde → a linha AVISA que não sabe; não é recusa nem "tente de novo", e o lote segue', async () => {
    const down = loseCommit(11, 'after', () => { db.onConnect = n => { if (n <= 5) throw refused } })
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })

    const r = await batch([10, 11, 12])

    expect(r.results[1]).toEqual({ orderId: 11, ...UNCONFIRMED, dtExpiration: '2026-10-05', paymentTypeId: 6 })
    expect(r).toMatchObject({ requested: 3, invoiced: 2, failed: 1, retryable: 0, unconfirmed: 1 })
    expect(r.results[2]).toMatchObject({ orderId: 12, ok: true })
    expect(issued(11)).toBe(1)                                 // sem passada extra: a ordem pode já estar faturada
    expect(JSON.stringify(r)).not.toMatch(/ECONNREFUSED|Connection lost/)
    const [, meta] = (logger.error as jest.Mock).mock.calls.find(c => c[0] === 'Falha técnica no lote de faturamento')!
    expect(meta).toMatchObject({ institutionId: 1, orderId: 11 })
    expect(meta.err).toMatchObject({ name: 'InvoiceOutcomeUnknownError', cause: down, confirmError: refused })
  })

  it.each([
    ['da empresa', () => { db.onInstitutionLock = attempt => { if (attempt === 3) throw lockWait() } }],
    ['da ordem', () => { let n = 0; db.onOrderLock = id => { if (id === 11 && ++n === 2) throw lockWait() } }],
  ])('a espera pela trava %s estoura na confirmação → o mesmo aviso, sem repetir a espera e sem virar RESOURCE_BUSY', async (_, arm) => {
    loseCommit(11, 'after')
    arm()

    const r = await batch([10, 11, 12])

    expect(r.results[1]).toEqual({ orderId: 11, ...UNCONFIRMED, dtExpiration: '2026-10-05', paymentTypeId: 6 })
    expect(r).toMatchObject({ invoiced: 2, failed: 1, retryable: 0, unconfirmed: 1 })
    expect(db.connections).toHaveLength(4)                     // 10, 11, UMA confirmação, 12
  })

  it('deadlock na própria confirmação → repete a CONFIRMAÇÃO, nunca o faturamento', async () => {
    loseCommit(11, 'after')
    db.onInstitutionLock = attempt => { if (attempt === 3) throw deadlock() }

    const r = await batch([10, 11, 12])

    expect(issued(11)).toBe(1)
    expect(r.results[1]).toMatchObject({ orderId: 11, ok: true, invoiceNumber: '12' })
    expect(r).toMatchObject({ invoiced: 3, failed: 0, unconfirmed: 0 })
  })

  it('deadlock em todas as confirmações → avisa que não sabe; a ordem faturada não sai como "já faturada"', async () => {
    loseCommit(11, 'after')
    db.onInstitutionLock = attempt => { if (attempt >= 2) throw deadlock() }

    const r = await batch([11])

    expect(issued(11)).toBe(1)
    expect(db.institutionLocks).toBe(4)                        // o faturamento e as 3 confirmações
    expect(r.results[0]).toMatchObject({ orderId: 11, ...UNCONFIRMED })
  })

  it('o pool entrega outra conexão morta → a tentativa seguinte confirma', async () => {
    loseCommit(11, 'after')
    db.onInstitutionLock = attempt => { if (attempt === 2) throw connectionLost() }

    const r = await batch([11])

    expect(r.results[0]).toMatchObject({ orderId: 11, ok: true, invoiceNumber: '12' })
    expect(db.connections).toHaveLength(3)
    for (const c of db.connections) {                          // nenhuma conexão esquecida, nenhuma devolvida duas vezes
      expect(c.release.mock.calls.length + c.destroy.mock.calls.length).toBe(1)
    }
    expect(db.connections[1].destroy).toHaveBeenCalledTimes(1) // a morta da confirmação é descartada, não devolvida
  })

  it.each([
    ['outra pessoa, com o MESMO número de evento e de nota', { event: 1, number: '12', userId: 99 }],
    ['a mesma pessoa, em outra nota', { event: 1, number: '13', userId: 7 }],
    ['a mesma pessoa, em outro evento', { event: 2, number: '12', userId: 7 }],
    ['a mesma pessoa, em outro estabelecimento (o id da ordem se repete entre eles)', { event: 1, number: '12', userId: 7, institutionId: 2 }],
  ])('não gravou, e a ordem foi faturada no intervalo por %s → recusada com o motivo, nunca dita faturada aqui', async (_, event) => {
    loseCommit(11, 'before', () => db.setElsewhere(11, 'F', event))

    const r = await batch([11])

    expect(r.results[0]).toMatchObject({ orderId: 11, ok: false, code: 'ORDER_INVOICED' })
    expect(r).toMatchObject({ failed: 1, retryable: 0, unconfirmed: 0 })
  })

  it('o evento conferido é o DESTA ordem: a nota da ordem anterior do lote não serve de prova', async () => {
    loseCommit(11, 'before', () => db.setElsewhere(11, 'F', { event: 1, number: '13', userId: 99 }))

    const r = await batch([10, 11])                            // a 10 gravou o evento 1 da nota 12, do mesmo usuário

    expect(r.results[0]).toMatchObject({ orderId: 10, ok: true })
    expect(r.results[1]).toMatchObject({ orderId: 11, ok: false, code: 'ORDER_INVOICED' })
  })

  it('não gravou, e a ordem foi cancelada no intervalo → o motivo de hoje', async () => {
    loseCommit(11, 'before', () => { db.missingOrders.add(11) })
    const gone = await batch([11])
    db.reset()
    loseCommit(11, 'before', () => db.setElsewhere(11, 'C'))
    const cancelled = await batch([11])

    expect(gone.results[0]).toMatchObject({ orderId: 11, ok: false, error: 'Ordem de serviço 11 não encontrada' })
    expect(cancelled.results[0]).toMatchObject({ orderId: 11, ok: false, code: 'ORDER_CANCELLED' })
  })

  it('guarda: não gravou, e a ordem segue aberta → falha técnica de verdade, e dá para faturar de novo', async () => {
    const down = loseCommit(11, 'before')

    const r = await batch([10, 11])
    const again = await batch([11])

    expect(r.results[1]).toEqual({ orderId: 11, ...TECHNICAL, dtExpiration: '2026-10-05', paymentTypeId: 6 })
    expect(logger.error).toHaveBeenCalledWith('Falha técnica no lote de faturamento', { institutionId: 1, orderId: 11, err: down })
    expect(again.results[0]).toMatchObject({ orderId: 11, ok: true })
  })

  it('guarda: deadlock no COMMIT não gravou nada → refatura, e a nota sai UMA vez', async () => {
    let first = true
    db.onCommit = moment => { if (first && moment === 'before') { first = false; throw deadlock() } }

    const r = await batch([11])

    expect(r.results[0]).toMatchObject({ orderId: 11, ok: true })
    expect(db.commits).toBe(1)
    expect(db.connections[0].rollback).toHaveBeenCalledTimes(1)   // a conexão está viva: desfaz e volta ao pool
    expect(db.connections[0].release).toHaveBeenCalledTimes(1)
  })
})

describe('COB.E5.P3 — as outras portas', () => {
  it('o log do lote conta as incertas: elas não parecem recusas', async () => {
    loseCommit(11, 'after')
    db.onInstitutionLock = attempt => { if (attempt === 3) throw lockWait() }
    const { req, res } = http({ body: { orderIds: [10, 11], dtExpiration: '2026-10-05', paymentTypeId: 6 } })

    await batchInvoice(req, res)

    expect(res.json).toHaveBeenCalledWith({ ok: true, data: expect.objectContaining({ failed: 1, unconfirmed: 1 }) })
    expect(logger.info).toHaveBeenCalledWith('Lote de faturamento de OS', {
      institutionId: 1, requested: 2, invoiced: 1, failed: 1, retryable: 0, unconfirmed: 1,
    })
  })

  const single = () => http({ params: { id: '11' }, body: { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 1 } })

  it('o faturamento individual gravado responde sucesso, mesmo com a resposta da gravação perdida', async () => {
    loseCommit(11, 'after')
    const { req, res } = single()

    await invoice(req, res)

    expect(res.status).toHaveBeenCalledWith(201)
    expect(res.json).toHaveBeenCalledWith({ ok: true, data: expect.objectContaining({ invoiceNumber: '12', totalValue: 150 }) })
    expect(recordCrash).not.toHaveBeenCalled()
  })

  it('o individual que não dá para confirmar segue o "Erro interno" de antes, com a referência — nunca RESOURCE_BUSY', async () => {
    loseCommit(11, 'after')
    db.onInstitutionLock = attempt => { if (attempt === 2) throw lockWait() }
    const { req, res } = single()

    await invoice(req, res)

    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.json).toHaveBeenCalledWith({ error: 'Erro interno', code: 'INTERNAL', ref: 'REF1' })
    expect(recordCrash).toHaveBeenCalledTimes(1)               // e o suporte lê as DUAS causas pela referência
    expect((recordCrash as jest.Mock).mock.calls[0][0].message).toMatch(/OS 11 .*PROTOCOL_CONNECTION_LOST.*ER_LOCK_WAIT_TIMEOUT/)
  })
})
