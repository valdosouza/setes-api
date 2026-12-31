/// <reference types="jest" />
// O nome do cliente nos títulos e nas baixas de TODA origem (PAG.E3.P4, PM-78): a lista, a contagem, o
// filtro, o critério, a ordenação e o lookup leem a mesma entidade, e a venda não pode repetir título.
import pool from '../shared/db/connection'
import { ListQuery, NO_CRITERIA, compileCriteria } from '../shared/list'
import {
  BILL_SEARCH_CRITERIA, SETTLED_SEARCH_CRITERIA, listBillEntityLookup, listBills, listSettled,
} from '../modules/settlements/settlements.repository'
import { getTitleEntityIdTx } from '../shared/financial-settlement'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() },
}))

const mockQuery = pool.query as unknown as jest.Mock
const flat = (sql: string) => sql.replace(/\s+/g, ' ')
const query = (extra: Partial<ListQuery> = {}): ListQuery =>
  ({ filter: '', page: 1, pageSize: 25, offset: 0, criteria: NO_CRITERIA, ...extra })

const KEY = (a: string) =>
  `${a}.id = f.tb_order_id AND ${a}.tb_institution_id = f.tb_institution_id AND ${a}.terminal = f.terminal`
const ENTITY_ID = 'COALESCE(osv.tb_customer_id, ofn.tb_entity_id, '
  + `(SELECT MIN(osl.tb_customer_id) FROM \`setes_x\`.tb_order_sale osl WHERE ${KEY('osl')}), `
  + 'oaj.tb_entity_id, opu.tb_provider_id)'
const BRANCHES: [string, string][] = [['tb_order_service', 'osv'], ['tb_order_financial', 'ofn'],
  ['tb_order_stock_adjust', 'oaj'], ['tb_order_purchase', 'opu']]

async function run(f: () => Promise<unknown>) {
  mockQuery.mockReset().mockImplementation(async (sql: string) =>
    /^\s*SELECT COUNT\(\*\) AS total/.test(sql) ? [[{ total: 1 }]] : [[]])
  await f()
  return mockQuery.mock.calls.map(c => ({ sql: flat(String(c[0])), params: c[1] as unknown[] }))
}

function expectBranches(sql: string): void {
  for (const [table, alias] of BRANCHES) {
    expect(sql).toContain(`LEFT JOIN \`setes_x\`.${table} ${alias} ON ${KEY(alias)}`)
  }
  // a chave de tb_order_sale tem o vendedor: JOIN repetiria o título
  expect(sql).not.toMatch(/JOIN `setes_x`\.tb_order_sale\b/)
}

const LISTS = [
  ['títulos', (q: ListQuery) => listBills('', '', q, 'setes_x', 7), BILL_SEARCH_CRITERIA],
  ['baixas', (q: ListQuery) => listSettled(q, 'setes_x', 7), SETTLED_SEARCH_CRITERIA],
] as const

describe.each(LISTS)('lista de %s', (_label, list, criteria) => {
  it('página e contagem resolvem a entidade pelas cinco origens, com as de antes na frente', async () => {
    const calls = await run(() => list(query()))
    expect(calls).toHaveLength(2)
    for (const { sql } of calls) {
      expectBranches(sql)
      expect(sql).toContain(`LEFT JOIN setes_central.tb_entity e ON e.id = ${ENTITY_ID}`)
    }
    expect(calls[0].sql).toContain('COALESCE(e.nick_trade, e.name_company) AS entityName')
  })

  it('filtro, critério por nome e ordenação agem sobre essa entidade, na página e na contagem', async () => {
    const byName = compileCriteria(JSON.stringify({ entityName: 'silva' }), criteria)
    const [page, count] = await run(() => list(query({
      filter: 'ana', criteria: byName, sort: { key: 'entityName', direction: 'asc' } })))
    for (const { sql, params } of [page, count]) {
      expect(sql).toContain('e.nick_trade LIKE ? OR e.name_company LIKE ? OR b.number LIKE ?')
      expect(sql).toContain(flat(byName.sql).trim())
      expect(params).toEqual(expect.arrayContaining(['%ana%', ...byName.params]))
    }
    expect(page.sql.slice(page.sql.lastIndexOf('ORDER BY'))).toContain('COALESCE(e.nick_trade, e.name_company)')
  })
})

it('o critério por entidade dos títulos compara a entidade resolvida', async () => {
  const byEntity = compileCriteria(JSON.stringify({ entity: 42 }), BILL_SEARCH_CRITERIA)
  expect(byEntity.sql).toContain('e.id')
  const calls = await run(() => listBills('', '', query({ criteria: byEntity }), 'setes_x', 7))
  for (const { sql, params } of calls) {
    expect(sql).toContain(flat(byEntity.sql).trim())
    expect(params).toContain(42)
  }
})

it('o lookup oferece as entidades das mesmas origens', async () => {
  const [{ sql, params }] = await run(() => listBillEntityLookup('ana', 'setes_x', 7))
  expectBranches(sql)
  expect(sql).toContain(`SELECT DISTINCT ${ENTITY_ID} AS id FROM \`setes_x\`.tb_financial f`)
  expect(sql.match(/tb_entity e\b/g)).toHaveLength(1)
  expect(params).toEqual([7, '%ana%', '%ana%', '%ana%'])
})

describe('getTitleEntityIdTx — a entidade de um título, na conexão de quem chama', () => {
  it('uma leitura só, sem trava, pelas mesmas origens e com a chave do título', async () => {
    const conn = { query: jest.fn().mockResolvedValue([[{ entityId: '42' }]]) }
    mockQuery.mockReset()
    await expect(getTitleEntityIdTx(conn as any, 'setes_x', 7, 50, 2)).resolves.toBe(42)
    expect(mockQuery).not.toHaveBeenCalled()
    expect(conn.query).toHaveBeenCalledTimes(1)
    const [sql, params] = conn.query.mock.calls[0]
    expectBranches(flat(sql))
    expect(flat(sql)).toContain(`SELECT ${ENTITY_ID} AS entityId FROM`)
    expect(sql).not.toMatch(/FOR UPDATE/)
    expect(params).toEqual([7, 50, 2])
  })

  it.each([[[]], [[{ entityId: null }]]])('sem entidade devolve nulo (%j)', async rows => {
    await expect(getTitleEntityIdTx({ query: jest.fn().mockResolvedValue([rows]) } as any, 'setes_x', 7, 50, 2))
      .resolves.toBeNull()
  })
})
