/// <reference types="jest" />
// Ordenação das listas escolhida pelo usuário (SETES-APP#52 a #55; PAG.E3.P1).
import { Request } from 'express'
import {
  ListSorting, orderBySql, pagedEnvelope, parseListQuery, parseSort, publicSortOptions,
} from '../shared/list'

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
