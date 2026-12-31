/// <reference types="jest" />
// A ordenação nas listas de cadastro (SETES-APP#54 e #55; PAG.E3.P2) e a CERCA: lista paginada
// nova nasce declarando por que campos ordena.
import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import pool from '../shared/db/connection'
import { ListSorting, orderBySql, parseSort, publicSortOptions } from '../shared/list'
import * as bankAccounts from '../modules/bank-accounts/bank-accounts.controller'
import * as chargeAgreements from '../modules/bank-charge-agreements/bank-charge-agreements.controller'
import * as banks from '../modules/banks/banks.controller'
import * as carriers from '../modules/carriers/carriers.controller'
import * as cfop from '../modules/cfop/cfop.controller'
import * as cities from '../modules/cities/cities.controller'
import * as collaborators from '../modules/collaborators/collaborators.controller'
import * as contracts from '../modules/contracts/contracts.controller'
import * as countries from '../modules/countries/countries.controller'
import * as institutions from '../modules/institutions/institutions.controller'
import * as interfaceConfigs from '../modules/interface-configs/interface-configs.controller'
import * as interfaceFields from '../modules/interface-fields/interface-fields.controller'
import * as merchandise from '../modules/merchandise/merchandise.controller'
import * as modules from '../modules/modules/modules.controller'
import * as paymentTypes from '../modules/payment-types/payment-types.controller'
import * as priceLists from '../modules/price-lists/price-lists.controller'
import * as providers from '../modules/providers/providers.controller'
import * as salesmen from '../modules/salesmen/salesmen.controller'
import * as serviceList from '../modules/service-list/service-list.controller'
import * as serviceTaxRules from '../modules/service-tax-rules/service-tax-rules.controller'
import * as services from '../modules/services/services.controller'
import * as settlementRules from '../modules/settlement-rules/settlement-rules.controller'
import * as states from '../modules/states/states.controller'
import * as taxRules from '../modules/tax-rules/tax-rules.controller'
import { BANK_ACCOUNT_LIST_SORTING } from '../modules/bank-accounts/bank-accounts.repository'
import { CHARGE_AGREEMENT_LIST_SORTING } from '../modules/bank-charge-agreements/bank-charge-agreements.repository'
import { BANK_LIST_SORTING } from '../modules/banks/banks.repository'
import { CARRIER_LIST_SORTING } from '../modules/carriers/carriers.repository'
import { CFOP_LIST_SORTING } from '../modules/cfop/cfop.repository'
import { CITY_LIST_SORTING } from '../modules/cities/cities.repository'
import { COLLABORATOR_LIST_SORTING } from '../modules/collaborators/collaborators.repository'
import { CONTRACT_LIST_SORTING } from '../modules/contracts/contracts.repository'
import { COUNTRY_LIST_SORTING } from '../modules/countries/countries.repository'
import { INSTITUTION_LIST_SORTING } from '../modules/institutions/institutions.repository'
import { INTERFACE_CONFIG_LIST_SORTING } from '../modules/interface-configs/interface-configs.service'
import { INTERFACE_FIELD_LIST_SORTING } from '../modules/interface-fields/interface-fields.service'
import { MERCHANDISE_LIST_SORTING } from '../modules/merchandise/merchandise.repository'
import { MODULE_LIST_SORTING } from '../modules/modules/modules.repository'
import { PAYMENT_TYPE_LIST_SORTING } from '../modules/payment-types/payment-types.repository'
import { PRICE_LIST_LIST_SORTING } from '../modules/price-lists/price-lists.repository'
import { PROVIDER_LIST_SORTING } from '../modules/providers/providers.repository'
import { SALESMAN_LIST_SORTING } from '../modules/salesmen/salesmen.repository'
import { SERVICE_LIST_LIST_SORTING } from '../modules/service-list/service-list.repository'
import { SERVICE_TAX_RULE_LIST_SORTING } from '../modules/service-tax-rules/service-tax-rules.repository'
import { SERVICE_LIST_SORTING } from '../modules/services/services.repository'
import { SETTLEMENT_RULE_LIST_SORTING } from '../modules/settlement-rules/settlement-rules.repository'
import { STATE_LIST_SORTING } from '../modules/states/states.repository'
import { TAX_RULE_LIST_SORTING } from '../modules/tax-rules/tax-rules.repository'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/interface-config', () => ({
  ...jest.requireActual('../shared/interface-config'), getConfigContent: jest.fn().mockResolvedValue(null),
}))

