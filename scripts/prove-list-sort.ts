/**
 * PROVA da ordenação das listas (PAG.E3.P1, tarefa T4; PAG.E3.P2). SOMENTE LEITURA.
 *
 * Pela função de lista REAL do módulo — o SQL da página é interceptado e ganha, como colunas
 * a mais, a chave da linha, "o valor é vazio?" e a posição do valor segundo o BANCO (collation,
 * nunca a comparação do JavaScript) —, folheia TODAS as páginas da ordem padrão e de cada
 * opção, nas duas direções, e confere: nenhuma linha repetida, quantidade igual ao total,
 * valores na ordem pedida com o vazio no fim, folheado igual à consulta inteira, ordem padrão
 * igual à do ORDER BY de antes. Mede também a primeira página de cada opção.
 *
 *   npx tsx --require tsconfig-paths/register scripts/prove-list-sort.ts [lista ...]
 * PROVE_SCHEMA (setes_setes) · PROVE_INSTITUTION (1). Sai 1 se algo falhar. Lista com menos
 * de 2 linhas no ambiente sai como "sem dado" (nada provado), sem reprovar.
 */
import 'dotenv/config'
import pool from '../src/shared/db/connection'
import { AppliedSort, ListQuery, ListSorting, NO_CRITERIA, PagedRows, orderBySql } from '../src/shared/list'
import { CUSTOMER_LIST_SORTING, listCustomers } from '../src/modules/customers/customers.repository'
import { ORDER_LIST_SORTING, listOrders } from '../src/modules/orders/orders.repository'
import { BANK_ACCOUNT_LIST_SORTING, listBankAccounts } from '../src/modules/bank-accounts/bank-accounts.repository'
import { CHARGE_AGREEMENT_LIST_SORTING, listChargeAgreements } from '../src/modules/bank-charge-agreements/bank-charge-agreements.repository'
import { BANK_LIST_SORTING, listBanks } from '../src/modules/banks/banks.repository'
import { CARRIER_LIST_SORTING, listCarriers } from '../src/modules/carriers/carriers.repository'
import { CFOP_LIST_SORTING, listCfop } from '../src/modules/cfop/cfop.repository'
import { CITY_LIST_SORTING, listCities } from '../src/modules/cities/cities.repository'
import { COLLABORATOR_LIST_SORTING, listCollaborators } from '../src/modules/collaborators/collaborators.repository'
import { CONTRACT_LIST_SORTING, listContracts } from '../src/modules/contracts/contracts.repository'
import { COUNTRY_LIST_SORTING, listCountries } from '../src/modules/countries/countries.repository'
import { INSTITUTION_LIST_SORTING, listInstitutions } from '../src/modules/institutions/institutions.repository'
import { MERCHANDISE_LIST_SORTING, listMerchandise } from '../src/modules/merchandise/merchandise.repository'
import { MODULE_LIST_SORTING, listModules } from '../src/modules/modules/modules.repository'
import { PAYMENT_TYPE_LIST_SORTING, listLinked } from '../src/modules/payment-types/payment-types.repository'
import { PRICE_LIST_LIST_SORTING, listPriceLists } from '../src/modules/price-lists/price-lists.repository'
import { PROVIDER_LIST_SORTING, listProviders } from '../src/modules/providers/providers.repository'
import { SALESMAN_LIST_SORTING, listSalesmen } from '../src/modules/salesmen/salesmen.repository'
import { SERVICE_LIST_LIST_SORTING, listServiceList } from '../src/modules/service-list/service-list.repository'
import { SERVICE_TAX_RULE_LIST_SORTING, listServiceTaxRules } from '../src/modules/service-tax-rules/service-tax-rules.repository'
import { SERVICE_LIST_SORTING, listServices } from '../src/modules/services/services.repository'
import { SETTLEMENT_RULE_LIST_SORTING, listSettlementRules } from '../src/modules/settlement-rules/settlement-rules.repository'
import { STATE_LIST_SORTING, listStates } from '../src/modules/states/states.repository'
import { TAX_RULE_LIST_SORTING, listTaxRules } from '../src/modules/tax-rules/tax-rules.repository'
import { listVitrine, vitrineListSorting } from '../src/shared/interface-vitrine'

