/**
 * PROVA do nome nos títulos, nas baixas (PAG.E3.P4, PM-78) e nos títulos a pagar com cheque (FIN.E5.P6,
 * PM-79), em toda origem. SOMENTE LEITURA.
 *
 * Pelas funções REAIS do módulo, lista inteira de uma vez, confere: o total é o da contagem sem as
 * junções de entidade; nenhuma linha se repete; nenhum título nem baixa sai sem nome; o nome é o de
 * antes onde já havia nome; filtro, critérios, ordenação e lookup alcançam os títulos que só a
 * origem nova identifica. Nos títulos a pagar com cheque: os mesmos títulos de antes, todos com nome, e a
 * entidade que o pagamento gravaria é a da lista (o pagamento em si não roda: grava).
 *
 *   npx tsx --require tsconfig-paths/register scripts/prove-bill-entity.ts
 * PROVE_SCHEMA (setes_setes) · PROVE_INSTITUTION (1). Sai 1 se algo falhar.
 */
import 'dotenv/config'
import pool from '../src/shared/db/connection'
import { ListQuery, NO_CRITERIA, compileCriteria } from '../src/shared/list'
import {
  BILL_SEARCH_CRITERIA, listBillEntityLookup, listBills, listSettled,
} from '../src/modules/settlements/settlements.repository'
import { listOpenPayables } from '../src/modules/checks/checks.repository'
import { OPEN_BALANCE_SQL, getTitleEntityIdTx } from '../src/shared/financial-settlement'

const S = process.env.PROVE_SCHEMA ?? 'setes_setes'
const INST = Number(process.env.PROVE_INSTITUTION ?? 1)
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'OK   ' : 'FALHA'} ${label}${detail ? ` — ${detail}` : ''}`)
}
const all = (extra: Partial<ListQuery> = {}): ListQuery =>
  ({ filter: '', page: 1, pageSize: 1000000, offset: 0, criteria: NO_CRITERIA, ...extra })
const select = async (sql: string, params: unknown[]) => (await pool.query<any[]>(sql, params))[0] as any[]

/** O nome como saía antes: só ordem de serviço e ordem financeira. */
const oldNames = async (from: string, key: string) => new Map((await select(
  `SELECT ${key} AS k, COALESCE(e.nick_trade, e.name_company) AS n
     FROM \`${S}\`.${from} f
     LEFT JOIN \`${S}\`.tb_order_service osv
        ON osv.id = f.tb_order_id AND osv.tb_institution_id = f.tb_institution_id AND osv.terminal = f.terminal
     LEFT JOIN \`${S}\`.tb_order_financial ofn
        ON ofn.id = f.tb_order_id AND ofn.tb_institution_id = f.tb_institution_id AND ofn.terminal = f.terminal
     LEFT JOIN setes_central.tb_entity e ON e.id = COALESCE(osv.tb_customer_id, ofn.tb_entity_id)
    WHERE f.tb_institution_id = ? AND f.deleted = 'N' AND f.terminal = 0`, [INST])).map(r => [r.k, r.n]))

function checkRows(label: string, rows: any[], total: number, expected: number, key: (r: any) => string, old: Map<any, any>) {
  check(`${label}: total igual ao da contagem sem a entidade`, total === expected && rows.length === expected,
    `${total} × ${expected}`)
  check(`${label}: nenhuma linha repetida`, new Set(rows.map(key)).size === rows.length)
  const unnamed = rows.filter(r => !String(r.entityName ?? '').trim())
  const before = rows.filter(r => !old.get(key(r)))
  check(`${label}: nenhuma linha sem nome`, unnamed.length === 0, `${unnamed.length}; antes ${before.length}`)
  const changed = rows.filter(r => old.get(key(r)) && old.get(key(r)) !== r.entityName)
  check(`${label}: o nome que já saía não mudou`, changed.length === 0, `${rows.length - before.length} conferidos`)
  return before
}