type Route = (req: any, res: any) => Promise<void>
/** [lista, rota, declaração, o ORDER BY de antes do passo — escrito por extenso de propósito] */
const LISTS: [string, Route, ListSorting, string][] = [
  ['bank-accounts', bankAccounts.list, BANK_ACCOUNT_LIST_SORTING, 'b.description, a.agency, a.number, a.id'],
  ['bank-charge-agreements', chargeAgreements.list, CHARGE_AGREEMENT_LIST_SORTING, 'ag.agreement, ag.id'],
  ['banks', banks.list, BANK_LIST_SORTING, 'number, id'],
  ['carriers', carriers.list, CARRIER_LIST_SORTING, 'e.nick_trade, c.id'],
  // antes era só `c.id`, que já é a chave: o desempate repete a coluna, a ordem é a mesma
  ['cfop', cfop.list, CFOP_LIST_SORTING, 'c.id, c.id'],
  ['cities', cities.list, CITY_LIST_SORTING, 'c.name, c.id'],
  ['collaborators', collaborators.list, COLLABORATOR_LIST_SORTING, 'e.nick_trade, c.id'],
  ['contracts', contracts.list, CONTRACT_LIST_SORTING, 'customerName, c.id'],
  ['countries', countries.list, COUNTRY_LIST_SORTING, 'name, id'],
  ['institutions', institutions.list, INSTITUTION_LIST_SORTING, 'e.nick_trade, i.id'],
  ['interface-configs', interfaceConfigs.list, INTERFACE_CONFIG_LIST_SORTING, 'i.description, i.id'],
  ['interface-fields', interfaceFields.list, INTERFACE_FIELD_LIST_SORTING, 'i.description, i.id'],
  ['merchandise', merchandise.list, MERCHANDISE_LIST_SORTING, 'p.description, p.id'],
  ['modules', modules.list, MODULE_LIST_SORTING, 'COALESCE(m.position, 999999), m.id'],
  ['payment-types', paymentTypes.list, PAYMENT_TYPE_LIST_SORTING, 'pt.description, pt.id'],
  ['price-lists', priceLists.list, PRICE_LIST_LIST_SORTING, 'l.description, l.id'],
  ['providers', providers.list, PROVIDER_LIST_SORTING, 'e.nick_trade, p.id'],
  ['salesmen', salesmen.list, SALESMAN_LIST_SORTING, 'e.nick_trade, s.id'],
  ['service-list', serviceList.list, SERVICE_LIST_LIST_SORTING,
    "CAST(SUBSTRING_INDEX(s.id, '.', 1) AS UNSIGNED), s.id"],
  ['service-tax-rules', serviceTaxRules.list, SERVICE_TAX_RULE_LIST_SORTING,
    "c.name, CAST(SUBSTRING_INDEX(r.tb_service_list_id, '.', 1) AS UNSIGNED), r.tb_service_list_id, r.id"],
  ['services', services.list, SERVICE_LIST_SORTING, 'p.description, p.id'],
  ['settlement-rules', settlementRules.list, SETTLEMENT_RULE_LIST_SORTING, 'pt.description, c.tb_payment_types_id'],
  ['states', states.list, STATE_LIST_SORTING, 's.name, s.id'],
  ['tax-rules', taxRules.list, TAX_RULE_LIST_SORTING, 'r.ncm DESC, r.id'],
]

