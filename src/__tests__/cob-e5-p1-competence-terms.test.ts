/// <reference types="jest" />
// COB.E5.P1 (Q-R5.3 e Q-R5.4, Valdo 2026-11-11): competências com condições diferentes na MESMA ordem seguem
// recusadas — o lote não escolhe pelo operador —, e a recusa passa a mostrar, em `fields[]`, uma linha por
// competência com mês, contrato, dia e forma. Antes o operador lia "contratos divergem ou foram editados entre os
// meses" e tinha que abrir contrato por contrato para achar qual mês divergiu.
//
// Os testes entram pela porta pública do lote, com o repositório verdadeiro sobre um banco dublado: o agregado que
// RECUSA e o detalhe que EXPLICA leem os mesmos fatos.
import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { invoiceOrderBatch } from '../modules/service-orders/service-orders.service'
import { ServiceOrderBatchDb, fact, scope, lockWait } from '../test-setup/service-order-batch-db'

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

/** Lote sem condições no corpo: o dia e a forma vêm das competências. */
const batch = (orderIds: number[], over: Record<string, unknown> = {}) =>
  invoiceOrderBatch({ orderIds, parcels: 1, ...over } as any, scope)
/** `fields` da linha (o acesso frouxo deixa o teste falhar pela afirmação, e não na compilação). */
const fieldsOf = (row: unknown) => (row as any).fields

beforeEach(() => {
  jest.clearAllMocks()
  db.reset()
  ;((pool as any).query as jest.Mock).mockImplementation(db.pool.query)
  ;((pool as any).getConnection as jest.Mock).mockImplementation(db.pool.getConnection)
})

