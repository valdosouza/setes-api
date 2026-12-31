/// <reference types="jest" />
// NFE.E3.P1 (PM-69) — o valor que não cabe é RECUSADO pelo ERP web, nunca cortado em silêncio (ficha
// projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e3-p1-valor-do-item-inteiro.md, mudança 3; assunções A-4 e A-5):
//   · na entrada, os DTOs do item do pedido, da OS e da devolução usam os tetos de `@shared/validation/order-item-value`;
//   · ao incluir ou alterar item, as três somas do totalizador têm de caber (422, a transação desfaz); excluir e faturar não recusam;
//   · cercas: QUEM recusa (os onze chamadores do `recalcTotalizer`, lidos do fonte) e os tetos contra o SQL das colunas.
import fs from 'fs'
import path from 'path'
import pool from '../shared/db/connection'
import {
  ORDER_DISCOUNT_MAX_CENTS, ORDER_ITEM_MONEY_MAX, ORDER_ITEM_QUANTITY_MAX, ORDER_QTDE_MAX_THOUSANDTHS, ORDER_TOTAL_MAX_CENTS,
  assertItemQuantityFits, assertOrderSumsFit, itemTotalFits,
} from '../shared/validation'
import { orderItemDto as saleItemDto } from '../modules/orders/orders.dto'
import { orderItemDto as serviceItemDto } from '../modules/service-orders/service-orders.dto'
import { returnItemQuantityDto } from '../modules/order-returns/order-returns.dto'
import * as orders from '../modules/orders/orders.repository'
import * as serviceOrders from '../modules/service-orders/service-orders.repository'
import * as orderReturns from '../modules/order-returns/order-returns.repository'
import { splitStatements } from '../migrations/runner'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/invoice', () => ({ __esModule: true, issueInvoice: jest.fn() }))
jest.mock('../shared/order-installment', () => ({
  __esModule: true, ...jest.requireActual('../shared/order-installment'), assertPaymentRules: jest.fn(),
}))
jest.mock('../shared/order-billing', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/order-billing'),
  getOrderBilling: jest.fn().mockResolvedValue(null),
  upsertOrderBilling: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/order-return', () => ({
  QTY_EPSILON: 1e-6,
  getSaleOrderInfo: jest.fn(),
  getReturnedQuantityByProduct: jest.fn().mockResolvedValue(new Map()),
  getOpenReturnQuantityByProduct: jest.fn().mockResolvedValue(new Map()),
}))

const mockQuery = (pool as any).query as jest.Mock
const getConnection = (pool as any).getConnection as jest.Mock
const piece = jest.requireMock('../shared/order-return') as any

const SCHEMA = 'setes_setes'
const TOO_MUCH = 12000000 // soma lida acima de R$ 9.999.999,99

type Row = Record<string, unknown>

/**
 * Conexão dublada que responde PELO TEXTO do comando (não pela ordem): a soma do totalizador devolve `sums` (uma por chamada,
 * quando é lista), o SELECT da competência do contrato vem vazio, INSERT e UPDATE afetam uma linha e qualquer outra leitura
 * devolve uma linha que serve à trava do pedido, ao produto e aos contadores.
 */
function routedConn(opts: { sums: Row | Row[]; status?: string; productKind?: string }) {
  const queue = Array.isArray(opts.sums) ? [...opts.sums] : null
  const conn = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    query: jest.fn(async (sql: string) => {
      const s = String(sql)
      if (/SUM\(quantity \* unit_value\)/.test(s)) return [[queue ? queue.shift() : opts.sums]]
      if (/^\s*SELECT[\s\S]*tb_contract_item_competence/.test(s)) return [[]]
      if (/^\s*(INSERT|UPDATE)/.test(s)) return [{ affectedRows: 1 }]
      return [[{ status: opts.status ?? 'A', kind: opts.productKind ?? 'M', active: 'S', customerId: 5, id: 50, nextId: 1, nextNumber: 1 }]]
    }),
  }
  getConnection.mockResolvedValue(conn)
  return conn
}
const totalizerWrites = (conn: { query: jest.Mock }) =>
  conn.query.mock.calls.filter(c => /INSERT INTO[\s\S]*tb_order_totalizer/.test(String(c[0])))
const itemInserts = (conn: { query: jest.Mock }) =>
  conn.query.mock.calls.filter(c => /INSERT INTO[\s\S]*\.tb_order_item\b/.test(String(c[0])))
const sums = (productValue: number, over: Row = {}): Row => ({ itemsQtde: 2, productQtde: 2, productValue, discountValue: 0, ...over })

async function caught(p: Promise<unknown>): Promise<any> {
  try { await p } catch (e) { return e }
  throw new Error('era para ter recusado')
}

beforeEach(() => {
  jest.clearAllMocks()
  piece.getReturnedQuantityByProduct.mockResolvedValue(new Map())
  piece.getOpenReturnQuantityByProduct.mockResolvedValue(new Map())
})

