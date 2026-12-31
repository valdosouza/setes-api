/**
 * PROVA da ordenação das listas (PAG.E3.P1, tarefa T4). SOMENTE LEITURA.
 *
 * Pela função de lista REAL do módulo (o SQL da página é interceptado só para trazer
 * junto a chave completa da linha e o valor ordenado), folheia TODAS as páginas da ordem
 * padrão e de cada opção, nas duas direções, e confere: nenhuma linha repetida, quantidade
 * igual ao total, valores na ordem pedida com o vazio no fim, ordem padrão igual à do
 * ORDER BY de antes. A comparação de texto é do banco (collation), nunca do JavaScript.
 * Mede também a primeira página de cada opção.
 *
 *   npx tsx --require tsconfig-paths/register scripts/prove-list-sort.ts
 * PROVE_SCHEMA (setes_setes) · PROVE_INSTITUTION (1). Sai 1 se algo falhar.
 */
import 'dotenv/config'
import pool from '../src/shared/db/connection'
import { AppliedSort, ListQuery, ListSorting, NO_CRITERIA, PagedRows, orderBySql } from '../src/shared/list'
import { CUSTOMER_LIST_SORTING, listCustomers } from '../src/modules/customers/customers.repository'
import { ORDER_LIST_SORTING, listOrders } from '../src/modules/orders/orders.repository'

const SCHEMA = process.env.PROVE_SCHEMA ?? 'setes_setes'
const INST   = Number(process.env.PROVE_INSTITUTION ?? 1)
const SLOW_MS = 300

interface Target {
  name:    string
  sorting: ListSorting
  /** chave completa da linha (com o estabelecimento, que é fixo) */
  rowKey:  string
  /** o ORDER BY de antes do passo (com o desempate, onde ele foi completado) */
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

const queryOf = (pageNumber: number, pageSize: number, sort: AppliedSort | null): ListQuery =>
  ({ filter: '', page: pageNumber, pageSize, offset: (pageNumber - 1) * pageSize, criteria: NO_CRITERIA, sort })

/** O SQL da página como o módulo o montou, com a chave da linha no lugar das colunas. */
async function capture(t: Target, sort: AppliedSort | null) {
  page = null
  const { total } = await t.run(queryOf(1, 25, sort))
  if (!page) throw new Error(`${t.name}: não achei o SQL da página`)
  const { sql, params } = page as { sql: string; params: unknown[] }
  // o FROM da query base é o único no começo de linha sem parêntese antes
  const from = sql.search(/^\s*FROM /m)
  if (from < 0) throw new Error(`${t.name}: não achei o FROM da query base`)
  return { total, tail: sql.slice(from), params: params.slice(0, -2) }
}

async function walk(t: Target, sort: AppliedSort | null): Promise<string[]> {
  const { total, tail, params } = await capture(t, sort)
  const size = Math.max(10, Math.ceil(total / 40))   // no máximo 40 páginas por opção
  const keys: string[] = []
  for (let offset = 0; offset < total; offset += size) {
    const [rows] = await realQuery(`SELECT ${t.rowKey} AS k ${tail}`, [...params, size, offset])
    keys.push(...rows.map((r: any) => String(r.k)))
  }
  const label = sort ? `${sort.key}:${sort.direction}` : 'padrão'
  check(total > size, `${label}: só ${total} linha(s), menos de duas páginas — prova insuficiente`)
  check(keys.length === total, `${label}: ${keys.length} linhas folheadas para um total de ${total}`)
  check(new Set(keys).size === keys.length, `${label}: ${keys.length - new Set(keys).size} linha(s) repetida(s)`)

  // a sequência folheada é a da consulta inteira, de uma vez só
  const order = sort ? orderBySql(t.sorting, sort) : t.before
  const whole = tail.replace(/ORDER BY[\s\S]*$/, '')
  const [all] = await realQuery(`SELECT ${t.rowKey} AS k ${whole} ORDER BY ${order}`, params)
  check(all.every((r: any, i: number) => String(r.k) === keys[i]), `${label}: folheado difere da consulta inteira`)

  if (sort) {
    const expr = t.sorting.options.find(o => o.key === sort.key)!.expr
    const cmp = sort.direction === 'asc' ? '<' : '>'
    // vizinhos fora de ordem, comparados pelo próprio banco
    const [[bad]] = await realQuery(
      `SELECT COUNT(*) AS n FROM (
         SELECT v, LAG(v) OVER (ORDER BY rn) AS prev, rn FROM (
           SELECT (${expr}) AS v, ROW_NUMBER() OVER (ORDER BY ${order}) AS rn ${whole}) a) b
        WHERE rn > 1 AND ((prev IS NULL AND v IS NOT NULL) OR v ${cmp} prev)`, params)
    check(Number(bad.n) === 0, `${label}: ${bad.n} vizinho(s) fora de ordem`)
  }
  return keys
}

async function firstPageMs(t: Target, sort: AppliedSort | null): Promise<number> {
  const times: number[] = []
  for (let i = 0; i < 5; i++) {
    const start = process.hrtime.bigint()
    await t.run(queryOf(1, 25, sort))
    times.push(Number(process.hrtime.bigint() - start) / 1e6)
  }
  return times.sort((a, b) => a - b)[2]
}

async function main(): Promise<void> {
  const [[v]] = await realQuery('SELECT VERSION() AS v')
  console.log(`banco ${v.v} · schema ${SCHEMA} · estabelecimento ${INST}`)
  for (const t of TARGETS) {
    const base = await firstPageMs(t, null)
    const total = (await walk(t, null)).length
    console.log(`\n=== ${t.name}: ${total} linhas · padrão ${base.toFixed(0)} ms`)
    for (const o of t.sorting.options) {
      for (const direction of ['asc', 'desc'] as const) {
        const sort = { key: o.key, direction }
        await walk(t, sort)
        const ms = await firstPageMs(t, sort)
        check(ms <= SLOW_MS || ms <= base * 2, `${o.key}:${direction}: ${ms.toFixed(0)} ms, lento demais`)
        console.log(`  ${`${o.key}:${direction}`.padEnd(20)} ${ms.toFixed(0).padStart(5)} ms`)
      }
    }
  }
  console.log(`\n${failures ? `REPROVADO: ${failures} falha(s)` : 'APROVADO'}`)
}

main()
  .catch(err => { failures++; console.error('ERRO:', err?.message ?? err) })
  .finally(async () => { await pool.end().catch(() => undefined); process.exit(failures ? 1 : 0) })