describe('COB.E5.P1 — a recusa por condição mostra cada competência da ordem', () => {
  it('dia diferente entre dois meses do mesmo contrato → uma linha por mês, com texto e dados', async () => {
    db.facts = [
      fact({ competence: '2026-08', payment_day: 6, tb_payment_types_id: 2 }),
      fact({ competence: '2026-07', payment_day: 5, tb_payment_types_id: 1 }),
    ]

    const r = await batch([10])

    expect(r.results[0]).toMatchObject({ orderId: 10, ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(r.results[0].error).toMatch(/sem dia de vencimento único/)          // o motivo de hoje continua
    expect(fieldsOf(r.results[0])).toEqual([
      { field: 'competence.2026-07', message: '07/2026 · contrato 51 · dia 5 · Dinheiro',
        competence: '2026-07', contractId: 51, paymentDay: 5, paymentTypeId: 1, paymentTypeDescription: 'Dinheiro' },
      { field: 'competence.2026-08', message: '08/2026 · contrato 51 · dia 6 · PIX',
        competence: '2026-08', contractId: 51, paymentDay: 6, paymentTypeId: 2, paymentTypeDescription: 'PIX' },
    ])
  })

  it('forma diferente, com o vencimento informado no lote → a recusa pela forma leva o mesmo detalhe', async () => {
    db.facts = [
      fact({ competence: '2026-07', tb_payment_types_id: 1 }),
      fact({ competence: '2026-08', tb_payment_types_id: 6 }),
    ]

    const r = await batch([10], { dtExpiration: '2026-10-05' })

    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NO_CONTRACT_PAYMENT_TYPE' })
    expect(fieldsOf(r.results[0])?.map((f: any) => f.message)).toEqual([
      '07/2026 · contrato 51 · dia 5 · Dinheiro',
      '08/2026 · contrato 51 · dia 5 · Boleto',
    ])
  })

  it('um contrato sem forma e outro com → a linha sem forma diz isso, e os dados vão nulos', async () => {
    db.facts = [
      fact({ tb_contract_id: 51, tb_payment_types_id: null }),
      fact({ tb_contract_id: 52, tb_payment_types_id: 6 }),
    ]

    const r = await batch([10])

    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NO_CONTRACT_PAYMENT_TYPE' })
    expect(fieldsOf(r.results[0])).toEqual([
      expect.objectContaining({
        message: '07/2026 · contrato 51 · dia 5 · sem forma combinada', paymentTypeId: null, paymentTypeDescription: null,
      }),
      expect.objectContaining({ message: '07/2026 · contrato 52 · dia 5 · Boleto', paymentTypeId: 6 }),
    ])
  })

  it('dois contratos no mesmo mês → duas linhas com o mesmo `field`: ele não é chave', async () => {
    db.facts = [
      fact({ tb_contract_id: 40, competence: '2026-10', payment_day: 20 }),
      fact({ tb_contract_id: 39, competence: '2026-10', payment_day: 5 }),
    ]

    const r = await batch([10])

    expect(fieldsOf(r.results[0])?.map((f: any) => [f.field, f.contractId, f.paymentDay])).toEqual([
      ['competence.2026-10', 39, 5],
      ['competence.2026-10', 40, 20],
    ])
  })

  it('dois serviços do mesmo contrato, no mesmo mês e com as mesmas condições → uma linha só', async () => {
    db.facts = [
      fact({ tb_product_id: 40, competence: '2026-07' }),
      fact({ tb_product_id: 41, competence: '2026-07' }),
      fact({ tb_product_id: 40, competence: '2026-08', payment_day: 6 }),
    ]

    const r = await batch([10])

    expect(fieldsOf(r.results[0])?.map((f: any) => f.competence)).toEqual(['2026-07', '2026-08'])
  })

  it('o MESMO contrato, no MESMO mês, com condições diferentes → uma linha por combinação, em ordem de dia e forma', async () => {
    // contrato editado entre duas rodadas do mesmo mês: cada serviço guarda as condições de quando foi injetado
    db.facts = [
      fact({ tb_product_id: 40, payment_day: 20, tb_payment_types_id: 1 }),
      fact({ tb_product_id: 41, payment_day: 5, tb_payment_types_id: 6 }),
      fact({ tb_product_id: 42, payment_day: 5, tb_payment_types_id: 1 }),
    ]

    const r = await batch([10])

    expect(fieldsOf(r.results[0])?.map((f: any) => f.message)).toEqual([
      '07/2026 · contrato 51 · dia 5 · Dinheiro',
      '07/2026 · contrato 51 · dia 5 · Boleto',
      '07/2026 · contrato 51 · dia 20 · Dinheiro',
    ])
  })

  it('competência sem dia e forma que saiu do catálogo → "sem dia" e "forma 9", nunca uma linha com buraco', async () => {
    db.facts = [
      fact({ competence: '2026-07', payment_day: null, tb_payment_types_id: 9 }),
      fact({ competence: '2026-08', payment_day: 5, tb_payment_types_id: 1 }),
    ]

    const r = await batch([10], { dtExpiration: '2026-10-05' })

    expect(fieldsOf(r.results[0])?.[0]).toEqual({
      field: 'competence.2026-07', message: '07/2026 · contrato 51 · sem dia · forma 9',
      competence: '2026-07', contractId: 51, paymentDay: null, paymentTypeId: 9, paymentTypeDescription: null,
    })
  })

  it('a divergência que só aparece DENTRO da transação (competência injetada depois da 1ª leitura) leva o mesmo detalhe', async () => {
    db.facts = [fact({ competence: '2026-07', payment_day: 5 })]
    db.onOrderLock = () => { db.facts.push(fact({ competence: '2026-08', payment_day: 6 })) }

    const r = await batch([10])

    expect(db.orderLocks).toEqual([10])                       // a 1ª leitura passou: quem recusou foi a reconferência
    expect(db.rollbacks).toBe(1)
    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(fieldsOf(r.results[0])?.map((f: any) => f.message)).toEqual([
      '07/2026 · contrato 51 · dia 5 · Dinheiro',
      '08/2026 · contrato 51 · dia 6 · Dinheiro',
    ])
  })

  it('a recusa que só nasce na PASSADA EXTRA (ocupada na 1ª, divergente na 2ª) leva o mesmo detalhe', async () => {
    db.facts = [fact({ competence: '2026-07', payment_day: 5 })]
    db.onOrderLock = () => {
      if (db.orderLocks.length > 1) return
      db.facts.push(fact({ competence: '2026-08', payment_day: 6 }))
      throw lockWait()
    }

    const r = await batch([10])

    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(r.results[0].retryable).toBeUndefined()
    expect(fieldsOf(r.results[0])?.map((f: any) => f.competence)).toEqual(['2026-07', '2026-08'])
  })

  it('só entram os fatos VIVOS desta ordem, nesta institution', async () => {
    db.facts = [
      fact({ competence: '2026-07', payment_day: 5 }),
      fact({ competence: '2026-08', payment_day: 6 }),
      fact({ competence: '2026-01', deleted: 'S' }),
      fact({ competence: '2026-02', terminal: 1 }),
      fact({ competence: '2026-03', tb_order_id: 11 }),
      fact({ competence: '2026-04', tb_institution_id: 2 }),
    ]

    const r = await batch([10])

    expect(fieldsOf(r.results[0])?.map((f: any) => f.competence)).toEqual(['2026-07', '2026-08'])
  })

  it('o detalhe que não pôde ser lido NÃO derruba o lote: a recusa sai com o motivo, e a falha vai ao log', async () => {
    db.facts = [
      fact({ competence: '2026-07', payment_day: 5 }),
      fact({ competence: '2026-08', payment_day: 6 }),
      fact({ tb_order_id: 11 }),
    ]
    db.onDetailRead = () => { throw new Error('conexão perdida') }

    const r = await batch([10, 11])

    expect(r).toMatchObject({ requested: 2, invoiced: 1, failed: 1 })
    expect(r.results[0]).toMatchObject({ orderId: 10, ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(r.results[0].error).toMatch(/sem dia de vencimento único/)
    expect('fields' in r.results[0]).toBe(false)
    expect(r.results[1]).toMatchObject({ orderId: 11, ok: true })
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})

describe('COB.E5.P1 — quem não leva o detalhe (guarda)', () => {
  it('ordem avulsa: não há competência a mostrar', async () => {
    const r = await batch([10])

    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NO_CONTRACT_DUE_DAY' })
    expect(r.results[0].error).toMatch(/^Ordem avulsa/)
    expect('fields' in r.results[0]).toBe(false)
  })

  it('recusa por outro motivo e ordem faturada: sem `fields`, e o detalhe nem é lido', async () => {
    db.facts = [fact({ tb_order_id: 11 })]
    db.missingOrders.add(10)
    const detailReads = jest.fn()
    db.onDetailRead = detailReads

    const r = await batch([10, 11])

    expect(r.results[0]).toMatchObject({ ok: false, code: 'ORDER_NOT_FOUND' })
    expect(r.results[1]).toMatchObject({ orderId: 11, ok: true, dtExpiration: '2026-08-05', paymentTypeId: 1 })
    for (const row of r.results) expect('fields' in row).toBe(false)
    expect(detailReads).not.toHaveBeenCalled()
  })
})