// ---------------------------------------------------------------------------------------------------------------------------
// Na entrada: os DTOs
// ---------------------------------------------------------------------------------------------------------------------------
describe.each([
  ['pedido de venda', saleItemDto],
  ['ordem de serviço', serviceItemDto],
])('item do %s: o DTO recusa o que não cabe e entrega o que vai gravar', (_name, dto) => {
  const base = { productId: 1, quantity: 1 }
  const fieldsOf = (body: unknown): string[] => {
    const r = dto.safeParse(body)
    return r.success ? [] : r.error.issues.map(i => i.path.join('.'))
  }

  it('R$ 10.000,00, R$ 99.000,00 e R$ 9.999.999,99 passam INTEIROS (antes o banco gravava 9999.999999)', () => {
    for (const unitValue of [10000, 99000, 9999999.99, 9999999.994999]) {
      const r = dto.safeParse({ ...base, unitValue })
      expect(r.success ? r.data : r.error.issues).toMatchObject({ productId: 1, quantity: 1, unitValue })
    }
    // o maior unitário que o campo aceita só cabe com quantidade menor que 1: × 1 o total arredonda para R$ 10.000.000,00
    const half = dto.safeParse({ productId: 1, quantity: 0.5, unitValue: 9999999.999999 })
    expect(half.success ? half.data : half.error.issues).toMatchObject({ quantity: 0.5, unitValue: 9999999.999999 })
    expect(fieldsOf({ ...base, unitValue: 9999999.999999 })).toEqual(['unitValue'])
  })

  it('o contrato não muda: sem `quantity` vale 1, o desconto pode vir nulo ou faltar, e o ruído binário é limpo', () => {
    const noQuantity = dto.safeParse({ productId: 1, unitValue: 10 })
    expect(noQuantity.success && noQuantity.data.quantity).toBe(1)
    const nullDiscount = dto.safeParse({ ...base, unitValue: 10, discountValue: null })
    expect(nullDiscount.success && nullDiscount.data.discountValue).toBeNull()
    const noDiscount = dto.safeParse({ ...base, unitValue: 10 })
    expect(noDiscount.success).toBe(true)
    expect(noDiscount.success && 'discountValue' in noDiscount.data && noDiscount.data.discountValue !== undefined).toBe(false)
    const noise = dto.safeParse({ ...base, quantity: 0.1 + 0.2, unitValue: 0.1 + 0.2, discountValue: 0.1 + 0.2 })
    expect(noise.success && noise.data).toMatchObject({ quantity: 0.3, unitValue: 0.3, discountValue: 0.3 })
  })

  it('valor unitário acima do teto, negativo ou com 7 casas é recusado no `unitValue`', () => {
    for (const unitValue of [10000000, 1e12, -1, 1.1234567, Number.POSITIVE_INFINITY]) {
      expect(fieldsOf({ ...base, unitValue })).toEqual(expect.arrayContaining(['unitValue']))
    }
    expect(fieldsOf({ ...base, unitValue: 1.123456 })).toEqual([])
  })

  it('quantidade acima do teto, zero ou com 5 casas é recusada na `quantity`', () => {
    for (const quantity of [1e9, 1000000, 0, -1, 1.12345]) {
      expect(fieldsOf({ productId: 1, quantity, unitValue: 1 })).toEqual(expect.arrayContaining(['quantity']))
    }
    expect(fieldsOf({ productId: 1, quantity: 999999.9999, unitValue: 1 })).toEqual([])
    expect(fieldsOf({ productId: 1, quantity: 1.1234, unitValue: 1 })).toEqual([])
  })

  it('desconto acima do teto, negativo ou com 7 casas é recusado no `discountValue`', () => {
    for (const discountValue of [10000000, -0.01, 0.0000001]) {
      expect(fieldsOf({ ...base, unitValue: 1, discountValue })).toEqual(['discountValue'])
    }
    expect(fieldsOf({ ...base, unitValue: 1, discountValue: 9999999.999999 })).toEqual([])
  })

  it('o TOTAL do item (quantidade × unitário) acima de R$ 9.999.999,99 é recusado, com a mensagem no `unitValue`', () => {
    const r = dto.safeParse({ productId: 1, quantity: 2, unitValue: 5000000 })
    expect(r.success).toBe(false)
    expect(!r.success && r.error.issues.map(i => [i.path.join('.'), i.message])).toEqual([
      ['unitValue', 'O total do item (quantidade × valor unitário) passa de R$ 9.999.999,99'],
    ])
    expect(fieldsOf({ productId: 1, quantity: 2, unitValue: 4999999.995 })).toEqual([])   // 9.999.999,99
    expect(fieldsOf({ productId: 1, quantity: 3, unitValue: 3333333.33 })).toEqual([])    // 9.999.999,99
    expect(fieldsOf({ productId: 1, quantity: 1000, unitValue: 10000 })).toEqual(['unitValue'])
  })

  it('campo já recusado no próprio teto não ganha uma segunda mensagem pela conta do total', () => {
    const r = dto.safeParse({ ...base, unitValue: 10000000 })
    expect(!r.success && r.error.issues).toHaveLength(1)
  })
})