async function main() {
  console.log(`schema ${S} · estabelecimento ${INST}`)
  const bills = await listBills('', '', all(), S, INST)
  const [bc] = await select(`SELECT COUNT(*) AS n FROM \`${S}\`.tb_financial f
     INNER JOIN \`${S}\`.tb_financial_bills b ON b.tb_institution_id = f.tb_institution_id AND b.tb_order_id = f.tb_order_id
        AND b.terminal = f.terminal AND b.parcel = f.parcel AND b.deleted = 'N'
     WHERE f.tb_institution_id = ? AND f.deleted = 'N'`, [INST])
  const fixed: any[] = checkRows('títulos', bills.rows, bills.total, Number(bc.n), r => `${r.orderId}:${r.parcel}`,
    await oldNames('tb_financial', `CONCAT_WS(':', f.tb_order_id, f.parcel)`))

  const settled = await listSettled(all(), S, INST)
  const [sc] = await select(`SELECT COUNT(*) AS n FROM \`${S}\`.tb_financial_payment p
     INNER JOIN \`${S}\`.tb_financial f ON f.tb_institution_id = p.tb_institution_id AND f.tb_order_id = p.tb_order_id
        AND f.terminal = p.terminal AND f.parcel = p.parcel
     WHERE p.tb_institution_id = ? AND p.deleted = 'N'`, [INST])
  checkRows('baixas', settled.rows, settled.total, Number(sc.n), r => `${r.orderId}:${r.parcel}:${r.event}`,
    await oldNames('tb_financial_payment', `CONCAT_WS(':', f.tb_order_id, f.parcel, f.event)`))

  // de cada origem que não saía antes, um título: é alcançado pelo nome?
  const branchOf = async (orderId: number) => {
    for (const t of ['tb_order_sale', 'tb_order_stock_adjust', 'tb_order_purchase']) {
      const [r] = await select(`SELECT 1 AS x FROM \`${S}\`.${t} WHERE id = ? AND tb_institution_id = ? AND terminal = 0 LIMIT 1`, [orderId, INST])
      if (r) return t
    }
    return 'nenhuma'
  }
  const samples = new Map<string, any>()
  const perBranch = new Map<string, number>()
  const seen = new Map<number, string>()
  for (const r of fixed) {
    const branch = seen.get(r.orderId) ?? await branchOf(r.orderId)
    seen.set(r.orderId, branch)
    perBranch.set(branch, (perBranch.get(branch) ?? 0) + 1)
    if (!samples.has(branch)) samples.set(branch, r)
  }
  console.log(`  títulos que passam a ter nome, por origem: ${[...perBranch].map(([b, n]) => `${b} ${n}`).join(', ') || 'nenhum'}`)
  const has = (rows: any[], r: any) => rows.some(x => x.orderId === r.orderId && x.parcel === r.parcel)
  for (const [branch, r] of samples) {
    const name = r.entityName as string
    const criterion = (o: object) => all({ criteria: compileCriteria(JSON.stringify(o), BILL_SEARCH_CRITERIA) })
    const filtered = await listBills('', '', all({ filter: name }), S, INST)
    check(`${branch}: o filtro pelo nome alcança o título`, has(filtered.rows, r) && filtered.total === filtered.rows.length)
    check(`${branch}: o critério por nome alcança o título`, has((await listBills('', '', criterion({ entityName: name }), S, INST)).rows, r))
    const options = (await listBillEntityLookup(name, S, INST)).filter(o => o.name === name)
    check(`${branch}: o lookup oferece a entidade`, options.length > 0)
    const byEntity = await Promise.all(options.map(o => listBills('', '', criterion({ entity: o.id }), S, INST)))
    check(`${branch}: o critério por entidade alcança o título`, byEntity.some(l => has(l.rows, r)))
  }
  const sorted = await listBills('', '', all({ sort: { key: 'entityName', direction: 'asc' } }), S, INST)
  check('ordenação por nome: a mesma lista, inteira', sorted.total === bills.total
    && new Set(sorted.rows.map(r => `${r.orderId}:${r.parcel}`)).size === bills.rows.length)

  // títulos a pagar com cheque (FIN.E5.P6) — a consulta de antes, só pela ordem financeira
  const payables = await listOpenPayables('', S, INST)
  const before = await select(
    `SELECT f.tb_order_id AS orderId, f.parcel, COALESCE(e.nick_trade, e.name_company) AS entityName,
            DATE_FORMAT(f.dt_expiration, '%Y-%m-%d') AS dtExpiration, ${OPEN_BALANCE_SQL(S, 'f')} AS balance
       FROM \`${S}\`.tb_financial f
       INNER JOIN \`${S}\`.tb_financial_bills fb ON fb.tb_institution_id = f.tb_institution_id AND fb.tb_order_id = f.tb_order_id
          AND fb.terminal = f.terminal AND fb.parcel = f.parcel AND fb.deleted = 'N'
       LEFT JOIN \`${S}\`.tb_order_financial ofn
          ON ofn.id = f.tb_order_id AND ofn.tb_institution_id = f.tb_institution_id AND ofn.terminal = f.terminal
       LEFT JOIN setes_central.tb_entity e ON e.id = ofn.tb_entity_id
      WHERE f.tb_institution_id = ? AND f.terminal = 0 AND f.deleted = 'N' AND fb.operation = 'D'
     HAVING balance > 0 ORDER BY dtExpiration, orderId, parcel LIMIT 100`, [INST])
  const line = (r: any) => `${r.orderId}:${r.parcel}:${r.balance}`
  check('a pagar com cheque: os mesmos títulos, saldos e ordem', payables.map(line).join() === before.map(line).join(),
    `${payables.length} × ${before.length}`)
  check('a pagar com cheque: nenhum sem nome', payables.every(r => String(r.entityName ?? '').trim()),
    `${payables.filter(r => !r.entityName).length}; antes ${before.filter(r => !r.entityName).length}`)
  check('a pagar com cheque: o nome que já saía não mudou', before.every((r, i) => !r.entityName || r.entityName === payables[i]?.entityName))
  let sameEntity = 0
  for (const r of payables) {
    const id = await getTitleEntityIdTx(pool as any, S, INST, r.orderId, r.parcel)
    const [e] = await select('SELECT COALESCE(nick_trade, name_company) AS n FROM setes_central.tb_entity WHERE id = ?', [id])
    if (e?.n && e.n === r.entityName) sameEntity++
  }
  check('a pagar com cheque: o favorecido que o pagamento gravaria é o da lista', sameEntity === payables.length, `${sameEntity} conferidos`)
  const found = payables.filter((_, i) => !before[i]?.entityName)[0]
  if (found) check('a pagar com cheque: o filtro pelo nome alcança o que não saía',
    (await listOpenPayables(String(found.entityName), S, INST)).some(r => line(r) === line(found)))

  console.log(`\n${failures ? 'REPROVADO' : 'APROVADO'}: ${failures} falha(s)`)
  await pool.end()
  process.exit(failures ? 1 : 0)
}

main().catch(async err => { console.error('ERRO:', err?.message ?? err); await pool.end().catch(() => undefined); process.exit(1) })