const SCHEMA = process.env.PROVE_SCHEMA ?? 'setes_setes'
const INST   = Number(process.env.PROVE_INSTITUTION ?? 1)
const SLOW_MS = 300
const MAX_PAGES = 20

interface Target {
  name:    string
  sorting: ListSorting
  /** chave completa da linha (com o estabelecimento, que é fixo) */
  rowKey:  string
  /** o ORDER BY de antes da ordenação (com o desempate, onde ele foi completado) */
  before:  string
  run:     (q: ListQuery) => Promise<PagedRows<unknown>>
}

const orders = (status: 'A' | 'F' | '', name: string): Target => ({
  name, sorting: ORDER_LIST_SORTING, rowKey: `CONCAT_WS(':', s.id, s.terminal, s.tb_salesman_id)`,
  before: `(o.status = 'A') DESC, s.number DESC, s.id DESC, s.terminal, s.tb_salesman_id`,
  run: q => listOrders(status, q, SCHEMA, INST),
})
const TARGETS: Target[] = [
  { name: 'customers', sorting: CUSTOMER_LIST_SORTING, rowKey: 'c.id', before: 'e.nick_trade, c.id',
    run: q => listCustomers(q, SCHEMA, INST, null) },
  orders('', 'orders (todos)'), orders('A', 'orders (abertos)'), orders('F', 'orders (faturados)'),
  { name: 'bank-accounts', sorting: BANK_ACCOUNT_LIST_SORTING, rowKey: 'a.id',
    before: 'b.description, a.agency, a.number, a.id',
    run: q => listBankAccounts(q, SCHEMA, INST) },
  { name: 'bank-charge-agreements', sorting: CHARGE_AGREEMENT_LIST_SORTING, rowKey: 'ag.id',
    before: 'ag.agreement, ag.id',
    run: q => listChargeAgreements(q, SCHEMA, INST) },
  { name: 'banks', sorting: BANK_LIST_SORTING, rowKey: 'id',
    before: 'number, id',
    run: q => listBanks(q) },
  { name: 'carriers', sorting: CARRIER_LIST_SORTING, rowKey: 'c.id',
    before: 'e.nick_trade, c.id',
    run: q => listCarriers(q, SCHEMA, INST) },
  { name: 'cfop', sorting: CFOP_LIST_SORTING, rowKey: 'c.id',
    before: 'c.id, c.id',
    run: q => listCfop(q) },
  { name: 'cities', sorting: CITY_LIST_SORTING, rowKey: 'c.id',
    before: 'c.name, c.id',
    run: q => listCities(q) },
  { name: 'collaborators', sorting: COLLABORATOR_LIST_SORTING, rowKey: 'c.id',
    before: 'e.nick_trade, c.id',
    run: q => listCollaborators(q, SCHEMA, INST) },
  { name: 'contracts', sorting: CONTRACT_LIST_SORTING, rowKey: 'c.id',
    before: 'customerName, c.id',
    run: q => listContracts(q, SCHEMA, INST) },
  { name: 'countries', sorting: COUNTRY_LIST_SORTING, rowKey: 'id',
    before: 'name, id',
    run: q => listCountries(q) },
  { name: 'institutions', sorting: INSTITUTION_LIST_SORTING, rowKey: 'i.id',
    before: 'e.nick_trade, i.id',
    run: q => listInstitutions(q) },
  { name: 'merchandise', sorting: MERCHANDISE_LIST_SORTING, rowKey: 'p.id',
    before: 'p.description, p.id',
    run: q => listMerchandise(q, SCHEMA, INST) },
  { name: 'modules', sorting: MODULE_LIST_SORTING, rowKey: 'm.id',
    before: 'COALESCE(m.position, 999999), m.id',
    run: q => listModules(SCHEMA, q) },
  { name: 'payment-types', sorting: PAYMENT_TYPE_LIST_SORTING, rowKey: 'pt.id',
    before: 'pt.description, pt.id',
    run: q => listLinked(q, SCHEMA, INST) },
  { name: 'price-lists', sorting: PRICE_LIST_LIST_SORTING, rowKey: 'l.id',
    before: 'l.description, l.id',
    run: q => listPriceLists(q, SCHEMA, INST) },
  { name: 'providers', sorting: PROVIDER_LIST_SORTING, rowKey: 'p.id',
    before: 'e.nick_trade, p.id',
    run: q => listProviders(q, SCHEMA, INST) },
  { name: 'salesmen', sorting: SALESMAN_LIST_SORTING, rowKey: 's.id',
    before: 'e.nick_trade, s.id',
    run: q => listSalesmen(q, SCHEMA, INST) },
  { name: 'service-list', sorting: SERVICE_LIST_LIST_SORTING, rowKey: 's.id',
    before: "CAST(SUBSTRING_INDEX(s.id, '.', 1) AS UNSIGNED), s.id",
    run: q => listServiceList(q) },
  { name: 'service-tax-rules', sorting: SERVICE_TAX_RULE_LIST_SORTING, rowKey: 'r.id',
    before: "c.name, CAST(SUBSTRING_INDEX(r.tb_service_list_id, '.', 1) AS UNSIGNED), r.tb_service_list_id, r.id",
    run: q => listServiceTaxRules(q, SCHEMA, INST) },
  { name: 'services', sorting: SERVICE_LIST_SORTING, rowKey: 'p.id',
    before: 'p.description, p.id',
    run: q => listServices(q, SCHEMA, INST) },
  { name: 'settlement-rules', sorting: SETTLEMENT_RULE_LIST_SORTING, rowKey: 'c.tb_payment_types_id',
    before: 'pt.description, c.tb_payment_types_id',
    run: q => listSettlementRules(q, SCHEMA, INST) },
  { name: 'states', sorting: STATE_LIST_SORTING, rowKey: 's.id',
    before: 's.name, s.id',
    run: q => listStates(q) },
  { name: 'tax-rules', sorting: TAX_RULE_LIST_SORTING, rowKey: 'r.id',
    before: 'r.ncm DESC, r.id',
    run: q => listTaxRules(SCHEMA, INST, q) },
  // interface-configs e interface-fields: a mesma consulta (peça interface-vitrine)
  { name: 'interface-vitrine', sorting: vitrineListSorting('interface-vitrine'), rowKey: 'i.id',
    before: 'i.description, i.id',
    run: q => listVitrine(q, SCHEMA, INST) },
]

