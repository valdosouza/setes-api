/// <reference types="jest" />
// PROD.E11.P1 (ERP-DESKTOP-SINCRONIZADOR#8, D-PR79): quem lê "mercadoria" fora do cadastro usa o predicado da peça
// @shared/product-kind (P, M, C) — o produto C entra no pedido e na devolução como P e M; o serviço segue só o S.
import pool from '../shared/db/connection'
import { listProductsLookup as orderProductsLookup } from '../modules/orders/orders.repository'
import { getReturnableProducts } from '../modules/order-returns/order-returns.repository'
import { assertReturnableInTx } from '../shared/order-return/order-return'
import { listProductsLookup as taxRuleProductsLookup } from '../modules/tax-rules/tax-rules.repository'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))

const mockQuery = (pool as any).query as jest.Mock
const MERCH = "p.kind IN ('P', 'M', 'C')"

beforeEach(() => {
  jest.clearAllMocks()
  mockQuery.mockResolvedValue([[]])
})

describe('pedido — lookup de itens', () => {
  it('ramo mercadoria: o predicado da peça (o C entra)', async () => {
    await orderProductsLookup('merchandise', '', 'setes_setes', 1)
    expect(mockQuery.mock.calls[0][0]).toContain(MERCH)
    expect(mockQuery.mock.calls[0][0]).not.toContain("p.kind = 'S'")
  })

  it('ramo serviço: só o S (o C nunca aparece como serviço)', async () => {
    await orderProductsLookup('service', '', 'setes_setes', 1)
    expect(mockQuery.mock.calls[0][0]).toContain("p.kind = 'S'")
    expect(mockQuery.mock.calls[0][0]).not.toContain(MERCH)
  })
})

describe('devolução', () => {
  it('itens devolvíveis do pedido de origem: o JOIN do produto usa o predicado da peça (o C vendido pode voltar)', async () => {
    await getReturnableProducts('setes_setes', 1, 50)
    const items = mockQuery.mock.calls.find(c => (c[0] as string).includes('FROM `setes_setes`.tb_order_item i'))!
    expect(items[0]).toContain(`AND ${MERCH}`)
  })

  it('conferência sob a trava, no faturamento da devolução: os itens vivos de mercadoria pelo predicado da peça', async () => {
    const conn: any = {
      query: jest.fn()
        .mockResolvedValueOnce([[{ id: 50, status: 'F' }]])   // trava do pedido original
        .mockResolvedValue([[]]),
    }
    await assertReturnableInTx(conn, 'setes_setes', 1, 60,
      { orderIdOri: 50, salesmanId: 1, customerId: 1, links: [] }).catch(() => undefined)
    const live = (conn.query.mock.calls as any[][]).find(c => (c[0] as string).includes('SELECT i.id, i.kind, i.quantity'))!
    expect(live[0]).toContain(MERCH)
    expect(live[1]).toEqual([60, 1])
  })
})

describe('regra de tributação — lookup do critério produto', () => {
  it('o lookup de produto da regra de mercadoria usa o predicado da peça (o C pode ter regra — a 157 do produto 677)', async () => {
    await taxRuleProductsLookup('', 'setes_setes', 1)
    expect(mockQuery.mock.calls[0][0]).toContain("AND kind IN ('P', 'M', 'C')")
  })
})
