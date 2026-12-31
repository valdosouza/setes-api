/// <reference types="jest" />
// Ordenação das listas escolhida pelo usuário (SETES-APP#52 a #55; PAG.E3.P1).
import { Request } from 'express'
import {
  ListSorting, orderBySql, pagedEnvelope, parseListQuery, parseSort, publicSortOptions,
} from '../shared/list'
import pool from '../shared/db/connection'
import { list as listCustomersRoute } from '../modules/customers/customers.controller'
import { list as listOrdersRoute } from '../modules/orders/orders.controller'
import { CUSTOMER_LIST_SORTING } from '../modules/customers/customers.repository'
import { ORDER_LIST_SORTING } from '../modules/orders/orders.repository'

jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn() } }))
jest.mock('../shared/customer-wallet', () => ({ walletSalesmanId: jest.fn().mockResolvedValue(null) }))
jest.mock('../shared/interface-config', () => ({ getConfigContent: jest.fn().mockResolvedValue(null) }))

const SORTING: ListSorting = {
  options: [
    { key: 'name', labelKey: 'sort.x.name', expr: 'COALESCE(e.a, e.b)', initialDirection: 'asc' },
    { key: 'total', labelKey: 'sort.x.total', expr: 't.total', initialDirection: 'desc' },
  ],
  defaultOrder: 'e.a',
  tieBreak: 'x.id',
}

const reqWith = (query: Record<string, unknown>) => ({ query }) as unknown as Request

describe('parseSort', () => {
  it('aceita só chave declarada com asc ou desc', () => {
    expect(parseSort('name:asc', SORTING)).toEqual({ key: 'name', direction: 'asc' })
    expect(parseSort('total:desc', SORTING)).toEqual({ key: 'total', direction: 'desc' })
  })

  it.each([
    [undefined], [''], ['name'], ['name:'], ['name:ASC'], ['name:down'], ['other:asc'], ['name:asc,total:desc'],
    ['name:asc; DROP TABLE x'], ['name:asc\n'], ['constructor:asc'], ['COALESCE(e.a, e.b):asc'],
    [['name:asc', 'total:desc']], [{ key: 'name' }],
  ])('%p cai na ordem padrão, sem erro', raw => {
    expect(parseSort(raw, SORTING)).toBeNull()
  })
})

describe('orderBySql', () => {
  it('a opção escolhida põe o vazio no fim nas duas direções e termina no desempate', () => {
    expect(orderBySql(SORTING, { key: 'total', direction: 'asc' })).toBe('(t.total) IS NULL, (t.total) ASC, x.id')
    expect(orderBySql(SORTING, { key: 'total', direction: 'desc' })).toBe('(t.total) IS NULL, (t.total) DESC, x.id')
  })

  it('sem escolha, ou com chave que a declaração não tem, é a ordem padrão com o desempate', () => {
    for (const applied of [undefined, null, { key: 'gone', direction: 'asc' as const }]) {
      expect(orderBySql(SORTING, applied)).toBe('e.a, x.id')
    }
  })
})

describe('parseListQuery e envelope', () => {
  it('a resposta traz a ordem aplicada e as opções, sem a expressão SQL', async () => {
    const query = await parseListQuery(reqWith({ sort: 'total:asc' }), undefined, undefined, SORTING)
    const body = pagedEnvelope(query, { rows: [{ id: 1 }], total: 1 })
    expect(body).toEqual({
      ok: true, data: [{ id: 1 }], page: 1, pageSize: 25, total: 1, sort: 'total:asc',
      sortOptions: [
        { key: 'name', labelKey: 'sort.x.name', initialDirection: 'asc' },
        { key: 'total', labelKey: 'sort.x.total', initialDirection: 'desc' },
      ],
    })
    expect(JSON.stringify(body)).not.toMatch(/COALESCE|t\.total|expr|tieBreak|defaultOrder/)
    expect(publicSortOptions(SORTING)).toEqual((body as any).sortOptions)
  })

  it('escolha inválida responde sort nulo e mantém as opções', async () => {
    const query = await parseListQuery(reqWith({ sort: 'gone:asc' }), undefined, undefined, SORTING)
    expect(pagedEnvelope(query, { rows: [], total: 0 })).toMatchObject({ sort: null, sortOptions: [{}, {}] })
  })

  it('lista que não declara ordenação ignora o sort e responde como antes', async () => {
    const query = await parseListQuery(reqWith({ sort: 'name:asc' }))
    expect(Object.keys(pagedEnvelope(query, { rows: [], total: 0 }))).toEqual(['ok', 'data', 'page', 'pageSize', 'total'])
  })
})

describe.each([
  { module: 'customers', route: listCustomersRoute, sorting: CUSTOMER_LIST_SORTING,
    before: 'e.nick_trade, c.id' },
  { module: 'orders', route: listOrdersRoute, sorting: ORDER_LIST_SORTING,
    // a ordem de antes (até s.id) + o resto da chave primária, que só decide empate
    before: "(o.status = 'A') DESC, s.number DESC, s.id DESC, s.terminal, s.tb_salesman_id" },
])('piloto $module', ({ module, route, sorting, before }) => {
  const mockQuery = pool.query as unknown as jest.Mock

  async function call(query: Record<string, string>) {
    mockQuery.mockReset().mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 0 }]])
    const json = jest.fn()
    await route({ query, institution: { schemaName: 'setes_x', institutionId: 7, userId: 9, role: 'user' } } as any,
      { json, status: jest.fn().mockReturnThis() } as any)
    const [page, count] = mockQuery.mock.calls.map(c => String(c[0]))
    return { body: json.mock.calls[0][0], count, orderBy: /ORDER BY ([\s\S]*?)\s+LIMIT \? OFFSET \?/.exec(page)?.[1] }
  }

  it('sem escolha, ou com escolha inválida, a ordem é a de antes', async () => {
    for (const query of [{}, { sort: '' }, { sort: 'gone:asc' }] as Record<string, string>[]) {
      const r = await call(query)
      expect(r.orderBy).toBe(before)
      expect(r.body).toMatchObject({ ok: true, sort: null, sortOptions: publicSortOptions(sorting) })
    }
  })

  it('cada opção, nas duas direções: o SQL aplica a mesma ordem que a resposta anuncia; o COUNT não ordena', async () => {
    for (const option of sorting.options) {
      for (const direction of ['asc', 'desc'] as const) {
        const r = await call({ sort: `${option.key}:${direction}` })
        expect(r.body.sort).toBe(`${option.key}:${direction}`)
        expect(r.orderBy).toBe(orderBySql(sorting, { key: option.key, direction }))
        expect(r.orderBy!.endsWith(`, ${sorting.tieBreak}`)).toBe(true)
        expect(r.count).not.toMatch(/ORDER BY/)
      }
    }
  })

  it('declaração: chaves únicas e legíveis pelo sort, rótulo do módulo, expressão sem parâmetro nem schema', () => {
    const keys = sorting.options.map(o => o.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const o of sorting.options) {
      expect(parseSort(`${o.key}:asc`, sorting)).not.toBeNull()
      expect(o.labelKey).toBe(`sort.${module}.${o.key}`)
      expect(o.expr).not.toMatch(/\?|setes_|`/)
    }
  })
})
