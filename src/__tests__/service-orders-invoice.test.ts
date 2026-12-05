/// <reference types="jest" />
// Q-G3 (Valdo 2026-09-09): a nota da ORDEM DE SERVIÇO nasce pela peça
// @shared/invoice (evento E, numeração D4 por modelo/série 'SE'/'1', cabeçalho
// revivido) e o financeiro revive a parcela soft-deletada pelo cancelamento.
import pool from '../shared/db/connection'
import { generateInvoice } from '../modules/service-orders/service-orders.repository'
import { recordEndedLifeSequenceLine } from '../shared/invoice-sequence-control'

// IB-2 (D-IB71): a declaração IBS/CBS tem teste próprio (ibscbs-declaration.test.ts) — aqui a fronteira é mockada
jest.mock('../shared/service-ibscbs-declaration', () => ({
  __esModule: true,
  declareServiceIbscbs: jest.fn().mockResolvedValue({ group: null, nbs: null, omitted: ['not-classified'] }),
  previewServiceIbscbs: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/invoice-series', () => ({ __esModule: true, invoiceSerieFor: jest.fn().mockResolvedValue('1') }))   // F2a A3 (D-F112): série da nota = leitura só no ERP
jest.mock('../shared/invoice', () => ({
  __esModule: true,
  issueInvoice: jest.fn(async () => ({ invoiceNumber: '12', event: 1 })),
}))
// automatismos do título (A1/D5 da fase Primeiro Cliente) têm teste próprio em
// title-automation.test.ts — aqui só não podem tocar o mock do pool
jest.mock('../shared/title-automation', () => ({
  __esModule: true,
  applyTitleAutomation: jest.fn().mockResolvedValue({ autoSettled: 0, bankSlipsIssued: 0, chargeable: 2 }),
  resolveTitleAutomationConfig: jest.fn().mockResolvedValue({ autoBankSlip: false }),
}))
jest.mock('../shared/order-billing', () => ({
  __esModule: true,
  upsertOrderBilling: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/order-installment', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/order-installment'),   // parcelQuotas real (o calc da OS reexporta daqui)
  assertPaymentRules: jest.fn().mockResolvedValue(undefined),
}))
// Onda 3 (A2): a nota da OS nasce COM o ramo de serviço — regra de ISS por item
// resolvida ANTES da transação (peça @shared/service-tax-rule) e cidade do
// tomador pela cadeia; aqui a fronteira é mockada (calcIssqn é real).
jest.mock('../shared/service-tax-rule', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/service-tax-rule'),
  resolveServiceTaxRule: jest.fn(),
}))
jest.mock('../shared/entity', () => ({ __esModule: true, getEntityFiscalFull: jest.fn() }))
jest.mock('../shared/entity-tax/entity-tax.repository', () => ({ __esModule: true, getEntityTax: jest.fn().mockResolvedValue(null) }))
const rulePiece = jest.requireMock('../shared/service-tax-rule') as any
const entityPiece = jest.requireMock('../shared/entity') as any
const RULE = { id: 2, cityId: 4004, cityName: 'CURITIBA', serviceListId: '1.02', aliq: 5, municipalCode: '0102', nationalCode: '010201', active: 'S' }
/** pool.query ANTES da transação: cliente da OS + itens (produtos) — resolveServiceOrderFiscal. */
function mockFiscal(items: any[] = [{ productId: 40, description: 'Suporte mensal' }]) {
  ;((pool as any).query as jest.Mock)
    .mockResolvedValueOnce([[{ customerId: 55 }]])
    .mockResolvedValueOnce([items])
  rulePiece.resolveServiceTaxRule.mockResolvedValue(RULE)
  entityPiece.getEntityFiscalFull.mockResolvedValue({ addresses: [{ main: 'S', tbCityId: 4004 }] })
}
/** conn.query DENTRO da transação, depois do cliente: itens sob o lock + ISS por item. */
const TX_ITEMS = [[{ id: 1, productId: 40, quantity: 1, unitValue: 150, discountValue: 0 }]]
const inv = jest.requireMock('../shared/invoice') as any
const auto = jest.requireMock('../shared/title-automation') as any

function mockConn() {
  const conn = {
    beginTransaction: jest.fn(), query: jest.fn().mockResolvedValue([{}]),
    commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
  }
  ;((pool as any).getConnection as jest.Mock).mockResolvedValue(conn)
  return conn
}
beforeEach(() => jest.clearAllMocks())