const mockQuery = pool.query as unknown as jest.Mock

async function call(route: Route, query: Record<string, string>) {
  mockQuery.mockReset().mockImplementation(async (sql: string) =>
    /^\s*SELECT COUNT\(\*\) AS total/.test(sql) ? [[{ total: 0 }]] : [[]])
  const json = jest.fn()
  await route(
    { query, params: {}, institution: { schemaName: 'setes_x', institutionId: 7, userId: 9, role: 'admin' } },
    { json, status: jest.fn().mockReturnThis() })
  const pages = mockQuery.mock.calls.map(c => String(c[0])).filter(sql => /LIMIT \? OFFSET \?/.test(sql))
  expect(pages).toHaveLength(1)
  // o ÚLTIMO ORDER BY: algumas listas têm outro dentro do SELECT (GROUP_CONCAT)
  const tail = pages[0].slice(pages[0].lastIndexOf('ORDER BY ') + 'ORDER BY '.length)
  return { body: json.mock.calls[0][0], orderBy: tail.replace(/\s+LIMIT \? OFFSET \?[\s\S]*$/, '') }
}

describe.each(LISTS)('%s', (moduleKey, route, sorting, before) => {
  it('sem escolha, ou com escolha inválida, a ordem é a de antes', async () => {
    for (const query of [{}, { sort: 'gone:asc' }] as Record<string, string>[]) {
      const r = await call(route, query)
      expect(r.orderBy).toBe(before)
      expect(r.body).toMatchObject({ ok: true, sort: null, sortOptions: publicSortOptions(sorting) })
    }
  })

  it('cada opção, nas duas direções: o SQL aplica a ordem que a resposta anuncia', async () => {
    for (const { key } of sorting.options) {
      for (const direction of ['asc', 'desc'] as const) {
        const r = await call(route, { sort: `${key}:${direction}` })
        expect(r.body.sort).toBe(`${key}:${direction}`)
        expect(r.orderBy).toBe(orderBySql(sorting, { key, direction }))
      }
    }
  })

  it('declaração: chaves únicas, rótulo da lista, expressão sem parâmetro nem schema', () => {
    const keys = sorting.options.map(o => o.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const o of sorting.options) {
      expect(parseSort(`${o.key}:asc`, sorting)).not.toBeNull()
      expect(o.labelKey).toBe(`sort.${moduleKey}.${o.key}`)
      expect(o.expr).not.toMatch(/\?|setes_|`|\$\{/)
    }
  })
})

// ---------------------------------------------------------------------
// A cerca
// ---------------------------------------------------------------------

/** Listas paginadas que ainda NÃO ordenam: quantas chamadas do módulo e por quê. */
const EXCEPTIONS: Record<string, { calls: number; reason: string }> = {
  'service-orders':         { calls: 1, reason: 'lista de processo — setes-api:PAG.E3.P3' },
  'order-returns':          { calls: 1, reason: 'lista de processo — setes-api:PAG.E3.P3' },
  'bank-slips':             { calls: 1, reason: 'lista de processo — setes-api:PAG.E3.P3' },
  'checks':                 { calls: 1, reason: 'lista de processo — setes-api:PAG.E3.P3' },
  'settlements':            { calls: 2, reason: 'títulos e baixados, listas de processo — setes-api:PAG.E3.P3' },
  'users':                  { calls: 1, reason: 'o app lê da auth-api — auth-api:AUTH.E6.P1' },
  'privileges':             { calls: 1, reason: 'o app lê da auth-api — auth-api:AUTH.E6.P1' },
  'interfaces':             { calls: 1, reason: 'o app lê da auth-api — auth-api:AUTH.E6.P1' },
  'institution-interfaces': { calls: 1, reason: 'o app lê da auth-api — auth-api:AUTH.E6.P1' },
  'state-tax-rates':        { calls: 2, reason: 'sem tela no app; ordena quando a tela nascer (SETES-APP#55)' },
  'taxes-ibscbs':           { calls: 1, reason: 'sem tela no app; ordena quando a tela nascer (SETES-APP#55)' },
}
/** Provadas no list-sort.test.ts (os pilotos do PAG.E3.P1). */
const PILOTS = ['customers', 'orders']

interface ListCall { moduleKey: string; declares: boolean }

/** Chamadas do parseListQuery num fonte, pela árvore de sintaxe (a chamada pode ocupar várias linhas). */
function listCalls(source: string): ListCall[] {
  const calls: ListCall[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /(^|\.)parseListQuery$/.test(node.expression.getText())) {
      const key = node.arguments[1]
      const sorting = node.arguments[3]
      calls.push({
        moduleKey: key && ts.isStringLiteral(key) ? key.text : '(sem chave)',
        declares: !!sorting && sorting.getText() !== 'undefined',
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true))
  return calls
}

/** O que está errado: lista sem declaração e sem exceção, declaração sem prova, exceção que sobra. */
function fenceErrors(calls: ListCall[], proven: string[]): string[] {
  const errors: string[] = []
  const silent: Record<string, number> = {}
  for (const c of calls) {
    if (!c.declares) silent[c.moduleKey] = (silent[c.moduleKey] ?? 0) + 1
    else if (!proven.includes(c.moduleKey)) errors.push(`${c.moduleKey}: declara a ordenação mas não está em LISTS`)
  }
  for (const key of new Set([...Object.keys(silent), ...Object.keys(EXCEPTIONS)])) {
    const found = silent[key] ?? 0
    const allowed = EXCEPTIONS[key]?.calls ?? 0
    if (found > allowed) errors.push(`${key}: lista paginada sem declarar a ordenação (4º argumento do parseListQuery)`)
    if (found < allowed) errors.push(`${key}: exceção sobrando — a lista já ordena ou não existe mais`)
  }
  return errors
}

describe('cerca — lista paginada nova nasce declarando a ordenação (SETES-APP#55)', () => {
  const src = path.join(__dirname, '..')
  const files = (fs.readdirSync(src, { recursive: true }) as string[])
    .filter(f => f.endsWith('.ts') && !/__tests__|shared[\\/]list[\\/]/.test(f))
  const calls = files.flatMap(f => listCalls(fs.readFileSync(path.join(src, f), 'utf8')))
  const proven = [...LISTS.map(l => l[0]), ...PILOTS]

  it('toda lista paginada declara, e está provada, ou é exceção com motivo', () => {
    expect(calls.length).toBeGreaterThan(30)
    expect(fenceErrors(calls, proven)).toEqual([])
    expect(calls.filter(c => c.declares).map(c => c.moduleKey).sort()).toEqual([...proven].sort())
  })

  it('a cerca reprova a lista nova sem declaração, a que não foi provada e a exceção que sobra', () => {
    const silent = listCalls(`async function f() { await parseListQuery(\n req, 'brand-new',\n CRITERIA) }`)
    expect(fenceErrors([...calls, ...silent], proven)).toEqual([expect.stringMatching(/^brand-new: lista paginada sem/)])
    const third = listCalls(`parseListQuery(req, 'settlements', X, undefined)`)
    expect(fenceErrors([...calls, ...third], proven)).toEqual([expect.stringMatching(/^settlements: lista paginada sem/)])
    const unproven = listCalls(`parseListQuery(req, 'brand-new', X, NEW_LIST_SORTING)`)
    expect(fenceErrors([...calls, ...unproven], proven)).toEqual([expect.stringMatching(/^brand-new: declara/)])
    expect(fenceErrors(calls.filter(c => c.moduleKey !== 'checks'), proven))
      .toEqual([expect.stringMatching(/^checks: exceção sobrando/)])
  })
})