describe('quantidade da devolução: o mesmo teto e as mesmas casas do item', () => {
  it('5 casas, 1e9 e zero são recusados; 2.5 passa', () => {
    expect(returnItemQuantityDto.safeParse({ quantity: 1.12345 }).success).toBe(false)
    expect(returnItemQuantityDto.safeParse({ quantity: 1e9 }).success).toBe(false)
    expect(returnItemQuantityDto.safeParse({ quantity: 0 }).success).toBe(false)
    const ok = returnItemQuantityDto.safeParse({ quantity: 2.5 })
    expect(ok.success && ok.data.quantity).toBe(2.5)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// As somas do totalizador: a peça
// ---------------------------------------------------------------------------------------------------------------------------
describe('assertOrderSumsFit — as três somas que o totalizador guarda', () => {
  /** As três somas como o SELECT as traz (sempre as três, sempre número); `over` troca as que o caso quer. */
  const all = (over: Row = {}): any => ({ productValue: 1, productQtde: 1, discountValue: 0, ...over })

  it('aceita o maior valor de cada teto, e a soma em texto numérico', () => {
    expect(() => assertOrderSumsFit({ productValue: 9999999.99, productQtde: 9999999.999, discountValue: 99999999.99 })).not.toThrow()
    expect(() => assertOrderSumsFit(all({ productValue: 9999999.994 }))).not.toThrow()   // arredonda para dentro
    expect(() => assertOrderSumsFit(all({ productValue: 0, productQtde: 0 }))).not.toThrow()   // o pedido sem item vivo
    expect(() => assertOrderSumsFit({ productValue: '9999999.99', productQtde: '2.000', discountValue: '0.00' })).not.toThrow()
  })

  // A guarda NÃO falha aberta: o SELECT traz as três somas com COALESCE; a que falta ou não é número é erro de programa.
  it.each([
    ['falta a soma do valor (o nome da coluna mudou no SELECT)', { productQtde: 2, discountValue: 0, product_value: TOO_MUCH }],
    ['falta a soma das quantidades', { productValue: 1, discountValue: 0 }],
    ['falta a soma dos descontos', { productValue: 1, productQtde: 1 }],
    ['nada veio', {}],
    ['valor nulo', all({ productValue: null })],
    ['valor em texto que não é número', all({ productValue: '12.000.000,00' })],
    ['valor em texto vazio', all({ productValue: '' })],
    ['valor NaN', all({ productValue: Number.NaN })],
    ['quantidade infinita', all({ productQtde: Number.POSITIVE_INFINITY })],
    ['desconto que não é número', all({ discountValue: 'x' })],
  ])('a soma que não veio como número é erro de PROGRAMA, não passa calada nem vira 422: %s', (_name, s) => {
    const err = (() => { try { assertOrderSumsFit(s as any, 'unitValue') } catch (e) { return e as any } })()
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('Error')
    expect(err.statusCode).toBeUndefined()
    expect(err.message).toMatch(/assertOrderSumsFit: a soma `(productValue|productQtde|discountValue)` não veio como número/)
  })

  it.each([
    ['valor que arredonda para fora', all({ productValue: 9999999.995 }), /soma dos itens passa de R\$ 9\.999\.999,99/],
    ['valor', all({ productValue: TOO_MUCH }), /soma dos itens passa de R\$ 9\.999\.999,99/],
    // o teto do valor é em CENTAVOS: 9.999.999,999 caberia na coluna (10,3), mas passa do maior total de 2 casas que ela guarda
    ['valor que a coluna guardaria e o teto em centavos não', all({ productValue: 9999999.999 }), /soma dos itens passa de R\$ 9\.999\.999,99/],
    ['valor em texto', all({ productValue: '12000000.000000' }), /soma dos itens/],
    ['quantidade', all({ productQtde: 10000000 }), /soma das quantidades passa de 9\.999\.999,999/],
    ['quantidade que arredonda para fora', all({ productQtde: 9999999.9995 }), /soma das quantidades/],
    ['desconto', all({ discountValue: 100000000 }), /soma dos descontos passa de R\$ 99\.999\.999,99/],
  ])('recusa a soma que não cabe: %s → 422, sem código de erro', (_name, s, message) => {
    const err = (() => { try { assertOrderSumsFit(s as any, 'unitValue') } catch (e) { return e as any } })()
    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(message)
    expect(err.code).toBeUndefined()
    expect(err.fields).toEqual([{ field: 'unitValue', message: err.message }])
  })

  it('`fields` traz o campo que o chamador informa — ou nada, quando o ato não tem campo no corpo', () => {
    const none = (() => { try { assertOrderSumsFit(all({ productValue: TOO_MUCH })) } catch (e) { return e as any } })()
    expect(none.statusCode).toBe(422)
    expect(none.fields).toBeUndefined()
    const qty = (() => { try { assertOrderSumsFit(all({ productValue: TOO_MUCH }), 'quantity') } catch (e) { return e as any } })()
    expect(qty.fields).toEqual([{ field: 'quantity', message: qty.message }])
  })

  it('itemTotalFits e assertItemQuantityFits: os tetos de quem grava sem DTO', () => {
    expect(itemTotalFits(1, 9999999.99)).toBe(true)
    expect(itemTotalFits(2, 5000000)).toBe(false)
    // o que não é número finito NÃO cabe (o `toCents` daria zero e a conta passaria calada)
    expect(itemTotalFits(Number.NaN, 1)).toBe(false)
    expect(itemTotalFits(1, Number.POSITIVE_INFINITY)).toBe(false)
    expect(itemTotalFits(undefined as any, 1)).toBe(false)
    expect(() => assertItemQuantityFits(999999.9999)).not.toThrow()
    expect(() => assertItemQuantityFits(999999.99994)).not.toThrow()   // arredonda para dentro, como a coluna de 4 casas
    expect(() => assertItemQuantityFits(0.00001)).not.toThrow()
    for (const q of [1000000, 1200000, 999999.99995]) {
      const err = (() => { try { assertItemQuantityFits(q) } catch (e) { return e as any } })()
      expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
      expect(err.code).toBeUndefined()
      expect(err.fields).toBeUndefined()
    }
    // a quantidade que não é número é erro de programa (500), não um 422 dizendo "passa do teto"
    for (const q of [Number.NaN, Number.POSITIVE_INFINITY, undefined as any, 'x' as any]) {
      const err = (() => { try { assertItemQuantityFits(q) } catch (e) { return e as any } })()
      expect(err.name).toBe('Error')
      expect(err.statusCode).toBeUndefined()
      expect(err.message).toMatch(/assertItemQuantityFits: a quantidade não veio como número/)
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// Ao incluir ou alterar item: 422, rollback, totalizador NÃO gravado
// ---------------------------------------------------------------------------------------------------------------------------
describe('quem inclui ou altera item recusa a soma que não cabe (banco dublado)', () => {
  const item = { productId: 3, quantity: 1, unitValue: 6000000 }
  const originItem = (over: Row = {}) => ({ id: 33, productId: 100, quantity: 5, unitValue: 50, ...over })
  const refused = (conn: any, err: any, field?: string) => {
    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(/soma dos itens passa de R\$ 9\.999\.999,99/)
    expect(err.code).toBeUndefined()
    expect(err.fields).toEqual(field ? [{ field, message: err.message }] : undefined)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(totalizerWrites(conn)).toHaveLength(0)
    expect(conn.release).toHaveBeenCalledTimes(1)
  }

  it('pedido de venda, incluir item: 422 com `unitValue`', async () => {
    const conn = routedConn({ sums: sums(TOO_MUCH) })
    refused(conn, await caught(orders.addItem(10, item, SCHEMA, 1)), 'unitValue')
    expect(itemInserts(conn)).toHaveLength(1)   // o item chegou a ser gravado: a conta é sobre a soma LIDA, e o rollback desfaz
  })

  it('pedido de venda, alterar item: 422 com `unitValue`', async () => {
    const conn = routedConn({ sums: sums(TOO_MUCH) })
    refused(conn, await caught(orders.updateItem(10, 1, item, SCHEMA, 1)), 'unitValue')
  })

  it('ordem de serviço, incluir item: 422 com `unitValue`', async () => {
    const conn = routedConn({ sums: sums(TOO_MUCH), productKind: 'S' })
    refused(conn, await caught(serviceOrders.addItem(50, item, SCHEMA, 1)), 'unitValue')
  })

  it('ordem de serviço, alterar item: 422 com `unitValue`', async () => {
    const conn = routedConn({ sums: sums(TOO_MUCH), productKind: 'S' })
    refused(conn, await caught(serviceOrders.updateItem(50, 1, item, SCHEMA, 1)), 'unitValue')
  })

  it('devolução, abrir: 422 SEM `fields` (o ato não tem campo no corpo)', async () => {
    piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
    // dois produtos de R$ 6 milhões: cada item cabe, a soma não — é a guarda do totalizador que recusa, dentro da transação
    mockQuery.mockResolvedValueOnce([[
      originItem({ quantity: 1, unitValue: 6000000 }),
      originItem({ id: 34, productId: 101, quantity: 1, unitValue: 6000000 }),
    ]])
    const conn = routedConn({ sums: sums(TOO_MUCH), status: 'F' })
    refused(conn, await caught(orderReturns.openReturn(77, SCHEMA, 1, 7)))
    expect(itemInserts(conn)).toHaveLength(2)   // gravou os dois itens, leu a soma e desfez
  })

  it('a soma que o SELECT não trouxe (nome de coluna trocado) NÃO confirma: erro de programa, rollback, totalizador não gravado', async () => {
    // o mesmo ato que hoje é recusado com 422 — com a soma sob outro nome, contada como zero, confirmaria e gravaria o totalizador
    const conn = routedConn({ sums: { itemsQtde: 2, product_qtde: 2, product_value: TOO_MUCH, discount_value: 0 } })
    const err = await caught(orders.addItem(10, item, SCHEMA, 1))
    expect(err.name).toBe('Error')
    expect(err.statusCode).toBeUndefined()
    expect(err.message).toMatch(/a soma `productValue` não veio como número/)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(totalizerWrites(conn)).toHaveLength(0)
  })

  it('devolução, editar a quantidade: 422 com `quantity` (a edição pode AUMENTAR a quantidade até o saldo)', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ productId: 100, orderIdOri: 77 }]])
      .mockResolvedValueOnce([[originItem({ quantity: 5, unitValue: 6000000 })]])
    const conn = routedConn({ sums: sums(TOO_MUCH) })
    refused(conn, await caught(orderReturns.updateItemQuantity(42, 1, 2, SCHEMA, 1)), 'quantity')
  })

  // As outras duas somas, em CADA chamador que recusa (os três `recalcTotalizer` são cópias: a soma que um deles deixasse de
  // passar à guarda contaria como zero e passaria calada).
  const small = { productId: 3, quantity: 1, unitValue: 100 }
  const CALLERS: Array<[string, { productKind?: string; status?: string; field?: string; hasDiscount: boolean; run: () => Promise<unknown> }]> = [
    ['pedido de venda, incluir item', { field: 'unitValue', hasDiscount: true, run: () => orders.addItem(10, small, SCHEMA, 1) }],
    ['pedido de venda, alterar item', { field: 'unitValue', hasDiscount: true, run: () => orders.updateItem(10, 1, small, SCHEMA, 1) }],
    ['ordem de serviço, incluir item', { productKind: 'S', field: 'unitValue', hasDiscount: true, run: () => serviceOrders.addItem(50, small, SCHEMA, 1) }],
    ['ordem de serviço, alterar item', { productKind: 'S', field: 'unitValue', hasDiscount: true, run: () => serviceOrders.updateItem(50, 1, small, SCHEMA, 1) }],
    ['devolução, abrir', {
      status: 'F', hasDiscount: false, run: () => {
        piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
        mockQuery.mockResolvedValueOnce([[originItem()]])
        return orderReturns.openReturn(77, SCHEMA, 1, 7)
      },
    }],
    ['devolução, editar a quantidade', {
      field: 'quantity', hasDiscount: false, run: () => {
        mockQuery.mockResolvedValueOnce([[{ productId: 100, orderIdOri: 77 }]]).mockResolvedValueOnce([[originItem()]])
        return orderReturns.updateItemQuantity(42, 1, 2, SCHEMA, 1)
      },
    }],
  ]

  it.each(CALLERS)('%s: a soma das QUANTIDADES que não cabe → 422, rollback, totalizador não gravado', async (_name, c) => {
    const conn = routedConn({ sums: sums(100, { productQtde: 10000000 }), productKind: c.productKind, status: c.status })
    const err = await caught(c.run())
    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(/soma das quantidades passa de 9\.999\.999,999/)
    expect(err.fields).toEqual(c.field ? [{ field: c.field, message: err.message }] : undefined)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(totalizerWrites(conn)).toHaveLength(0)
  })

  it.each(CALLERS.filter(([, c]) => c.hasDiscount))('%s: a soma dos DESCONTOS que não cabe → 422, rollback, totalizador não gravado', async (_name, c) => {
    const conn = routedConn({ sums: sums(100, { discountValue: 100000000 }), productKind: c.productKind, status: c.status })
    const err = await caught(c.run())
    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(/soma dos descontos passa de R\$ 99\.999\.999,99/)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(totalizerWrites(conn)).toHaveLength(0)
  })

  it('rotina mensal: a soma das quantidades que não cabe também desfaz só o cliente e vai para `errors[]`', async () => {
    mockQuery.mockResolvedValueOnce([[
      { contractId: 4, customerId: 209, dtStart: '2026-01-01', dtEnd: null, paymentDay: 10, paymentTypeId: 6, productId: 5, value: 100 },
    ]])
    const conn = routedConn({ sums: sums(100, { productQtde: 10000000 }), productKind: 'S' })
    const report = await serviceOrders.monthlyRun({ year: 2026, month: 9 }, SCHEMA, 1, 7)
    expect(report).toMatchObject({ processed: 1, injected: 0 })
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0].message).toMatch(/soma das quantidades/)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(totalizerWrites(conn)).toHaveLength(0)
  })

  it('a soma que cabe grava o totalizador e confirma (R$ 9.999.999,99 exatos)', async () => {
    const conn = routedConn({ sums: sums(9999999.99) })
    await expect(orders.addItem(10, { productId: 3, quantity: 1, unitValue: 9999999.99 }, SCHEMA, 1)).resolves.toBe(1)
    expect(totalizerWrites(conn)).toHaveLength(1)
    expect(totalizerWrites(conn)[0][1]).toEqual([10, 1, 2, 2, 9999999.99, 0, 9999999.99])
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(conn.rollback).not.toHaveBeenCalled()
  })

  it('rotina mensal: a recusa NÃO propaga — desfaz só aquele cliente, vai para `errors[]` e a rotina segue para o próximo', async () => {
    const contract = (customerId: number, contractId: number) =>
      ({ contractId, customerId, dtStart: '2026-01-01', dtEnd: null, paymentDay: 10, paymentTypeId: 6, productId: 5, value: 100 })
    mockQuery.mockResolvedValueOnce([[contract(209, 4), contract(210, 5)]])
    const conn = routedConn({ sums: [sums(TOO_MUCH), sums(100)], productKind: 'S' })

    const report = await serviceOrders.monthlyRun({ year: 2026, month: 9 }, SCHEMA, 1, 7)

    expect(report).toMatchObject({ processed: 2, injected: 1 })
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0]).toMatchObject({ customerId: 209 })
    expect(report.errors[0].message).toMatch(/soma dos itens passa de R\$ 9\.999\.999,99/)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(itemInserts(conn)).toHaveLength(2)
    expect(totalizerWrites(conn)).toHaveLength(1)   // só o do cliente cuja soma cabe
  })
})

