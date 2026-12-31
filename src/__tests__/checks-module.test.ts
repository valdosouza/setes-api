/// <reference types="jest" />
// Módulo checks: parseState, 404 no detalhe/ações, e o wiring do
// service para a peça @shared/check (mocada — já coberta em check.test.ts).
import pool from '../shared/db/connection'
import { parseState, fetchCheck } from '../modules/checks/checks.service'
import { listOpenPayables } from '../modules/checks/checks.repository'
import { TITLE_ENTITY_ID_SQL } from '../shared/financial-settlement'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/check', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/check'),
  reverseCheckEvent: jest.fn(),
  depositCheck: jest.fn(),
}))

const mockQuery = (pool as any).query as jest.Mock
const scope = { schemaName: 'setes_setes', institutionId: 1, userId: 7 }

beforeEach(() => jest.clearAllMocks())

describe('parseState', () => {
  it('aceita os 6 estados e vazio; recusa qualquer outro valor', () => {
    for (const s of ['custody', 'bank', 'factoring', 'supplier', 'refunded', 'collection', '']) {
      expect(parseState(s)).toBe(s)
    }
    expect(() => parseState('xx')).toThrow(expect.objectContaining({ statusCode: 400, code: 'INVALID_STATUS' }))
  })
})

describe('listOpenPayables — Q-A26: saldo pela peça única (OPEN_BALANCE_SQL)', () => {
  it('só títulos a PAGAR e saldo com juros/multa/desconto (4º consumidor da peça)', async () => {
    mockQuery.mockResolvedValueOnce([[{ orderId: 6569, parcel: 1, balance: 0 }]])
    await listOpenPayables('', 'setes_setes', 1)
    const sql = String(mockQuery.mock.calls[0][0])
    expect(sql).toMatch(/fb\.operation = 'D'/)
    expect(sql).toMatch(/COALESCE\(p\.interest_value, 0\)[\s\S]*COALESCE\(p\.late_value, 0\)[\s\S]*\+ COALESCE\(p\.discount_value, 0\)/)
    expect(sql).toMatch(/HAVING balance > 0/)
  })
  it('FIN.E5.P6: o nome e o filtro saem da entidade do título em toda origem (devolução inclusive)', async () => {
    mockQuery.mockResolvedValueOnce([[]])
    await listOpenPayables('ana', 'setes_setes', 1)
    const [sql, params] = mockQuery.mock.calls[0]
    for (const table of ['tb_order_service', 'tb_order_financial', 'tb_order_stock_adjust', 'tb_order_purchase']) {
      expect(sql).toContain(`LEFT JOIN \`setes_setes\`.${table} `)
    }
    expect(sql).toContain(`LEFT JOIN setes_central.tb_entity e ON e.id = ${TITLE_ENTITY_ID_SQL('setes_setes')}`)
    expect(sql).not.toMatch(/JOIN `setes_setes`\.tb_order_sale\b/)
    expect(sql).toContain('e.nick_trade LIKE ? OR e.name_company LIKE ? OR fb.number LIKE ?')
    expect(params).toEqual([1, '%ana%', '%ana%', '%ana%', '%ana%'])
  })
})

describe('fetchCheck', () => {
  it('404 quando o cheque não existe', async () => {
    mockQuery.mockResolvedValueOnce([[]])
    await expect(fetchCheck(99, scope)).rejects.toMatchObject({ statusCode: 404 })
  })
})
