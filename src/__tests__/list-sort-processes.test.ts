/// <reference types="jest" />
// A ordenação nas 6 listas de processo (SETES-APP#54; PAG.E3.P3): em cada aba e com filtro, a escolha
// muda só o ORDER BY — o que a lista traz, o total e os parâmetros ficam iguais.
import pool from '../shared/db/connection'
import { ListSorting, orderBySql, parseSort, publicSortOptions } from '../shared/list'
import * as serviceOrders from '../modules/service-orders/service-orders.controller'
import * as orderReturns from '../modules/order-returns/order-returns.controller'
import * as bankSlips from '../modules/bank-slips/bank-slips.controller'
import * as checks from '../modules/checks/checks.controller'
import * as settlements from '../modules/settlements/settlements.controller'
import { SERVICE_ORDER_LIST_SORTING } from '../modules/service-orders/service-orders.repository'
import { ORDER_RETURN_LIST_SORTING } from '../modules/order-returns/order-returns.repository'
import { BANK_SLIP_LIST_SORTING } from '../modules/bank-slips/bank-slips.repository'
import { CHECK_LIST_SORTING } from '../modules/checks/checks.repository'
import { BILL_LIST_SORTING, SETTLED_LIST_SORTING } from '../modules/settlements/settlements.repository'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/interface-config', () => ({
  ...jest.requireActual('../shared/interface-config'), getConfigContent: jest.fn().mockResolvedValue(null),
}))

type Route = (req: any, res: any) => Promise<void>
type Query = Record<string, string>
const tabs = (...states: string[]): Query[] => states.map(status => ({ status }))
/** [rótulo, rota, declaração, ORDER BY de antes por extenso (+ terminal, que completa a chave em quatro), abas] */
const LISTS: [string, Route, ListSorting, string, Query[]][] = [
  ['service-orders', serviceOrders.list, SERVICE_ORDER_LIST_SORTING,
    `(o.status = 'A') DESC, c.number DESC, c.id DESC, c.terminal`, tabs('', 'A', 'F')],
  ['order-returns', orderReturns.list, ORDER_RETURN_LIST_SORTING,
    'o.status, r.id DESC, r.terminal', tabs('', 'A', 'F')],
  ['bank-slips', bankSlips.list, BANK_SLIP_LIST_SORTING,
    'bs.dt_expiration DESC, bs.id DESC', [...tabs('', 'open', 'settled', 'cancelled'), { status: 'open', pending: '1' }]],
  ['checks', checks.list, CHECK_LIST_SORTING,
    'c.dt_check DESC, c.id DESC', tabs('', 'custody', 'bank', 'factoring', 'supplier', 'refunded', 'collection')],
  ['settlements-bills', settlements.bills, BILL_LIST_SORTING,
    'f.dt_expiration, f.tb_order_id, f.parcel, f.terminal', [...tabs('', 'open', 'settled'), { status: 'open', kind: 'RA' }]],
  ['settlements-settled', settlements.settled, SETTLED_LIST_SORTING,
    'p.created_at DESC, p.tb_order_id, p.parcel, p.event, p.terminal', [{}]],
]

const mockQuery = pool.query as unknown as jest.Mock

async function call(route: Route, query: Query) {
  mockQuery.mockReset().mockImplementation(async (sql: string) =>
    /^\s*SELECT COUNT\(\*\) AS total/.test(sql) ? [[{ total: 3 }]] : [[]])
  const json = jest.fn()
  await route(
    { query, params: {}, institution: { schemaName: 'setes_x', institutionId: 7, userId: 9, role: 'admin' } },
    { json, status: jest.fn().mockReturnThis() })
  const calls = mockQuery.mock.calls.map(c => ({ sql: String(c[0]), params: c[1] }))
  const pages = calls.filter(c => /LIMIT \? OFFSET \?/.test(c.sql))
  const counts = calls.filter(c => /^\s*SELECT COUNT\(\*\) AS total/.test(c.sql))
  expect([pages.length, counts.length]).toEqual([1, 1])
  // o ÚLTIMO ORDER BY: boletos e cheques têm outros dentro das subconsultas
  const at = pages[0].sql.lastIndexOf('ORDER BY ')
  return {
    body: json.mock.calls[0][0],
    orderBy: pages[0].sql.slice(at + 'ORDER BY '.length).replace(/\s+LIMIT \? OFFSET \?[\s\S]*$/, ''),
    /** tudo o que NÃO pode mudar com a ordem */
    rest: { head: pages[0].sql.slice(0, at), params: pages[0].params, count: counts[0] },
  }
}

describe.each(LISTS)('%s', (label, route, sorting, before, queries) => {
  const everyQuery = queries.flatMap(q => [q, { ...q, filter: '12', page: '2' }])

  it('sem escolha, ou com escolha inválida, a ordem é a de antes em toda aba', async () => {
    for (const query of everyQuery) {
      for (const extra of [{}, { sort: 'gone:asc' }] as Query[]) {
        const r = await call(route, { ...query, ...extra })
        expect(r.orderBy).toBe(before)
        expect(r.body).toMatchObject({ ok: true, total: 3, sort: null, sortOptions: publicSortOptions(sorting) })
      }
    }
  })

  it('cada opção, nas duas direções: muda só o ORDER BY, dentro da aba e do filtro', async () => {
    for (const query of everyQuery) {
      const base = await call(route, query)
      for (const { key } of sorting.options) {
        for (const direction of ['asc', 'desc'] as const) {
          const r = await call(route, { ...query, sort: `${key}:${direction}` })
          expect(r.body.sort).toBe(`${key}:${direction}`)
          expect(r.orderBy).toBe(orderBySql(sorting, { key, direction }))
          expect(r.rest).toEqual(base.rest)
        }
      }
    }
  })

  it('declaração: chaves únicas, rótulo da lista, expressão sem parâmetro nem schema; apelido existe no SELECT', async () => {
    const keys = sorting.options.map(o => o.key)
    expect(new Set(keys).size).toBe(keys.length)
    const { rest } = await call(route, {})
    for (const o of sorting.options) {
      expect(parseSort(`${o.key}:asc`, sorting)).not.toBeNull()
      expect(o.labelKey).toBe(`sort.${label}.${o.key}`)
      expect(o.expr).not.toMatch(/\?|setes_|`|\$\{/)
      if (/^\w+$/.test(o.expr)) expect(rest.head).toContain(` AS ${o.expr}`)
    }
  })
})