describe('a abertura da devolução recusa a QUANTIDADE somada que não cabe na coluna do item', () => {
  it('duas linhas de 600.000 unidades do mesmo produto somam 1.200.000: 422 antes de qualquer gravação', async () => {
    piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
    mockQuery.mockResolvedValueOnce([[
      { id: 30, productId: 100, quantity: 600000, unitValue: 1 },
      { id: 31, productId: 100, quantity: 600000, unitValue: 1 },
    ]])
    const conn = routedConn({ sums: sums(1200000) })

    const err = await caught(orderReturns.openReturn(77, SCHEMA, 1, 7))

    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(/quantidade do item passa de 999\.999,9999/)
    expect(err.code).toBeUndefined()
    expect(getConnection).not.toHaveBeenCalled()   // nem abriu a transação
    expect(conn.query).not.toHaveBeenCalled()
  })

  // Gate adversarial: o item da devolução é a quantidade SOMADA do produto × o unitário da linha MAIS RECENTE (decisão 2026-08-24).
  // Com o mesmo produto em linhas de preços muito diferentes, o total passa do teto numa venda pequena — a recusa diz o produto.
  it.each([
    ['venda de R$ 19.000,00: 10.000 × 1,00 + 1 × 9.000,00', [[30, 10000, 1], [31, 1, 9000]], /produto 100 .*\(10\.001\) × .*\(R\$ 9\.000,00\)/],
    ['venda de R$ 151.000,00: 100.000 × 0,01 + 1.000 × 150,00', [[30, 100000, 0.01], [31, 1000, 150]], /produto 100 .*\(101\.000\) × .*\(R\$ 150,00\)/],
  ] as Array<[string, number[][], RegExp]>)('o MESMO produto em duas linhas (%s): 422 que diz o produto e a conta, antes de qualquer gravação', async (_name, lines, message) => {
    piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
    mockQuery.mockResolvedValueOnce([lines.map(([id, quantity, unitValue]) => ({ id, productId: 100, quantity, unitValue }))])
    const conn = routedConn({ sums: sums(1) })

    const err = await caught(orderReturns.openReturn(77, SCHEMA, 1, 7))

    expect(err).toMatchObject({ name: 'HttpError', statusCode: 422 })
    expect(err.message).toMatch(/^A devolução não abre: o produto 100 /)
    expect(err.message).toMatch(message)
    expect(err.message).toMatch(/passa de R\$ 9\.999\.999,99/)
    expect(err.code).toBeUndefined()
    expect(err.fields).toBeUndefined()
    expect(getConnection).not.toHaveBeenCalled()   // nem abriu a transação
    expect(conn.query).not.toHaveBeenCalled()
  })

  it('controle: as mesmas quantidades em produtos DIFERENTES abrem (10.000 × 1,00 e 1 × 9.000,00)', async () => {
    piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
    mockQuery.mockResolvedValueOnce([[
      { id: 30, productId: 100, quantity: 10000, unitValue: 1 },
      { id: 31, productId: 101, quantity: 1, unitValue: 9000 },
    ]])
    const conn = routedConn({ sums: sums(19000, { productQtde: 10001 }), status: 'F' })

    await expect(orderReturns.openReturn(77, SCHEMA, 1, 7)).resolves.toBe(1)

    expect(itemInserts(conn).map(c => (c[1] as unknown[]).slice(-2))).toEqual([[10000, 1], [1, 9000]])
    expect(totalizerWrites(conn)).toHaveLength(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
  })

  it('a quantidade que cabe abre a devolução e grava o item com o saldo inteiro', async () => {
    piece.getSaleOrderInfo.mockResolvedValueOnce({ salesmanId: 9, customerId: 55, status: 'F' })
    mockQuery.mockResolvedValueOnce([[{ id: 30, productId: 100, quantity: 999999.9999, unitValue: 1 }]])
    const conn = routedConn({ sums: sums(999999.9999, { productQtde: 999999.9999 }), status: 'F' })

    await expect(orderReturns.openReturn(77, SCHEMA, 1, 7)).resolves.toBe(1)

    expect(itemInserts(conn)).toHaveLength(1)
    expect(itemInserts(conn)[0][1]).toEqual(expect.arrayContaining([999999.9999, 1]))
    expect(totalizerWrites(conn)).toHaveLength(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// Excluir NÃO recusa: o pedido que já está acima do teto tem de poder ser reduzido
// ---------------------------------------------------------------------------------------------------------------------------
describe('a exclusão de item grava o totalizador mesmo com a soma acima do teto', () => {
  it.each([
    ['pedido de venda', () => orders.removeItem(10, 1, SCHEMA, 1), 'M'],
    ['ordem de serviço', () => serviceOrders.removeItem(50, 1, SCHEMA, 1), 'S'],
    ['devolução', () => orderReturns.removeItem(42, 1, SCHEMA, 1), 'M'],
  ])('%s: não recusa, grava e confirma', async (_name, remove, productKind) => {
    const conn = routedConn({ sums: sums(TOO_MUCH), productKind })
    await expect(remove()).resolves.toBeUndefined()
    expect(totalizerWrites(conn)).toHaveLength(1)
    expect(totalizerWrites(conn)[0][1]).toEqual(expect.arrayContaining([TOO_MUCH]))
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(conn.rollback).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// Cerca: QUEM recusa — os onze chamadores do `recalcTotalizer`, lidos do fonte
// ---------------------------------------------------------------------------------------------------------------------------
describe('cerca dos chamadores do recalcTotalizer: sete recusam, quatro não', () => {
  const MODULES = path.join(__dirname, '..', 'modules')
  /** Em cada repositório, a função exportada de onde sai cada chamada e o `refuse` que ela passa (`null` = não recusa). */
  function callersOf(file: string): Array<[string, string | null]> {
    const text = fs.readFileSync(path.join(MODULES, file), 'utf8').replace(/\r\n/g, '\n')
    const out: Array<[string, string | null]> = []
    let current = ''
    for (const line of text.split('\n')) {
      const fn = /^export async function (\w+)\(/.exec(line)
      if (fn) current = fn[1]
      if (/^async function recalcTotalizer\(/.test(line)) continue
      const call = /recalcTotalizer\((.*)\)\s*$/.exec(line)
      if (call) {
        const refuse = /\{ refuse: ('?\w+'?) \}/.exec(call[1])
        out.push([current, refuse ? refuse[1] : null])
      } else if (line.includes('recalcTotalizer(')) {
        throw new Error(`${file}: chamada de recalcTotalizer que a cerca não soube ler: ${line.trim()}`)
      }
    }
    return out
  }

  it('pedido de venda: incluir e alterar recusam (2); excluir não (1)', () => {
    expect(callersOf('orders/orders.repository.ts')).toEqual([
      ['addItem', "'unitValue'"], ['updateItem', "'unitValue'"], ['removeItem', null],
    ])
  })

  it('ordem de serviço: incluir, alterar e a rotina mensal recusam (3); excluir e faturar não (2)', () => {
    expect(callersOf('service-orders/service-orders.repository.ts')).toEqual([
      ['addItem', "'unitValue'"], ['updateItem', "'unitValue'"], ['removeItem', null],
      ['monthlyRun', 'true'], ['generateInvoice', null],
    ])
  })

  it('devolução: abrir e editar a quantidade recusam (2); excluir não (1)', () => {
    expect(callersOf('order-returns/order-returns.repository.ts')).toEqual([
      ['openReturn', 'true'], ['updateItemQuantity', "'quantity'"], ['removeItem', null],
    ])
  })

  it('em todo o `src`, só esses três repositórios trazem comando que grava `tb_order_item` ou `tb_order_totalizer` pelo nome (com qualquer prefixo de schema)', () => {
    const SRC = path.join(__dirname, '..')
    // INSERT, UPDATE, DELETE ou REPLACE na tabela, com `\`${qualquer}\`.`, `schema.` ou sem prefixo; `tb_order_item_icms` e afins não contam
    const WRITE = /(INSERT INTO|UPDATE|DELETE FROM|REPLACE INTO)\s+(?:\\`[^`]*\\`\.|`[^`]*`\.|\w+\.)?`?tb_order_(item|totalizer)`?(?!\w)/g
    const writers = new Map<string, number>()
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full); continue }
        if (!entry.name.endsWith('.ts')) continue
        const hits = fs.readFileSync(full, 'utf8').match(WRITE)
        if (hits) writers.set(path.relative(SRC, full).replace(/\\/g, '/'), hits.length)
      }
    }
    walk(SRC)
    // em cada um: INSERT do item, UPDATE da alteração, UPDATE da exclusão e o INSERT do totalizador
    expect(Object.fromEntries([...writers].sort())).toEqual({
      'modules/order-returns/order-returns.repository.ts': 4,
      'modules/orders/orders.repository.ts': 4,
      'modules/service-orders/service-orders.repository.ts': 4,
    })
  })

  // Gate adversarial: o dublê responde à soma com os nomes certos — sem esta cerca, trocar um nome de coluna ou o filtro do SELECT
  // não derrubava teste nenhum. A guarda lê exatamente estes nomes (`assertOrderSumsFit`).
  it.each([
    ['modules/orders/orders.repository.ts', true],
    ['modules/service-orders/service-orders.repository.ts', true],
    ['modules/order-returns/order-returns.repository.ts', false],
  ] as Array<[string, boolean]>)('o SELECT das somas de %s traz os nomes que a guarda lê, com COALESCE, só dos itens vivos do pedido', (file, hasDiscount) => {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    const start = source.indexOf('async function recalcTotalizer(')
    const body = source.slice(start, source.indexOf('INSERT INTO', start)).replace(/\s+/g, ' ')
    expect(start).toBeGreaterThan(-1)
    expect(body).toContain('COALESCE(SUM(quantity), 0) AS productQtde')
    expect(body).toContain('COALESCE(SUM(quantity * unit_value), 0) AS productValue')
    expect(body.includes('COALESCE(SUM(COALESCE(discount_value,0)), 0) AS discountValue')).toBe(hasDiscount)
    expect(body).toContain("WHERE tb_order_id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`")
    // a devolução informa o desconto 0 à guarda (o totalizador dela grava 0)
    expect(body.includes('assertOrderSumsFit({ ...s, discountValue: 0 }')).toBe(!hasDiscount)
    expect(body.includes('assertOrderSumsFit(s, ')).toBe(hasDiscount)
  })

  it('e nenhum arquivo do `src` traz o nome dessas tabelas como texto solto — o que um comando com tabela variável (`${table}`) precisaria', () => {
    // a regex de cima não vê `UPDATE \`${s}\`.${table}` (há comandos assim em billing.repository.ts e invoice-cancel.ts, para as
    // tabelas de imposto do item); para chegar a `tb_order_item` por esse caminho o nome teria de estar numa lista, entre aspas
    const SRC = path.join(__dirname, '..')
    const LITERAL = /['"]tb_order_(item|totalizer)['"]/   // entre aspas (o texto de um valor); entre crases é citação em comentário
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { if (entry.name !== '__tests__' && entry.name !== 'migrations') walk(full); continue }
        if (entry.name.endsWith('.ts') && LITERAL.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(SRC, full).replace(/\\/g, '/'))
      }
    }
    walk(SRC)
    expect(hits).toEqual([])
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// Cerca: os tetos da peça cabem nas colunas como o SQL as escreve
// ---------------------------------------------------------------------------------------------------------------------------
describe('cerca dos tetos contra o SQL (baseline e migration 093)', () => {
  const SQL = path.join(__dirname, '..', 'migrations', 'sql')
  const read = (f: string) => fs.readFileSync(path.join(SQL, f), 'utf8').replace(/\r\n/g, '\n')

  /** `[precisão, casas]` da coluna no CREATE TABLE do baseline. */
  function baselineDecimal(table: string, column: string): [number, number] {
    const text = read('001_baseline.sql')
    const start = text.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)
    if (start < 0) throw new Error(`${table} não achada no baseline`)
    const create = text.slice(start, text.indexOf('\n)', start))
    const m = new RegExp('\\n\\s+`' + column + '` decimal\\((\\d+),(\\d+)\\)').exec(create)
    if (!m) throw new Error(`${table}.${column} não é decimal no baseline`)
    return [Number(m[1]), Number(m[2])]
  }
  /** `[precisão, casas]` da coluna na 093. */
  function migrationDecimal(table: string, column: string): [number, number] {
    const alter = splitStatements(read('093_order_item_value_precision.sql')).find(s => s.startsWith(`ALTER TABLE \`${table}\``))
    const m = new RegExp('MODIFY COLUMN `' + column + '` DECIMAL\\((\\d+),(\\d+)\\)').exec(alter ?? '')
    if (!m) throw new Error(`${table}.${column} não está na 093`)
    return [Number(m[1]), Number(m[2])]
  }
  /** O maior número que `DECIMAL(p,s)` guarda, em unidades de 10^-s (inteiro exato). */
  const maxUnits = (p: number) => 10 ** p - 1

  it('valor unitário e desconto: os 7 inteiros e as 6 casas do DTO cabem no DECIMAL(19,6) da 093', () => {
    for (const column of ['unit_value', 'discount_value']) {
      const [p, s] = migrationDecimal('tb_order_item', column)
      expect(s).toBe(6)
      expect(p - s).toBeGreaterThanOrEqual(13)
      expect(ORDER_ITEM_MONEY_MAX).toBeLessThanOrEqual(10 ** (p - s))
    }
    expect(ORDER_ITEM_MONEY_MAX).toBe(9999999.999999)
  })

  it('quantidade do item: o teto do DTO é o maior valor de `tb_order_item.quantity`', () => {
    const [p, s] = baselineDecimal('tb_order_item', 'quantity')
    expect([p, s]).toEqual([10, 4])
    expect(Math.round(ORDER_ITEM_QUANTITY_MAX * 10 ** s)).toBe(maxUnits(p))
  })

  it('as três somas: os tetos são os maiores valores das colunas do totalizador', () => {
    const qtde = baselineDecimal('tb_order_totalizer', 'product_qtde')
    expect(qtde).toEqual([10, 3])
    expect(ORDER_QTDE_MAX_THOUSANDTHS).toBe(maxUnits(qtde[0]))

    const value = baselineDecimal('tb_order_totalizer', 'product_value')
    expect(value).toEqual([10, 3])
    // a coluna guarda até 9.999.999,999; o teto é em centavos inteiros: o maior total em 2 casas que cabe nela
    expect(ORDER_TOTAL_MAX_CENTS).toBe(Math.floor(maxUnits(value[0]) / 10))

    const discount = baselineDecimal('tb_order_totalizer', 'discount_value')
    expect(discount).toEqual([10, 2])
    expect(ORDER_DISCOUNT_MAX_CENTS).toBe(maxUnits(discount[0]))

    const total = baselineDecimal('tb_order_totalizer', 'total_value')
    expect(total[1]).toBe(2)
    expect(ORDER_TOTAL_MAX_CENTS).toBeLessThanOrEqual(maxUnits(total[0]))   // o total (valor − desconto) cabe por construção
  })

  it('nenhuma migration depois do baseline mexe no tipo das colunas do totalizador nem na quantidade do item', () => {
    const files = fs.readdirSync(SQL).filter(f => f.endsWith('.sql') && !f.startsWith('001_'))
    for (const file of files) {
      for (const s of splitStatements(read(file))) {
        if (/ALTER TABLE `tb_order_totalizer`/.test(s)) {
          expect({ file, hit: /(MODIFY|CHANGE)( COLUMN)? `(product_qtde|product_value|discount_value|total_value)`/.test(s) })
            .toEqual({ file, hit: false })
        }
        if (/ALTER TABLE `tb_order_item`/.test(s)) {
          expect({ file, hit: /(MODIFY|CHANGE)( COLUMN)? `quantity`/.test(s) }).toEqual({ file, hit: false })
        }
      }
    }
  })
})
