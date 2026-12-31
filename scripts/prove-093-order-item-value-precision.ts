/**
 * PROVA do passo setes-api:NFE.E3.P1 (PM-69) em BANCOS DESCARTÁVEIS (prefixo `zz_tmp_nfe_e3_p1_`): a migration 093
 * (`093_order_item_value_precision.sql`) sobre as quatro tabelas do baseline, no motor real. O texto da 093 é aplicado comando a
 * comando pelo MESMO quebrador do executor (`splitStatements`). Ficha: Vault/projetos/setes-api/SUBJECT/FATURAMENTO/
 * ficha-nfe-e3-p1-valor-do-item-inteiro.md, mudança 2.
 *
 * As tabelas nascem do TEXTO do baseline (`001_baseline.sql`), só sem as chaves estrangeiras (o banco de prova não tem as tabelas
 * apontadas), e a `tb_order_item_icms` recebe as colunas da 082, como no banco de verdade. A ficha pedia "só as colunas de chave e
 * de valor"; com o `CREATE TABLE` inteiro a prova confere também a posição, o nulo e o padrão de todas as outras colunas. O que a
 * tabela de prova tem a mais que o banco de hoje: as colunas que migrations posteriores tiraram (a `tb_order_item.tb_stock_list_id`
 * saiu na 013) — não muda o que o `MODIFY` faz nas treze.
 *
 * Os valores são gravados e comparados como TEXTO (`CAST(... AS CHAR)`, o mesmo da nfe-api): como número do JavaScript, 19 dígitos
 * não cabem e a comparação passaria por acidente.
 *
 * Roda tudo DUAS vezes, sem modo estrito (o servidor do dev) e com `STRICT_ALL_TABLES`:
 *  (0)   antes da 093, o defeito: '10000.000000' é cortado em '9999.999999' sem erro (sem estrito) ou recusado com 1264 (estrito);
 *  (i)   depois da 093 aplicada DUAS vezes, os valores antigos ('9999.999999', '0.000001' e NULL) voltam iguais;
 *  (ii)  '10000.000000', '99000.000000' e '9999999999999.999999' entram e voltam iguais nas treze colunas;
 *  (iii) estrito: '10000000000000.000000' (14 inteiros) dá 1264 e nada é gravado;
 *  (iv)  sem estrito: o mesmo valor é gravado CORTADO em '9999999999999.999999' (ficha, A-6 — o banco do dev não recusa sozinho);
 *  (v)   `information_schema.COLUMNS` mostra `decimal(19,6)` nas treze e `decimal(10,6)` no `mva`; a posição, o NULL e o padrão de
 *        cada coluna ficam; o `SHOW CREATE TABLE` só muda nessas treze linhas; a segunda aplicação não muda nada.
 * E, uma vez: nenhuma coluna `decimal(19,6)` nasce fora dos bancos de prova. Apaga os bancos de prova no fim (inclusive em falha), só
 * os que ESTA rodada criou; o que sobrou de rodada anterior é listado no início e no fim, para apagar à mão. NUNCA escreve em
 * schema de cliente nem no central. Não mede o tempo do `ALTER` em tabela de tamanho real (as de prova têm poucas linhas).
 *
 * Pela conta de MIGRAÇÃO (`migrationPool()`, DB_MIGRATION_USER do .env): a conta da API não cria banco.
 *
 * Uso (Git Bash, na pasta do setes-api, com o .env do servidor):
 *   npx tsx --require tsconfig-paths/register scripts/prove-093-order-item-value-precision.ts
 */
import fs from 'fs'
import path from 'path'
import { migrationPool } from '../src/migrations/migration-pool'
import { splitStatements } from '../src/migrations/runner'

const SQL = path.join(__dirname, '..', 'src', 'migrations', 'sql')
const PREFIX = 'zz_tmp_nfe_e3_p1_'
const RUN = Date.now().toString(36)
const read = (f: string) => fs.readFileSync(path.join(SQL, f), 'utf8').replace(/\r\n/g, '\n')

