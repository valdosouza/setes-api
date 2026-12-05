/**
 * NFE.E1.P10.T2 (Q-NFE-P1-6 do setes-app; D-NE279) — o detalhe do pedido (`getOrder`) e o da devolução (`getReturn`) devolvem
 * `invoiceDtEmission` (`tb_invoice.dt_emission`, AAAA-MM-DD), nulo sem nota viva, para o aviso dos 7 dias do app.
 * pool.query mockado (molde de `orders-list-invoice-fields.test.ts`): prova o SQL (o JOIN `inv` e a coluna) e a repassagem da linha
 * pelo `fetchOrder` e pelo `fetchReturn`.
 */
import pool from '../shared/db/connection'
import { fetchOrder } from '../modules/orders/orders.service'
import { fetchReturn } from '../modules/order-returns/order-returns.service'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))

const mockQuery = (pool as any).query as jest.Mock
const scope = { schemaName: 'setes_setes', institutionId: 1, userId: 7 }

const COLUMN = /DATE_FORMAT\(inv\.dt_emission, '%Y-%m-%d'\) AS invoiceDtEmission/

const orderHead = { id: 10, number: 5, customerId: 3, customerName: 'C', salesmanId: 9, salesmanName: 'V', status: 'F',
  dtRecord: '2026-12-01', totalValue: 100 }
const returnHead = { id: 20, number: 2, status: 'F', dtRecord: '2026-12-02', originOrderId: 10, originNumber: 5, customerId: 3,
  customerName: 'C', totalValue: 40 }

/** O cabeçalho é o comando que traz a coluna; os demais (itens, saldo devolvível) voltam vazios. */
const answer = (head: object) => mockQuery.mockImplementation(async (sql: string) => (COLUMN.test(sql) ? [[head]] : [[]]))
const headerSql = (): string => mockQuery.mock.calls.map(c => c[0] as string).find(s => COLUMN.test(s))!

describe('NFE.E1.P10.T2 — invoiceDtEmission no detalhe do pedido e da devolução', () => {
  beforeEach(() => mockQuery.mockReset())

  it('getOrder: o cabeçalho lê a data do JOIN inv da nota VIVA do pedido', async () => {
    answer({ ...orderHead, invoiceDtEmission: '2026-11-27' })
    await fetchOrder(10, scope)
    const sql = headerSql()
    expect(sql).toMatch(COLUMN)
    expect(sql).toMatch(/LEFT JOIN `setes_setes`\.tb_invoice inv\s+ON inv\.id = s\.id AND inv\.tb_institution_id = s\.tb_institution_id\s+AND inv\.terminal = s\.terminal AND inv\.deleted = 'N'/)
  })

  it('getOrder: a data volta como veio; sem nota volta nula', async () => {
    answer({ ...orderHead, invoiceDtEmission: '2026-11-27' })
    expect(await fetchOrder(10, scope)).toMatchObject({ id: 10, invoiceDtEmission: '2026-11-27' })
    answer({ ...orderHead, status: 'A', invoiceDtEmission: null })
    expect(await fetchOrder(10, scope)).toMatchObject({ id: 10, status: 'A', invoiceDtEmission: null })
  })

  it('getReturn: o cabeçalho lê a data do JOIN inv da nota VIVA da devolução (a nota tem o id da devolução)', async () => {
    answer({ ...returnHead, invoiceDtEmission: '2026-11-28' })
    await fetchReturn(20, scope)
    const sql = headerSql()
    expect(sql).toMatch(COLUMN)
    expect(sql).toMatch(/LEFT JOIN `setes_setes`\.tb_invoice inv\s+ON inv\.id = r\.id AND inv\.tb_institution_id = r\.tb_institution_id\s+AND inv\.terminal = r\.terminal AND inv\.deleted = 'N'/)
  })

  it('getReturn: a data volta como veio; sem nota volta nula; os itens seguem', async () => {
    answer({ ...returnHead, invoiceDtEmission: '2026-11-28' })
    expect(await fetchReturn(20, scope)).toMatchObject({ id: 20, invoiceDtEmission: '2026-11-28', items: [] })
    answer({ ...returnHead, status: 'A', invoiceDtEmission: null })
    expect(await fetchReturn(20, scope)).toMatchObject({ id: 20, status: 'A', invoiceDtEmission: null, items: [] })
  })
})