const realQuery = pool.query.bind(pool) as (sql: string, params?: unknown[]) => Promise<any>
let page: { sql: string; params: unknown[] } | null = null
;(pool as any).query = (sql: string, params: unknown[] = []) => {
  if (/LIMIT \? OFFSET \?/.test(sql)) page = { sql, params }
  return realQuery(sql, params)
}

let failures = 0
function check(ok: boolean, label: string): void {
  if (!ok) { failures++; console.log(`  FALHA ${label}`) }
}

const queryOf = (pageSize: number, sort: AppliedSort | null): ListQuery =>
  ({ filter: '', page: 1, pageSize, offset: 0, criteria: NO_CRITERIA, sort })

interface ProofRow { k__: string | number; n__: number; r__: number }

/** O SQL da página como o módulo o montou, com as colunas da prova logo depois do SELECT. */
async function capture(t: Target, sort: AppliedSort | null) {
  page = null
  const { total } = await t.run(queryOf(1, sort))
  if (!page) throw new Error(`${t.name}: não achei o SQL da página`)
  const { sql, params } = page as { sql: string; params: unknown[] }
  const expr = sort ? t.sorting.options.find(o => o.key === sort.key)!.expr : t.rowKey
  const paged = sql.replace(/^\s*SELECT\s/, `SELECT ${t.rowKey} AS k__, (${expr}) IS NULL AS n__,
    DENSE_RANK() OVER (ORDER BY ${expr}) AS r__, `)
  if (paged === sql) throw new Error(`${t.name}: não achei o SELECT da página`)
  return { total, paged, params: params.slice(0, -2) }
}