/** As treze colunas que a 093 alarga, por tabela, com a chave primária de cada tabela (valores de prova). */
const TABLES: Record<string, { columns: string[]; key: Record<string, string | number> }> = {
  tb_order_item: {
    columns: ['unit_value', 'discount_value'],
    key: { tb_institution_id: 1, tb_order_id: 1, terminal: 0, kind: 'Sale', tb_product_id: 1, tb_stock_list_id: 1 },
  },
  tb_order_item_icms: {
    columns: ['base_value', 'value', 'base_value_st', 'value_st', 'withheld_base_value', 'withheld_value',
      'withheld_base_value_st', 'withheld_value_st', 'cred_expl_value'],
    key: { tb_order_id: 1, tb_institution_id: 1, terminal: 0 },
  },
  tb_order_shipping: { columns: ['value'], key: { tb_institution_id: 1, terminal: 0, tb_carrier_id: 1 } },
  tb_promotion: { columns: ['price_tag'], key: { tb_institution_id: 1 } },
}
/** A coluna que distingue a linha em cada tabela (parte da chave primária). */
const ROW_ID: Record<string, string> = {
  tb_order_item: 'id', tb_order_item_icms: 'tb_order_item_id', tb_order_shipping: 'id', tb_promotion: 'id',
}
const KEPT = { table: 'tb_order_item_icms', column: 'mva' }

const OLD_MAX = '9999.999999'
const OLD_VALUES: Array<string | null> = [OLD_MAX, '0.000001', null]
const NEW_VALUES = ['10000.000000', '99000.000000', '9999999999999.999999']
const NEW_MAX = '9999999999999.999999'
const TOO_BIG = '10000000000000.000000'