describe('service-orders.generateInvoice (Q-G3)', () => {
  it('fatura pela peça: issueInvoice(model SE, série 1, COM o ramo de serviço) + financeiro com revive + OS fecha (open_lock NULL)', async () => {
    const conn = mockConn()
    mockFiscal()
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])                                           // lockOpenOrder
      .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]]) // recalc sums
      .mockResolvedValueOnce([{}])                                                          // totalizer upsert
      .mockResolvedValueOnce([[{ n: 1 }]])                                                  // itens vivos
      .mockResolvedValueOnce([[{ n: 0 }]])                                                  // Q-A20: nenhum item inválido
      .mockResolvedValueOnce([[{ customerId: 55 }]])                                        // cliente da OS
      .mockResolvedValueOnce(TX_ITEMS)                                                      // itens sob o lock (Onda 3)
      .mockResolvedValueOnce([{}])                                                          // tb_order_item_issqn

    const r = await generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 2 }, 'setes_setes', 1, 7)

    // o resultado passou a dizer o que a automação FEZ (gate adversarial,
    // achado 5): "faturada" sem baixa nem boleto é o pior caso da cobrança
    expect(r).toEqual({
      invoiceNumber: '12', parcels: 2, totalValue: 150,
      dtExpiration: '2026-10-05', paymentTypeId: 6,
      autoSettled: 0, bankSlipsIssued: 0, chargeableParcels: 2,
      // IB-2 (D-IB65): o que a declaração IBS/CBS decidiu volta no resultado (o motivo nunca é gravado)
      ibscbs: { declared: false, omitted: ['not-classified'] },
    })
    // IB-2 (D-IB71): a declaração pela composição ÚNICA, com os serviços RELIDOS sob o lock e a MESMA data da emissão
    const decl = jest.requireMock('../shared/service-ibscbs-declaration') as any
    expect(decl.declareServiceIbscbs).toHaveBeenCalledWith(conn, 'setes_setes', 1, {
      items: [{ productId: 40, field: 'product.40' }],
      competenceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    })
    const dtEmission = decl.declareServiceIbscbs.mock.calls[0][3].competenceDate
    expect(inv.issueInvoice).toHaveBeenCalledWith(conn, 'setes_setes', 1, 7, {
      orderId: 300, recipientEntityId: 55, model: 'SE', serie: '1', totalValue: 150,
      noteText: null, merchandise: null, dtEmission,
      beforeNewLife: recordEndedLifeSequenceLine,   // NFE.E1.P9 (D-NE307): a porta da vida que acaba
      // Onda 3 (A2 fechado): ramo de serviço CONGELADO — regra do serviço, ISS por item + a declaração IBS/CBS (IB-2)
      service: {
        totalValue: 150, serviceListId: '1.02', nationalCode: '010201', municipalCode: '0102', cityId: 4004,
        baseIss: 150, aliqIss: 5, issValue: 7.5, issWithheld: 'N', liability: '1', description: 'Suporte mensal',
        ibscbs: { group: null, nbs: null, omitted: ['not-classified'] },
      },
    })
    // a declaração roda DEPOIS do ISS congelado e ANTES da nota
    expect(decl.declareServiceIbscbs.mock.invocationCallOrder[0]).toBeLessThan(inv.issueInvoice.mock.invocationCallOrder[0])
    // ISS por item na MESMA tabela da venda com serviço
    const issqn = conn.query.mock.calls.filter(c => /tb_order_item_issqn/.test(String(c[0])))
    expect(issqn).toHaveLength(1)
    expect(issqn[0][1]).toEqual([300, 1, 1, 150, 5, 7.5, '1.02', '0102'])
    const sqls = conn.query.mock.calls.map(c => String(c[0]))
    expect(sqls.some(q => /INSERT INTO `setes_setes`\.tb_invoice\b/.test(q))).toBe(false)   // nada inline
    const fin = conn.query.mock.calls.filter(c => /INSERT INTO `setes_setes`\.tb_financial\s/.test(String(c[0])))
    expect(fin).toHaveLength(2)
    expect(String(fin[0][0])).toMatch(/ON DUPLICATE KEY UPDATE[\s\S]*deleted = 'N'/)
    expect(fin[0][1]).toEqual([1, 300, 1, '2026-10-05', 6, 75])
    const bills = conn.query.mock.calls.filter(c => /tb_financial_bills/.test(String(c[0])))
    expect(bills).toHaveLength(2)
    expect(String(bills[1][0])).toMatch(/ON DUPLICATE KEY UPDATE[\s\S]*kind = 'RA'/)
    expect(bills[1][1]).toEqual([1, 300, 2, '300/12-2'])
    expect(sqls[sqls.length - 2]).toMatch(/UPDATE `setes_setes`\.tb_order\s+SET status = 'F'/)
    expect(sqls[sqls.length - 1]).toMatch(/UPDATE `setes_setes`\.tb_service_order[\s\S]*SET open_lock = NULL/)
    expect(conn.commit).toHaveBeenCalled()
  })

  it('NFE.E1.P9 (gate adversarial, achado 1): a porta do revive falha com a conexão MORTA — o rollback que rejeita não troca o erro e a conexão é descartada', async () => {
    const conn: any = mockConn()
    conn.destroy = jest.fn()
    conn.rollback.mockRejectedValue(new Error("Can't add new command when connection is in closed state"))
    mockFiscal()
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])                                           // lockOpenOrder
      .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]]) // recalc sums
      .mockResolvedValueOnce([{}])                                                          // totalizer upsert
      .mockResolvedValueOnce([[{ n: 1 }]])                                                  // itens vivos
      .mockResolvedValueOnce([[{ n: 0 }]])                                                  // Q-A20: nenhum item inválido
      .mockResolvedValueOnce([[{ customerId: 55 }]])                                        // cliente da OS
      .mockResolvedValueOnce(TX_ITEMS)                                                      // itens sob o lock (Onda 3)
      .mockResolvedValueOnce([{}])                                                          // tb_order_item_issqn
    const err = Object.assign(new Error('banco fiscal ilegível'), { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE', ref: 'REFVOZ11' })
    inv.issueInvoice.mockRejectedValueOnce(err)
    await expect(generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 2 }, 'setes_setes', 1, 7)).rejects.toBe(err)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.destroy).toHaveBeenCalledTimes(1)
    expect(conn.release).not.toHaveBeenCalled()
  })

  it('Q-A20 (cinto): item com produto inativo/mercadoria/inexistente → 422 antes da nota', async () => {
    const conn = mockConn()
    mockFiscal()
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])
      .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([[{ n: 1 }]])
      .mockResolvedValueOnce([[{ n: 1 }]])   // 1 item inválido
    await expect(generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 1 }, 'setes_setes', 1, 7))
      .rejects.toMatchObject({ statusCode: 422, code: 'SERVICE_ORDER_ITEM_NOT_SERVICE' })
    expect(inv.issueInvoice).not.toHaveBeenCalled()
  })

  it('OS sem itens → 400 ORDER_NO_ITEMS antes da nota', async () => {
    const conn = mockConn()
    mockFiscal([])
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])
      .mockResolvedValueOnce([[{ itemsQtde: 0, productQtde: 0, productValue: 0, discountValue: 0 }]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([[{ n: 0 }]])
    await expect(generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 1 }, 'setes_setes', 1, 7))
      .rejects.toMatchObject({ statusCode: 400, code: 'ORDER_NO_ITEMS' })
    expect(inv.issueInvoice).not.toHaveBeenCalled()
    expect(conn.rollback).toHaveBeenCalled()
  })

  // ACHADO A1 da Onda 0 (fase Primeiro Cliente, 2026-09-13): até aqui o
  // faturamento da OS gravava os títulos e parava — baixa por contrato e
  // boleto automático só existiam no billing da VENDA, e a receita de
  // contrato mensal nasce TODA por este caminho.
  it('A1/D5: os títulos da OS passam pelos automatismos da forma (mesma composição da venda)', async () => {
    const conn = mockConn()
    mockFiscal()
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])
      .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([[{ n: 1 }]])
      .mockResolvedValueOnce([[{ n: 0 }]])
      .mockResolvedValueOnce([[{ customerId: 55 }]])
      .mockResolvedValueOnce(TX_ITEMS)                                                      // itens sob o lock (Onda 3)
      .mockResolvedValueOnce([{}])                                                          // tb_order_item_issqn

    await generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 2 }, 'setes_setes', 1, 7)

    expect(auto.applyTitleAutomation).toHaveBeenCalledTimes(1)
    const [, schema, institutionId, userId, input] = auto.applyTitleAutomation.mock.calls[0]
    expect([schema, institutionId, userId]).toEqual(['setes_setes', 1, 7])
    // uma entrada por parcela, com a MESMA forma e as quotas do rateio
    expect(input).toMatchObject({
      orderId: 300,
      dtPayment: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),   // hoje do estabelecimento (Q-TZ1)
      parcels: [
        { parcel: 1, paymentTypeId: 6, amount: 75 },
        { parcel: 2, paymentTypeId: 6, amount: 75 },
      ],
    })
  })

  it('A1: a composição roda DEPOIS de os títulos existirem (senão não haveria o que baixar)', async () => {
    const conn = mockConn()
    mockFiscal()
    conn.query
      .mockResolvedValueOnce([{}])                                        // regra 7: lockInstitutionCounters (1o lock)
      .mockResolvedValueOnce([[{ status: 'A' }]])
      .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([[{ n: 1 }]])
      .mockResolvedValueOnce([[{ n: 0 }]])
      .mockResolvedValueOnce([[{ customerId: 55 }]])
      .mockResolvedValueOnce(TX_ITEMS)                                                      // itens sob o lock (Onda 3)
      .mockResolvedValueOnce([{}])                                                          // tb_order_item_issqn

    let titulosNaChamada = -1
    auto.applyTitleAutomation.mockImplementation(async () => {
      titulosNaChamada = conn.query.mock.calls
        .filter(c => /INSERT INTO `setes_setes`\.tb_financial\s/.test(String(c[0]))).length
      return { autoSettled: 0, bankSlipsIssued: 0, chargeable: 2 }
    })

    await generateInvoice(300, { dtExpiration: '2026-10-05', paymentTypeId: 6, parcels: 2 }, 'setes_setes', 1, 7)

    expect(titulosNaChamada).toBe(2)
  })
})
