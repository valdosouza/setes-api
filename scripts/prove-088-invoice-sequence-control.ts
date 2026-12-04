/**
 * PROVA da migration 088 (tabela de controle de sequência de notas — `tb_invoice_sequence_control`; passo setes-api:NFE.E1.P6,
 * tarefa T1; D-NE300, D-NE301) em SCHEMAS DESCARTÁVEIS (prefixo `zz_tmp_p6_`). A 088 é lida do arquivo e aplicada pelo MESMO
 * quebrador de comandos do executor (`splitStatements`); ela não depende de tabela nenhuma (um `CREATE TABLE` só).
 *
 * Roda tudo DUAS vezes, uma por modo de sessão montado de forma explícita a partir do modo do servidor (impresso; é o que o boot do
 * setes-api usa — o executor não liga o modo estrito): SEM modo estrito (o dev) e COM `STRICT_ALL_TABLES`. Em cada modo:
 *  1. a 088 aplica num schema vazio: a tabela nasce com a chave (estabelecimento, modelo, série, ambiente, número), o índice pela
 *     nota e os 6 CHECK da peça, pelo nome; a sonda do boot (`assertInvoiceSequenceControlChecks`, com a lista de schemas simulada)
 *     passa;
 *  2. aceita: autorizada, cancelada e denegada com nota; inutilizada sem nota; o mesmo número em H e em P; o mesmo número em duas
 *     séries; série 0 e 999; número 1 e 999999999;
 *  3. recusa (4025, pelo nome do CHECK): modelo fora de 55/65; série 1000; ambiente 'h' minúsculo e 'X'; número 0 e 1000000000;
 *     situação 'X', 'a' minúsculo e 'P' (não existe pendente); inutilizada COM nota; autorizada SEM nota; e o UPDATE que tira a nota
 *     de uma autorizada. Nada do recusado fica gravado;
 *  4. a chave: o mesmo número de novo é recusado (1062), e o `INSERT … ON DUPLICATE KEY UPDATE` do escritor não duplica;
 *  5. reexecução da 088: nenhum erro, os mesmos CHECK, os mesmos dados;
 *  6. sem um CHECK (apagado à mão), a sonda do boot falha pelo NOME dele.
 *  7. a guarda do escritor único (`recordSequenceLine`, o código de produção) no banco de verdade: autorizada → cancelada só com a
 *     mesma chave; cancelada e denegada são finais; a cópia repetida não duplica; `readSequence` devolve a linha ou "faltando".
 *  8. o SQL das outras peças do passo no banco de verdade, sobre a FORMA de `tb_invoice` e `tb_financial_bills` copiada de um schema de
 *     cliente (`CREATE TABLE … LIKE`: só a estrutura, nenhum dado lido): o número chega à nota (`setInvoiceNumberFromFisco`: vazio
 *     grava, igual é nada a fazer, diferente = 409), a lista das notas sem número, a troca do título (`renumberInvoiceBills`), a
 *     lista da releitura das autorizadas e o isolamento entre estabelecimentos.
 * Apaga os schemas de prova no fim (inclusive em falha), e só os do prefixo `zz_tmp_p6_`. NUNCA escreve em `setes_central` nem em
 * schema de cliente.
 *
 * Uso (na pasta do setes-api, com o .env do servidor de dev):
 *   npx tsx --require tsconfig-paths/register scripts/prove-088-invoice-sequence-control.ts
 */
import fs from 'fs'
import path from 'path'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'
import {
  SEQUENCE_CHECKS, SEQUENCE_TABLE, SequenceLine, assertInvoiceSequenceControlChecks, recordSequenceLine, readSequence,
} from '../src/shared/invoice-sequence-control'
import { setInvoiceNumberFromFisco } from '../src/shared/invoice'
import { renumberInvoiceBills } from '../src/shared/bill-number'
import { listUnnumberedInvoiceIds } from '../src/modules/invoice-sequence-control/invoice-sequence-control.repository'
import { recheckAuthorizedLines } from '../src/shared/invoice-sequence-control'