/** O `CREATE TABLE` do baseline, sem as linhas de chave estrangeira (e sem a vírgula que sobraria antes do `)`). */
function createFromBaseline(table: string): string {
  const lines = read('001_baseline.sql').split('\n')
  const start = lines.findIndex(l => l.startsWith(`CREATE TABLE IF NOT EXISTS \`${table}\` (`))
  if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado no baseline`)
  const out: string[] = []
  for (const l of lines.slice(start)) {
    if (/^\s*CONSTRAINT .* FOREIGN KEY /.test(l)) continue
    out.push(l)
    if (/;\s*$/.test(l)) break
  }
  const close = out.length - 1
  out[close - 1] = out[close - 1].replace(/,\s*$/, '')
  return out.join('\n').replace(/;\s*$/, '')
}

async function main() {
  let ok = true
  let failures = 0
  const created: string[] = []
  const pool = migrationPool()
  const conn = await pool.getConnection()
  const check = (label: string, cond: boolean, got?: unknown) => {
    console.log(`${cond ? 'OK   ' : 'FALHA'} ${label}${cond || got === undefined ? '' : `  (obtido: ${JSON.stringify(got)})`}`)
    if (!cond) failures++
    ok &&= cond
  }
  const errOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return 'ACEITOU' } catch (e: any) { return `${e.errno}:${String(e.message).slice(0, 80)}` }
  }
  const rows = async (sql: string, params: unknown[] = []) => (await conn.query<any[]>(sql, params))[0] as any[]

  const m093 = splitStatements(read('093_order_item_value_precision.sql'))
  if (m093.length !== 4) throw new Error(`a 093 tem de ter 4 comandos; tem ${m093.length}`)
  const m082icms = splitStatements(read('082_order_item_tax_calc_record.sql')).find(s => s.startsWith('ALTER TABLE `tb_order_item_icms`'))
  if (!m082icms) throw new Error('o ALTER de tb_order_item_icms não foi achado na 082')

  /** Grava UMA linha por valor, com o MESMO valor (texto) nas colunas da tabela (e no `mva`, quando pedido). */
  const insert = (table: string, id: number, value: string | null, extra: string[] = []) => {
    const t = TABLES[table]
    const names = [ROW_ID[table], ...Object.keys(t.key), ...t.columns, ...extra]
    const values = [id, ...Object.values(t.key), ...t.columns.map(() => value), ...extra.map(() => value)]
    return conn.query(`INSERT INTO \`${table}\` (${names.map(n => `\`${n}\``).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, values)
  }
  /** As colunas de valor da linha, como TEXTO (o `CAST` da nfe-api). */
  const readBack = async (table: string, id: number, columns: string[]): Promise<Array<string | null>> => {
    const r = await rows(`SELECT ${columns.map(c => `CAST(\`${c}\` AS CHAR) AS \`${c}\``).join(', ')} FROM \`${table}\` WHERE \`${ROW_ID[table]}\` = ?`, [id])
    return r.length === 1 ? columns.map(c => (r[0][c] === null ? null : String(r[0][c]))) : ['(linha ausente)']
  }
  const count = async (table: string) => Number((await rows(`SELECT COUNT(*) AS n FROM \`${table}\``))[0].n)
  const showCreate = async (table: string) => String((await rows(`SHOW CREATE TABLE \`${table}\``))[0]['Create Table'])
  const columnsOf = async (db: string, table: string) => rows(
    `SELECT COLUMN_NAME AS c, COLUMN_TYPE AS t, ORDINAL_POSITION AS p, IS_NULLABLE AS n, COLUMN_DEFAULT AS d
       FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [db, table])
  const wideOutside = async () => Number((await rows(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE COLUMN_TYPE = 'decimal(19,6)' AND TABLE_SCHEMA NOT LIKE 'zz\\_tmp\\_nfe\\_e3\\_p1\\_%'`))[0].n)

  const outsideBefore = await wideOutside()
  // Banco de prova de uma rodada ANTERIOR que não terminou (conexão caída, processo morto): esta rodada não o apaga — só apaga o
  // que ela mesma criou — mas avisa, com o nome, para quem roda apagar à mão.
  const leftover = (await rows(`SHOW DATABASES LIKE '${PREFIX.replace(/_/g, '\\_')}%'`)).map(r => String(Object.values(r)[0]))
  console.log(leftover.length === 0
    ? `Início: nenhum banco de prova (\`${PREFIX}*\`) de rodada anterior.`
    : `AVISO: ${leftover.length} banco(s) de prova de rodada anterior, que esta rodada NÃO apaga: ${leftover.join(', ')}`)
  try {
    const [[srv]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m, VERSION() AS v') as any
    const serverModes = String(srv.m ?? '').split(',').filter(Boolean)
    console.log(`Servidor ${srv.v}; modo da sessão: '${serverModes.join(',')}'`)
    const MODES = {
      'sem estrito': serverModes.filter(x => x !== 'STRICT_TRANS_TABLES' && x !== 'STRICT_ALL_TABLES'),
      estrito: [...serverModes.filter(x => x !== 'STRICT_ALL_TABLES'), 'STRICT_ALL_TABLES'],
    }
    for (const mode of ['sem estrito', 'estrito'] as const) {
      await conn.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      const [[m]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
      const strict = /STRICT_(TRANS|ALL)_TABLES/.test(String(m.m))
      console.log(`\n=== modo ${mode}: sql_mode = '${m.m}' ===`)
      check(`[${mode}] 0. a sessão está ${mode === 'estrito' ? 'COM' : 'SEM'} modo estrito`, mode === 'estrito' ? strict : !strict, m.m)
      const db = `${PREFIX}${RUN}_${mode === 'estrito' ? 'x' : 's'}_${process.pid}`
      if (!db.startsWith(PREFIX)) throw new Error(`banco de prova fora do prefixo: ${db}`)
      await conn.query(`DROP DATABASE IF EXISTS \`${db}\``)
      await conn.query(`CREATE DATABASE \`${db}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci`)
      created.push(db)
      await conn.query(`USE \`${db}\``)
      for (const table of Object.keys(TABLES)) await conn.query(createFromBaseline(table))
      await conn.query(m082icms)

      // partida: as treze em decimal(10,6), com os valores antigos (e o `mva` junto, na tabela do ICMS)
      const before: Record<string, any[]> = {}
      const createBefore: Record<string, string> = {}
      for (const [table, t] of Object.entries(TABLES)) {
        const cols = await columnsOf(db, table)
        check(`[${mode}] partida: ${table} tem as ${t.columns.length} coluna(s) em decimal(10,6)`,
          t.columns.every(c => cols.find(x => x.c === c)?.t === 'decimal(10,6)'), cols.filter(x => t.columns.includes(x.c)))
        for (const [i, v] of OLD_VALUES.entries()) await insert(table, i + 1, v, table === KEPT.table ? [KEPT.column] : [])
        before[table] = cols
        createBefore[table] = await showCreate(table)
      }

      // (0) o defeito, antes da 093
      for (const [table, t] of Object.entries(TABLES)) {
        const r = await errOf(() => insert(table, 50, NEW_VALUES[0]))
        if (strict) {
          check(`[${mode}] (0) antes da 093, ${table}: '${NEW_VALUES[0]}' é recusado com 1264 e nada é gravado`,
            r.startsWith('1264:') && (await count(table)) === OLD_VALUES.length, r)
        } else {
          const got = await readBack(table, 50, t.columns)
          check(`[${mode}] (0) antes da 093, ${table}: '${NEW_VALUES[0]}' é gravado CORTADO em '${OLD_MAX}', sem erro`,
            r === 'ACEITOU' && got.every(v => v === OLD_MAX), [r, got])
          await conn.query(`DELETE FROM \`${table}\` WHERE \`${ROW_ID[table]}\` = 50`) // dado DESCARTÁVEL
        }
      }

      // a 093, pelo quebrador do executor — DUAS vezes
      const first = await errOf(async () => { for (const s of m093) await conn.query(s) })
      const createAfter: Record<string, string> = {}
      for (const table of Object.keys(TABLES)) createAfter[table] = await showCreate(table)
      const second = await errOf(async () => { for (const s of m093) await conn.query(s) })
      check(`[${mode}] a 093 aplica sem erro, e de novo sem erro`, first === 'ACEITOU' && second === 'ACEITOU', [first, second])

      for (const [table, t] of Object.entries(TABLES)) {
        // (i) o que já estava gravado volta igual
        for (const [i, v] of OLD_VALUES.entries()) {
          const got = await readBack(table, i + 1, t.columns)
          check(`[${mode}] (i) ${table}: o valor antigo ${v === null ? 'NULL' : `'${v}'`} volta igual`, got.every(x => x === v), got)
        }
        // (ii) o valor de R$ 10.000,00 ou mais entra e volta inteiro
        for (const [i, v] of NEW_VALUES.entries()) {
          const r = await errOf(() => insert(table, 10 + i, v))
          const got = await readBack(table, 10 + i, t.columns)
          check(`[${mode}] (ii) ${table}: '${v}' entra e volta igual`, r === 'ACEITOU' && got.every(x => x === v), [r, got])
        }
        // (iii) e (iv) acima do que a coluna nova cabe
        const n = await count(table)
        const r = await errOf(() => insert(table, 60, TOO_BIG))
        if (strict) {
          check(`[${mode}] (iii) ${table}: '${TOO_BIG}' (14 inteiros) dá 1264 e nada é gravado`,
            r.startsWith('1264:') && (await count(table)) === n, r)
        } else {
          const [w] = await conn.query<any[]>('SHOW WARNINGS') as any
          const got = await readBack(table, 60, t.columns)
          check(`[${mode}] (iv) ${table}: '${TOO_BIG}' é gravado CORTADO em '${NEW_MAX}' (o dev não recusa sozinho, A-6)`,
            r === 'ACEITOU' && got.every(x => x === NEW_MAX), [r, got, w])
        }
        // (v) a forma
        const cols = await columnsOf(db, table)
        check(`[${mode}] (v) ${table}: as ${t.columns.length} coluna(s) em decimal(19,6)`,
          t.columns.every(c => cols.find(x => x.c === c)?.t === 'decimal(19,6)'), cols.filter(x => t.columns.includes(x.c)))
        const same = (a: any, b: any) => a.c === b.c && a.p === b.p && a.n === b.n && a.d === b.d
          && (t.columns.includes(a.c) ? true : a.t === b.t)
        check(`[${mode}] (v) ${table}: posição, NULL e padrão de TODA coluna ficam; o tipo das outras colunas fica`,
          cols.length === before[table].length && cols.every((c, i) => same(before[table][i], c)))
        const expected = t.columns.reduce((text, c) => {
          const line = `\`${c}\` decimal(10,6) DEFAULT NULL`
          if (text.split(line).length !== 2) throw new Error(`${table}.${c} não aparece UMA vez no SHOW CREATE de partida`)
          return text.replace(line, `\`${c}\` decimal(19,6) DEFAULT NULL`)
        }, createBefore[table])
        check(`[${mode}] (v) ${table}: o SHOW CREATE TABLE só muda nessas linhas`, createAfter[table] === expected)
        check(`[${mode}] (v) ${table}: a segunda aplicação não muda nada`, (await showCreate(table)) === createAfter[table])
      }
      const mva = (await columnsOf(db, KEPT.table)).find(x => x.c === KEPT.column)
      check(`[${mode}] (v) ${KEPT.table}.${KEPT.column} segue decimal(10,6) e guarda o que guardava`,
        mva?.t === 'decimal(10,6)' && (await readBack(KEPT.table, 1, [KEPT.column]))[0] === OLD_MAX, mva)
    }
  } finally {
    for (const d of created) await conn.query(`DROP DATABASE IF EXISTS \`${d}\``)
    const left = await rows(`SHOW DATABASES LIKE '${PREFIX}${RUN}%'`)
    check('fim: nenhum banco de prova desta rodada sobrando', left.length === 0, left)
    const still = (await rows(`SHOW DATABASES LIKE '${PREFIX.replace(/_/g, '\\_')}%'`)).map(r => String(Object.values(r)[0]))
    console.log(`Fim: ${still.length} banco(s) de prova no servidor${still.length ? ` (de rodada anterior: ${still.join(', ')})` : ''}.`)
    check('fim: nenhuma coluna decimal(19,6) nasceu fora dos bancos de prova', (await wideOutside()) === outsideBefore)
    conn.release()
    await pool.end()
  }
  console.log(ok ? '\nAPROVADO: 0 falha(s)' : `\nREPROVADO: ${failures} falha(s)`)
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error(e); process.exit(1) })