async function walk(t: Target, sort: AppliedSort | null): Promise<number> {
  const { total, paged, params } = await capture(t, sort)
  if (total < 2) return total
  const label = sort ? `${sort.key}:${sort.direction}` : 'padrão'
  const size = Math.ceil(total / Math.min(MAX_PAGES, total))   // sempre duas páginas ou mais
  const rows: ProofRow[] = []
  for (let offset = 0; offset < total; offset += size) {
    const [part] = await realQuery(paged, [...params, size, offset])
    rows.push(...part)
  }
  const keys = rows.map(r => String(r.k__))
  check(keys.length === total, `${label}: ${keys.length} linhas folheadas para um total de ${total}`)
  check(new Set(keys).size === keys.length, `${label}: ${keys.length - new Set(keys).size} linha(s) repetida(s)`)

  // a sequência folheada é a da consulta inteira, de uma vez só, na ordem esperada
  const order = sort ? orderBySql(t.sorting, sort) : t.before
  const whole = `${paged.slice(0, paged.lastIndexOf('ORDER BY '))}ORDER BY ${order}`
  const [all] = await realQuery(whole, params)
  check(all.length === total && all.every((r: ProofRow, i: number) => String(r.k__) === keys[i]),
    `${label}: folheado difere da consulta inteira`)

  if (sort) {
    const bad = rows.filter((r, i) => {
      if (i === 0) return false
      const prev = rows[i - 1]
      if (prev.n__ || r.n__) return prev.n__ > r.n__
      return sort.direction === 'asc' ? prev.r__ > r.r__ : prev.r__ < r.r__
    }).length
    check(bad === 0, `${label}: ${bad} vizinho(s) fora de ordem`)
  }
  return total
}

async function firstPageMs(t: Target, sort: AppliedSort | null): Promise<number> {
  const times: number[] = []
  for (let i = 0; i < 5; i++) {
    const start = process.hrtime.bigint()
    await t.run(queryOf(25, sort))
    times.push(Number(process.hrtime.bigint() - start) / 1e6)
  }
  return times.sort((a, b) => a - b)[2]
}

async function main(): Promise<void> {
  const only = process.argv.slice(2)
  const targets = TARGETS.filter(t => !only.length || only.some(o => t.name.startsWith(o)))
  if (!targets.length) throw new Error(`lista desconhecida: ${only.join(', ')}`)
  const [[v]] = await realQuery('SELECT VERSION() AS v')
  console.log(`banco ${v.v} · schema ${SCHEMA} · estabelecimento ${INST}`)
  const empty: string[] = []
  for (const t of targets) {
    const base = await firstPageMs(t, null)
    const total = await walk(t, null)
    const times: string[] = []
    for (const o of t.sorting.options) {
      for (const direction of ['asc', 'desc'] as const) {
        const sort = { key: o.key, direction }
        await walk(t, sort)
        const ms = await firstPageMs(t, sort)
        check(ms <= SLOW_MS || ms <= base * 2, `${t.name} ${o.key}:${direction}: ${ms.toFixed(0)} ms, lento demais`)
        times.push(`${o.key}:${direction} ${ms.toFixed(0)}`)
      }
    }
    if (total < 2) empty.push(`${t.name} (${total})`)
    console.log(`${t.name}: ${total} linha(s)${total < 2 ? ' — SEM DADO' : ''} · padrão ${base.toFixed(0)} ms · ${times.join(' · ')}`)
  }
  if (empty.length) console.log(`\nSem dado para provar a ordem: ${empty.join(', ')}`)
  console.log(`\n${failures ? `REPROVADO: ${failures} falha(s)` : 'APROVADO'}`)
}

main()
  .catch(err => { failures++; console.error('ERRO:', err?.message ?? err) })
  .finally(async () => { await pool.end().catch(() => undefined); process.exit(failures ? 1 : 0) })