const M088 = path.join(__dirname, '..', 'src', 'migrations', 'sql', '088_invoice_sequence_control.sql')
const PREFIX = 'zz_tmp_p6_'
const RUN = Date.now().toString(36)                    // marca da rodada no nome dos schemas (sem sentido de data)
const INST = 900712                                    // institution de prova
const KEY = '41261233009911002506550010000031381482130570'   // chave de exemplo (CNPJ do exemplo do MOC), 44 posições

interface Line {
  model?: string; serie?: number; environment?: string; number?: number; situation?: string
  invoiceId?: number | null; accessKey?: string | null
}

async function main() {
  let ok = true
  const created: string[] = []
  const conn = await pool.getConnection()
  const check = (label: string, cond: boolean, got?: unknown) => {
    console.log(`${cond ? 'OK  ' : 'FALHA'} ${label}${cond || got === undefined ? '' : `  (obtido: ${JSON.stringify(got)})`}`)
    ok &&= cond
  }
  const errOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return 'ACEITOU' } catch (e: any) {
      return `${e.errno}:${/CONSTRAINT `?(\w+)`?/.exec(e.message)?.[1] ?? e.message.slice(0, 100)}`
    }
  }
  const m088 = splitStatements(fs.readFileSync(M088, 'utf8'))
  const apply = async (schema: string) => {
    await conn.query(`USE \`${schema}\``)
    for (const st of m088) await conn.query(st)
  }
  const build = async (schema: string) => {
    if (!schema.startsWith(PREFIX)) throw new Error(`schema de prova fora do prefixo: ${schema}`)
    await conn.query(`DROP DATABASE IF EXISTS \`${schema}\``)
    await conn.query(`CREATE DATABASE \`${schema}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    if (!created.includes(schema)) created.push(schema)
  }
  /** Os comandos sem schema valem no schema corrente: PARA tudo se ele não for o de prova (gate adversarial, ADV-09). */
  const assertIn = async (schema: string) => {
    const [[cur]] = await conn.query<any[]>('SELECT DATABASE() AS d') as any
    if (cur.d !== schema || !String(cur.d).startsWith(PREFIX)) throw new Error(`schema corrente (${cur.d}) não é o de prova (${schema}) — prova interrompida`)
  }
  /** Uma linha de teste numa tabela copiada: preenche as colunas obrigatórias sem padrão pelo tipo (vale também no modo estrito). */
  const fill = async (schema: string, table: string, values: Record<string, unknown>) => {
    const [cols] = await conn.query<any[]>(
      `SELECT COLUMN_NAME n, IS_NULLABLE nul, COLUMN_DEFAULT def, DATA_TYPE ty, COLUMN_TYPE ct, EXTRA ex
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [schema, table])
    const row: Record<string, unknown> = {}
    for (const c of cols as any[]) {
      if (c.n in values) { row[c.n] = values[c.n]; continue }
      if (c.nul !== 'NO' || c.def != null || /auto_increment/i.test(String(c.ex))) continue
      const ty = String(c.ty).toLowerCase()
      row[c.n] = /int|decimal|double|float|bit/.test(ty) ? 0
        : /date|time/.test(ty) ? '2026-12-03 00:00:00'
        : ty === 'enum' ? (/^enum\('([^']*)'/.exec(String(c.ct))?.[1] ?? '') : ''
    }
    const names = Object.keys(row)
    await conn.query(
      `INSERT INTO \`${schema}\`.\`${table}\` (${names.map(n => `\`${n}\``).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      names.map(n => row[n]))
  }
  const insert = (l: Line) => {
    const situation = l.situation ?? 'A'
    const invoiceId = l.invoiceId === undefined ? (situation === 'I' ? null : 77) : l.invoiceId
    return conn.query(
      `INSERT INTO ${SEQUENCE_TABLE}
         (tb_institution_id, model, serie, environment, number, situation, tb_invoice_id, terminal, life_event, access_key,
          dt_record, note, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NULL, NOW(), NOW(), 'N')`,
      [INST, l.model ?? '55', l.serie ?? 1, l.environment ?? 'H', l.number ?? 1, situation, invoiceId,
       invoiceId == null ? null : 0, invoiceId == null ? null : 1, l.accessKey === undefined ? (invoiceId == null ? null : KEY) : l.accessKey])
  }
  const checks = async (schema: string) => {
    const [rows] = await conn.query<any[]>(
      `SELECT CONSTRAINT_NAME k, CHECK_CLAUSE c FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ? ORDER BY CONSTRAINT_NAME`, [schema, SEQUENCE_TABLE])
    return Object.fromEntries((rows as any[]).map(r => [String(r.k), String(r.c)]))
  }
  const data = async (schema: string) => {
    const [rows] = await conn.query<any[]>(
      `SELECT model, serie, HEX(environment) he, number, HEX(situation) hs, tb_invoice_id, terminal, life_event, access_key
         FROM \`${schema}\`.${SEQUENCE_TABLE} ORDER BY model, serie, environment, number`)
    return JSON.stringify(rows)
  }
  /** A sonda do boot com a lista de schemas vivos SIMULADA (só o schema de prova) e os CHECK lidos do banco de verdade. */
  const probe = (schema: string) => assertInvoiceSequenceControlChecks({
    query: async (sql: string, params?: unknown[]) =>
      /setes_central\.tb_institution/.test(sql) ? [[{ s: schema }]] : conn.query(sql, params as any[]),
  })

  try {
    const [[srv]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
    const serverModes = String(srv.m ?? '').split(',').filter(Boolean)
    console.log(`Modo do servidor (o que o boot do setes-api usa): '${serverModes.join(',')}'`)
    const MODES = {
      'sem estrito': serverModes.filter(x => x !== 'STRICT_TRANS_TABLES' && x !== 'STRICT_ALL_TABLES'),
      estrito: [...serverModes.filter(x => x !== 'STRICT_ALL_TABLES'), 'STRICT_ALL_TABLES'],
    }
    for (const mode of ['sem estrito', 'estrito'] as const) {
      await conn.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      const [[m]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
      console.log(`\n=== modo ${mode}: sql_mode = '${m.m}' ===`)
      const strict = /STRICT_(TRANS|ALL)_TABLES/.test(String(m.m))
      check(`[${mode}] 0. a sessão está ${mode === 'estrito' ? 'COM' : 'SEM'} modo estrito`, mode === 'estrito' ? strict : !strict, m.m)
      const S = `${PREFIX}${RUN}_${mode === 'estrito' ? 'x' : 's'}_${process.pid}`

      // 1. a 088 aplica num schema vazio
      await build(S)
      const first = await errOf(() => apply(S))
      await assertIn(S)
      const ck1 = await checks(S)
      check(`[${mode}] 1. a 088 aplica num schema vazio`, first === 'ACEITOU', first)
      check(`[${mode}] 1. os ${SEQUENCE_CHECKS.length} CHECK da peça existem, pelo nome (e só eles)`,
        JSON.stringify(Object.keys(ck1)) === JSON.stringify([...SEQUENCE_CHECKS].sort()), Object.keys(ck1))
      check(`[${mode}] 1. os CHECK de texto são binários (utf8mb4_bin)`,
        ['model', 'environment', 'situation', 'void_invoice'].every(k => /utf8mb4_bin/i.test(ck1[`ck_invoice_sequence_control_${k}`] ?? '')), ck1)
      const [pk] = await conn.query<any[]>(
        `SELECT INDEX_NAME k, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) c, MAX(NON_UNIQUE) nu FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? GROUP BY INDEX_NAME ORDER BY INDEX_NAME`, [S, SEQUENCE_TABLE])
      const idx = Object.fromEntries((pk as any[]).map(r => [String(r.k), `${r.c}|${r.nu}`]))
      check(`[${mode}] 1. a chave é (estabelecimento, modelo, série, ambiente, número) e o índice pela nota não é único`,
        idx.PRIMARY === 'tb_institution_id,model,serie,environment,number|0'
          && idx.idx_invoice_sequence_control_invoice === 'tb_institution_id,tb_invoice_id,terminal|1' && Object.keys(idx).length === 2, idx)
      const probe1 = await probe(S).catch(e => `FALHOU: ${e.message}`)
      check(`[${mode}] 1. a sonda do boot passa`, probe1 === `${SEQUENCE_CHECKS.length} CHECK em 1 schema(s)`, probe1)

      // 2. aceita
      const accepts = [
        await errOf(() => insert({ number: 1, situation: 'A' })),
        await errOf(() => insert({ number: 2, situation: 'C' })),
        await errOf(() => insert({ number: 3, situation: 'D' })),
        await errOf(() => insert({ number: 4, situation: 'I' })),
        await errOf(() => insert({ number: 1, environment: 'P' })),
        await errOf(() => insert({ number: 1, serie: 2 })),
        await errOf(() => insert({ number: 5, serie: 0 })),
        await errOf(() => insert({ number: 5, serie: 999 })),
        await errOf(() => insert({ number: 999999999 })),
        await errOf(() => insert({ number: 6, model: '65' })),
      ]
      check(`[${mode}] 2. aceita A, C e D com nota, I sem nota, o mesmo número em H e P e em duas séries, e as bordas do domínio`,
        accepts.every(r => r === 'ACEITOU'), accepts)
      const good = await data(S)

      // 3. recusa
      const ck = (k: string) => `4025:ck_invoice_sequence_control_${k}`
      const refusals: Array<[string, string, string]> = [
        ["modelo '57'", ck('model'), await errOf(() => insert({ number: 50, model: '57' }))],
        ['série 1000', ck('serie'), await errOf(() => insert({ number: 50, serie: 1000 }))],
        ["ambiente 'h' minúsculo", ck('environment'), await errOf(() => insert({ number: 50, environment: 'h' }))],
        ["ambiente 'X'", ck('environment'), await errOf(() => insert({ number: 50, environment: 'X' }))],
        ['número 0', ck('number'), await errOf(() => insert({ number: 0 }))],
        ['número 1000000000', ck('number'), await errOf(() => insert({ number: 1000000000 }))],
        ["situação 'X'", ck('situation'), await errOf(() => insert({ number: 50, situation: 'X' }))],
        ["situação 'a' minúsculo", ck('situation'), await errOf(() => insert({ number: 50, situation: 'a' }))],
        ["situação 'P' (não existe pendente)", ck('situation'), await errOf(() => insert({ number: 50, situation: 'P' }))],
        ['inutilizada COM nota', ck('void_invoice'), await errOf(() => insert({ number: 50, situation: 'I', invoiceId: 77 }))],
        ['autorizada SEM nota', ck('void_invoice'), await errOf(() => insert({ number: 50, situation: 'A', invoiceId: null }))],
        ['UPDATE que tira a nota de uma autorizada', ck('void_invoice'), await errOf(() => conn.query(
          `UPDATE ${SEQUENCE_TABLE} SET tb_invoice_id = NULL WHERE tb_institution_id = ? AND model = '55' AND serie = 1 AND environment = 'H' AND number = 1`, [INST]))],
        ["UPDATE para a situação 'x'", ck('situation'), await errOf(() => conn.query(
          `UPDATE ${SEQUENCE_TABLE} SET situation = 'x' WHERE tb_institution_id = ? AND model = '55' AND serie = 1 AND environment = 'H' AND number = 1`, [INST]))],
      ]
      for (const [label, want, got] of refusals) check(`[${mode}] 3. recusa ${label} (${want})`, got === want, got)
      check(`[${mode}] 3. nada do recusado ficou gravado`, (await data(S)) === good)

      // 4. a chave
      const dup = await errOf(() => insert({ number: 1, situation: 'C' }))
      check(`[${mode}] 4. o mesmo número de novo é recusado pela chave (1062)`, dup.startsWith('1062:'), dup)
      const upsert = await errOf(() => conn.query(
        `INSERT INTO ${SEQUENCE_TABLE}
           (tb_institution_id, model, serie, environment, number, situation, tb_invoice_id, terminal, life_event, access_key, created_at, updated_at, deleted)
         VALUES (?, '55', 1, 'H', 1, 'A', 77, 0, 1, ?, NOW(), NOW(), 'N')
         ON DUPLICATE KEY UPDATE updated_at = NOW()`, [INST, KEY]))
      const [[n1]] = await conn.query<any[]>(
        `SELECT COUNT(*) n FROM ${SEQUENCE_TABLE} WHERE tb_institution_id = ? AND model = '55' AND serie = 1 AND environment = 'H' AND number = 1`, [INST]) as any
      check(`[${mode}] 4. o INSERT … ON DUPLICATE KEY UPDATE não duplica (segue uma linha)`, upsert === 'ACEITOU' && Number(n1.n) === 1, [upsert, n1.n])

      // 5. reexecução
      const before = await data(S)
      const rerun = await errOf(() => apply(S))
      check(`[${mode}] 5. reexecução sem erro, os mesmos CHECK, os mesmos dados`,
        rerun === 'ACEITOU' && JSON.stringify(await checks(S)) === JSON.stringify(ck1) && (await data(S)) === before, rerun)

      // 7. a guarda do ESCRITOR ÚNICO (`recordSequenceLine`), no banco de verdade: só A → C, e só com a mesma chave
      const KEY2 = KEY.slice(0, 35) + '99999999' + KEY.slice(43)
      const line = (number: number, situation: 'A' | 'C' | 'D', over: Partial<SequenceLine> = {}): SequenceLine => ({
        institutionId: INST, model: '55', serie: 5, environment: 'H', number, situation, invoiceId: 77, terminal: 0, lifeEvent: 1,
        accessKey: KEY, dtRecord: '2026-12-03 12:00:00', note: null, ...over,
      })
      const later = { dtRecord: '2026-12-09 08:00:00' }
      const pick = (l: SequenceLine) => [l.situation, l.invoiceId, l.accessKey === KEY ? 'chave1' : 'chave2', l.dtRecord]
      const born = await recordSequenceLine(conn, S, line(101, 'A'))
      check(`[${mode}] 7. a 1ª cópia grava a linha autorizada`, JSON.stringify(pick(born)) === JSON.stringify(['A', 77, 'chave1', '2026-12-03 12:00:00']), pick(born))
      const toC = await recordSequenceLine(conn, S, line(101, 'C', later))
      check(`[${mode}] 7. autorizada → cancelada (mesma chave): vira C com a data do cancelamento`,
        JSON.stringify(pick(toC)) === JSON.stringify(['C', 77, 'chave1', '2026-12-09 08:00:00']), pick(toC))
      const backA = await recordSequenceLine(conn, S, line(101, 'A', { dtRecord: '2026-12-10 08:00:00', invoiceId: 99 }))
      check(`[${mode}] 7. cancelada NÃO volta a autorizada (nem troca nota nem data)`,
        JSON.stringify(pick(backA)) === JSON.stringify(['C', 77, 'chave1', '2026-12-09 08:00:00']), pick(backA))
      await recordSequenceLine(conn, S, line(102, 'A'))
      const otherKey = await recordSequenceLine(conn, S, line(102, 'C', { ...later, accessKey: KEY2, invoiceId: 99 }))
      check(`[${mode}] 7. cancelamento com OUTRA chave não mexe na linha autorizada`,
        JSON.stringify(pick(otherKey)) === JSON.stringify(['A', 77, 'chave1', '2026-12-03 12:00:00']), pick(otherKey))
      await recordSequenceLine(conn, S, line(103, 'D'))
      const dToC = await recordSequenceLine(conn, S, line(103, 'C', later))
      const dToA = await recordSequenceLine(conn, S, line(103, 'A', later))
      check(`[${mode}] 7. denegada é final (não vira C nem A)`,
        JSON.stringify([pick(dToC), pick(dToA)]) === JSON.stringify([['D', 77, 'chave1', '2026-12-03 12:00:00'], ['D', 77, 'chave1', '2026-12-03 12:00:00']]), [pick(dToC), pick(dToA)])
      await recordSequenceLine(conn, S, line(104, 'C'))
      const cToD = await recordSequenceLine(conn, S, line(104, 'D', later))
      check(`[${mode}] 7. cancelada é final (não vira D)`, JSON.stringify(pick(cToD)) === JSON.stringify(['C', 77, 'chave1', '2026-12-03 12:00:00']), pick(cToD))
      const [[n7]] = await conn.query<any[]>(
        `SELECT COUNT(*) n FROM ${SEQUENCE_TABLE} WHERE tb_institution_id = ? AND model = '55' AND serie = 5`, [INST]) as any
      check(`[${mode}] 7. dez gravações, quatro linhas (a cópia repetida não duplica)`, Number(n7.n) === 4, n7.n)
      const seq = await readSequence(conn, S, { institutionId: INST, model: '55', serie: 5, environment: 'H' }, 100, 105)
      check(`[${mode}] 7. a leitura da sequência devolve a linha ou "faltando"`,
        JSON.stringify(seq.map(i => i.line?.situation ?? null)) === JSON.stringify([null, 'C', 'A', 'D', 'C', null]), seq.map(i => i.line?.situation ?? null))

      // 8. o SQL das outras peças do passo, no banco de verdade
      const other = await recordSequenceLine(conn, S, line(101, 'A', { institutionId: INST + 1, invoiceId: 55 }))
      const mine = await readSequence(conn, S, { institutionId: INST, model: '55', serie: 5, environment: 'H' }, 101, 101)
      check(`[${mode}] 8. o mesmo número em OUTRO estabelecimento é outra linha (a do primeiro segue cancelada)`,
        other.situation === 'A' && other.invoiceId === 55 && mine[0].line?.situation === 'C', [other.situation, mine[0].line?.situation])
      const noCancel = await recheckAuthorizedLines(
        { query: (sql: string, params?: any[]) => conn.query(sql, params), getConnection: async () => { throw new Error('não era para abrir transação') } } as any,
        S, { institutionId: INST, model: '55', serie: 5, environment: 'H' }, 103, 104)
      check(`[${mode}] 8. a lista da releitura das autorizadas roda no banco (intervalo sem linha autorizada: nada a reler)`, noCancel === 0, noCancel)
      const [[src]] = await conn.query<any[]>(
        `SELECT t.TABLE_SCHEMA s FROM information_schema.TABLES t
          WHERE t.TABLE_NAME = 'tb_invoice' AND t.TABLE_TYPE = 'BASE TABLE' AND t.TABLE_SCHEMA LIKE 'setes\\_%' AND t.TABLE_SCHEMA <> 'setes_central'
            AND EXISTS (SELECT 1 FROM information_schema.TABLES b
                         WHERE b.TABLE_SCHEMA = t.TABLE_SCHEMA AND b.TABLE_NAME = 'tb_financial_bills' AND b.TABLE_TYPE = 'BASE TABLE')
          ORDER BY t.TABLE_SCHEMA LIMIT 1`) as any
      check(`[${mode}] 8. há um schema de cliente para copiar a FORMA de tb_invoice e tb_financial_bills`, !!src, src)
      if (src) {
        for (const tb of ['tb_invoice', 'tb_financial_bills']) await conn.query(`CREATE TABLE \`${S}\`.\`${tb}\` LIKE \`${src.s}\`.\`${tb}\``)
        const inv = (id: number, over: Record<string, unknown> = {}) => fill(S, 'tb_invoice', {
          id, tb_institution_id: INST, terminal: 0, number: null, serie: '1', model: '55', deleted: 'N', ...over,
        })
        await inv(501); await inv(502, { number: '99' }); await inv(503, { model: 'SE' }); await inv(504, { deleted: 'S' })
        await inv(505, { tb_institution_id: INST + 1 }); await inv(506)
        const ids = await listUnnumberedInvoiceIds(conn, S, INST, 200)
        check(`[${mode}] 8. notas sem número: só as vivas do 55 do estabelecimento, das mais novas para as mais velhas`,
          JSON.stringify(ids) === JSON.stringify([506, 501]), ids)
        const ids1 = await listUnnumberedInvoiceIds(conn, S, INST, 1)
        check(`[${mode}] 8. o limite da lista vale`, JSON.stringify(ids1) === JSON.stringify([506]), ids1)
        const numberOf = async (id: number, inst = INST) => {
          const [[r]] = await conn.query<any[]>(`SELECT number FROM \`${S}\`.tb_invoice WHERE id = ? AND tb_institution_id = ?`, [id, inst]) as any
          return r?.number ?? null
        }
        const set1 = await setInvoiceNumberFromFisco(conn as any, S, INST, 501, '3138')
        const set2 = await setInvoiceNumberFromFisco(conn as any, S, INST, 501, '3138')
        check(`[${mode}] 8. o número chega à nota vazia; o mesmo número de novo é nada a fazer`,
          set1 === true && set2 === false && (await numberOf(501)) === '3138', [set1, set2, await numberOf(501)])
        const conflict = await setInvoiceNumberFromFisco(conn as any, S, INST, 502, '3138').then(() => 'ACEITOU', (e: any) => `${e.statusCode}:${e.code}`)
        check(`[${mode}] 8. número DIFERENTE já gravado na nota = 409 INVOICE_NUMBER_CONFLICT, e a nota fica como estava`,
          conflict === '409:INVOICE_NUMBER_CONFLICT' && (await numberOf(502)) === '99', [conflict, await numberOf(502)])
        const gone = await setInvoiceNumberFromFisco(conn as any, S, INST, 505, '7').then(() => 'ACEITOU', (e: any) => `${e.statusCode}:${e.code}`)
        check(`[${mode}] 8. nota de OUTRO estabelecimento não é tocada (404)`,
          gone === '404:INVOICE_NOT_FOUND' && (await numberOf(505, INST + 1)) === null, [gone, await numberOf(505, INST + 1)])
        const bill = (parcel: number, number: string, over: Record<string, unknown> = {}) => fill(S, 'tb_financial_bills', {
          tb_institution_id: INST, terminal: 0, tb_order_id: 501, parcel, number, deleted: 'N', ...over,
        })
        await bill(1, '501/501-1'); await bill(2, '501/501-2'); await bill(3, '501/CH-1'); await bill(4, '501/PA-C4')
        await bill(1, '501/501-1', { tb_institution_id: INST + 1 })
        const billsOf = async (inst = INST) => {
          const [rows] = await conn.query<any[]>(
            `SELECT number FROM \`${S}\`.tb_financial_bills WHERE tb_institution_id = ? AND tb_order_id = 501 ORDER BY parcel`, [inst])
          return (rows as any[]).map(r => r.number)
        }
        const changed1 = await renumberInvoiceBills(conn, S, INST, 501, '3138')
        const changed2 = await renumberInvoiceBills(conn, S, INST, 501, '3138')
        check(`[${mode}] 8. a troca do título: só os de nome de nascimento trocam; cheque e compensação ficam; repetir não muda nada`,
          changed1 === 2 && changed2 === 0 && JSON.stringify(await billsOf()) === JSON.stringify(['501/3138-1', '501/3138-2', '501/CH-1', '501/PA-C4']),
          [changed1, changed2, await billsOf()])
        check(`[${mode}] 8. o título de OUTRO estabelecimento não é tocado`,
          JSON.stringify(await billsOf(INST + 1)) === JSON.stringify(['501/501-1']), await billsOf(INST + 1))
      }

      // 6. sem um CHECK, a sonda do boot falha pelo nome
      await assertIn(S)
      await conn.query(`ALTER TABLE \`${S}\`.${SEQUENCE_TABLE} DROP CONSTRAINT \`ck_invoice_sequence_control_situation\``)
      const probe6 = await probe(S).then(() => 'PASSOU', e => String(e.message))
      check(`[${mode}] 6. sem o CHECK da situação, a sonda do boot falha pelo NOME`,
        probe6.includes(`${S}: ${SEQUENCE_TABLE}.ck_invoice_sequence_control_situation ausente`), probe6)
      await conn.query(`DROP DATABASE IF EXISTS \`${S}\``)
    }
  } finally {
    conn.release()
    // limpeza e contagem por uma conexão NOVA (a da prova pode ter caído): contagem que falha = "NÃO CONFERIDO", nunca "0"
    let clean: any = null
    try {
      clean = await pool.getConnection()
      for (const s of created) {
        if (s.startsWith(PREFIX)) await clean.query(`DROP DATABASE IF EXISTS \`${s}\``)
      }
      const [left] = await clean.query(
        `SELECT SCHEMA_NAME s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'zz\\_tmp\\_p6\\_%'`)
      const rows = left as any[]
      console.log(`\nSchemas zz_tmp_p6_* sobrando: ${rows.length}${rows.length ? ` (${rows.map(r => r.s).join(', ')})` : ''}`)
      if (rows.length) ok = false
    } catch (e: any) {
      console.log(`\nSchemas zz_tmp_p6_* sobrando: NÃO CONFERIDO (${e?.message ?? e}) — conferir à mão`)
      ok = false
    } finally {
      clean?.release()
      await pool.end()
    }
  }
  console.log(ok ? '\nPROVA 088: TUDO OK' : '\nPROVA 088: FALHOU')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('[prove-088] FALHA:', err); process.exit(1) })
