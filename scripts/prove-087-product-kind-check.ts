/**
 * PROVA da migration 087 (CHECK binário do tipo do produto — `tb_product.kind` em P, M, C e S; passo setes-api:PROD.E11.P1, tarefa T4;
 * D-PR80) em SCHEMAS DESCARTÁVEIS (prefixo `zz_tmp_e11_`). O `tb_product` é montado pelo `CREATE TABLE` do `001_baseline.sql` TAL
 * COMO ESTÁ, menos a FK (a prova é do `kind`; a 014 só troca essa FK), mais a coluna `kind` pelo PRIMEIRO comando da 019 (o
 * `ALTER … ADD COLUMN kind`), lido do arquivo. A 087 é lida do arquivo e aplicada pelo MESMO quebrador de comandos do executor
 * (`splitStatements`).
 *
 * Roda tudo DUAS vezes, uma por modo de sessão montado de forma explícita a partir do modo do servidor (impresso; é o que o boot do
 * setes-api usa — o executor não liga o modo estrito): SEM modo estrito (o dev, PADROES_BANCO linha 121) e COM `STRICT_ALL_TABLES`.
 * Em cada modo:
 *  1. dados já gravados (P, M e S, vivos e excluídos), com uma tabela FILHA com FK para o `tb_product` (no dev ele é pai de
 *     ~10 FKs, e o ADD CHECK reconstrói a tabela): a 087 aplica sem perder nem mudar linha, a linha da filha fica, e o
 *     `ck_product_kind` existe com o domínio binário P/M/C/S;
 *  2. aceita: INSERT de P, M, C e S, INSERT sem `kind` (nasce P pelo DEFAULT da 019) e UPDATE para C;
 *  3. recusa (4025, `ck_product_kind`): INSERT de 'X', de 'c' minúsculo e de '' e UPDATE para 'x';
 *  4. reexecução: nenhum erro, um CHECK só com o mesmo texto, dados iguais;
 *  5. estado parcial: um `ck_product_kind` de uma tentativa ANTERIOR com outro domínio (P/M/S) é trocado pelo da 087;
 *  6. o que pararia o ALTER para no passo 0, ANTES do DDL, pelo nome da causa (4025, `ck_087_product_kind_in_domain`), com nada
 *     mudado e nada apagado: linha com 'X' e linha com 'c' minúsculo; corrigida a linha, a 087 completa.
 * Apaga os schemas de prova no fim (inclusive em falha), e só os do prefixo `zz_tmp_e11_`. NUNCA escreve em `setes_central` nem em
 * schema de cliente.
 *
 * Uso (na pasta do setes-api, com o .env do servidor de dev):
 *   npx tsx --require tsconfig-paths/register scripts/prove-087-product-kind-check.ts
 */
import fs from 'fs'
import path from 'path'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'
import { CK_PRODUCT_KIND } from '../src/shared/product-kind'

const SQL = (f: string) => path.join(__dirname, '..', 'src', 'migrations', 'sql', f)
const M001 = SQL('001_baseline.sql')
const M019 = SQL('019_product_kind.sql')
const M087 = SQL('087_product_kind_check.sql')
const PREFIX = 'zz_tmp_e11_'
const RUN = Date.now().toString(36)                    // marca da rodada no nome dos schemas (sem sentido de data)
const INST = 900711                                    // institution de prova

/** O `CREATE TABLE IF NOT EXISTS \`tb_product\` ( … ) …;` do baseline, sem as linhas de FK. */
function productTableWithoutFk(): string {
  const sql = fs.readFileSync(M001, 'utf8').replace(/\r\n/g, '\n')
  const start = sql.indexOf('CREATE TABLE IF NOT EXISTS `tb_product` (')
  if (start < 0) throw new Error('CREATE TABLE de tb_product não achado no 001_baseline.sql')
  const kept = sql.slice(start, sql.indexOf(';', start)).split('\n').filter(l => !/FOREIGN KEY/.test(l))
  // a linha antes do `)` final não pode terminar em vírgula
  const close = kept.findIndex(l => /^\)/.test(l.trim()))
  if (close > 0) kept[close - 1] = kept[close - 1].replace(/,\s*$/, '')
  return kept.join('\n')
}

/** O 1º comando da 019: o `ALTER TABLE tb_product ADD COLUMN kind …` (os demais são backfill sobre `tb_merchandise`, fora da prova). */
function kindColumnFrom019(): string {
  const first = splitStatements(fs.readFileSync(M019, 'utf8'))[0]
  if (!/ALTER TABLE `tb_product`\s+ADD COLUMN `kind`/.test(first)) throw new Error(`1º comando da 019 inesperado: ${first.slice(0, 80)}`)
  return first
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
  const m087 = splitStatements(fs.readFileSync(M087, 'utf8'))
  const createProduct = productTableWithoutFk()
  const addKind = kindColumnFrom019()
  const apply = async (schema: string, statements = m087) => {
    await conn.query(`USE \`${schema}\``)
    for (const st of statements) await conn.query(st)
  }

  const build = async (schema: string) => {
    if (!schema.startsWith(PREFIX)) throw new Error(`schema de prova fora do prefixo: ${schema}`)
    await conn.query(`DROP DATABASE IF EXISTS \`${schema}\``)
    await conn.query(`CREATE DATABASE \`${schema}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    if (!created.includes(schema)) created.push(schema)
    await conn.query(`USE \`${schema}\``)
    await conn.query(createProduct)
    await conn.query(addKind)
    // filha mínima com FK para o tb_product (o pai de verdade tem tb_merchandise, tb_price, tb_service…)
    await conn.query(`CREATE TABLE zz_child (id INT NOT NULL, tb_institution_id INT NOT NULL, PRIMARY KEY (id, tb_institution_id),
                        CONSTRAINT fk_zz_child_product FOREIGN KEY (id, tb_institution_id) REFERENCES tb_product (id, tb_institution_id))
                      ENGINE=InnoDB`)
  }

  const product = (id: number, kind: string | null, deleted = 'N') => kind === null
    ? conn.query(`INSERT INTO tb_product (id, identifier, tb_institution_id, description, tb_category_id, created_at, updated_at, deleted)
                  VALUES (?, ?, ?, 'Prova 087', 1, NOW(), NOW(), ?)`, [id, String(id), INST, deleted])
    : conn.query(`INSERT INTO tb_product (id, identifier, tb_institution_id, description, tb_category_id, kind, created_at, updated_at, deleted)
                  VALUES (?, ?, ?, 'Prova 087', 1, ?, NOW(), NOW(), ?)`, [id, String(id), INST, kind, deleted])

  /** Os CHECKs de `tb_product` no schema: nome → texto. */
  const checks = async (schema: string) => {
    const [rows] = await conn.query<any[]>(
      `SELECT CONSTRAINT_NAME k, CHECK_CLAUSE c FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_product' ORDER BY CONSTRAINT_NAME`, [schema])
    return Object.fromEntries((rows as any[]).map(r => [String(r.k), String(r.c)]))
  }
  /** O CHECK da 087 está lá, com o domínio binário P/M/C/S (texto como o MariaDB o devolve). */
  const hasDomain = (clause: string | undefined) => !!clause && /utf8mb4_bin/i.test(clause)
    && ["'P'", "'M'", "'C'", "'S'"].every(k => clause.includes(k))
  /** Retrato dos DADOS: id, kind (em hexa, para pegar caixa) e deleted, em ordem. */
  const data = async (schema: string) => {
    const [rows] = await conn.query<any[]>(`SELECT id, HEX(kind) hk, deleted FROM \`${schema}\`.tb_product ORDER BY id`)
    return JSON.stringify(rows)
  }

  try {
    console.log('A FK do tb_product (para tb_institution) foi OMITIDA de propósito: a 087 só toca o kind.')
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
      const tag = mode === 'estrito' ? 'x' : 's'
      const S = `${PREFIX}${RUN}_${tag}_${process.pid}`

      // 1. dados já gravados (P, M, S; vivos e excluídos)
      await build(S)
      await product(1, 'P'); await product(2, 'M'); await product(3, 'S'); await product(4, 'P', 'S'); await product(5, 'S', 'S')
      await conn.query('SET SESSION foreign_key_checks = 1')
      await conn.query(`INSERT INTO zz_child (id, tb_institution_id) VALUES (1, ?), (2, ?)`, [INST, INST])
      const before = await data(S)
      await apply(S)
      const [[child]] = await conn.query<any[]>(`SELECT COUNT(*) n FROM zz_child`) as any
      const [fk] = await conn.query<any[]>(
        `SELECT CONSTRAINT_NAME k FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND REFERENCED_TABLE_NAME = 'tb_product'`, [S])
      check(`[${mode}] 1. com a FK da filha ligada, a 087 aplica, as 2 linhas da filha ficam e a FK segue lá`,
        Number(child.n) === 2 && (fk as any[]).length === 1, [child.n, fk])
      const ck1 = await checks(S)
      check(`[${mode}] 1. a 087 aplica sobre P/M/S gravados sem perder nem mudar linha`, (await data(S)) === before)
      check(`[${mode}] 1. o ${CK_PRODUCT_KIND} existe com o domínio binário P/M/C/S (e é o único CHECK do tb_product)`,
        Object.keys(ck1).length === 1 && hasDomain(ck1[CK_PRODUCT_KIND]), ck1)

      // 2. aceita
      const acceptP = await errOf(() => product(10, 'P'))
      const acceptM = await errOf(() => product(11, 'M'))
      const acceptC = await errOf(() => product(12, 'C'))
      const acceptS = await errOf(() => product(13, 'S'))
      const acceptDefault = await errOf(() => product(14, null))
      const [[d14]] = await conn.query<any[]>(`SELECT kind FROM tb_product WHERE id = 14`) as any
      const acceptUpdate = await errOf(() => conn.query(`UPDATE tb_product SET kind = 'C' WHERE id = 1`))
      check(`[${mode}] 2. aceita INSERT de P, M, C e S`,
        [acceptP, acceptM, acceptC, acceptS].every(r => r === 'ACEITOU'), [acceptP, acceptM, acceptC, acceptS])
      check(`[${mode}] 2. INSERT sem kind nasce P (DEFAULT da 019) e passa pelo CHECK`, acceptDefault === 'ACEITOU' && d14?.kind === 'P',
        [acceptDefault, d14?.kind])
      check(`[${mode}] 2. aceita UPDATE de P para C`, acceptUpdate === 'ACEITOU', acceptUpdate)

      // 3. recusa
      const want = `4025:${CK_PRODUCT_KIND}`
      const refuseX = await errOf(() => product(20, 'X'))
      const refuseLower = await errOf(() => product(21, 'c'))
      const refuseEmpty = await errOf(() => product(22, ''))
      const refuseUpdate = await errOf(() => conn.query(`UPDATE tb_product SET kind = 'x' WHERE id = 2`))
      check(`[${mode}] 3. recusa INSERT de 'X' (${want})`, refuseX === want, refuseX)
      check(`[${mode}] 3. recusa INSERT de 'c' minúsculo — CHECK binário (${want})`, refuseLower === want, refuseLower)
      check(`[${mode}] 3. recusa INSERT de '' (${want})`, refuseEmpty === want, refuseEmpty)
      check(`[${mode}] 3. recusa UPDATE para 'x' (${want})`, refuseUpdate === want, refuseUpdate)
      const [[n3]] = await conn.query<any[]>(`SELECT COUNT(*) n FROM tb_product WHERE id IN (20, 21, 22)`) as any
      const [[k2]] = await conn.query<any[]>(`SELECT HEX(kind) hk FROM tb_product WHERE id = 2`) as any
      check(`[${mode}] 3. nada do recusado ficou gravado (nenhuma linha 20-22; a 2 segue M)`,
        Number(n3.n) === 0 && k2?.hk === '4D', [n3.n, k2?.hk])

      // 4. reexecução
      const afterFirst = await data(S)
      const rerun = await errOf(() => apply(S))
      const ck4 = await checks(S)
      check(`[${mode}] 4. reexecução sem erro, um CHECK só com o mesmo texto, dados iguais`,
        rerun === 'ACEITOU' && JSON.stringify(ck4) === JSON.stringify(ck1) && (await data(S)) === afterFirst, [rerun, ck4])
      await conn.query(`DROP DATABASE IF EXISTS \`${S}\``)

      // 5. estado parcial: um ck_product_kind ANTERIOR com outro domínio (P/M/S) é trocado pelo da 087
      const O = `${PREFIX}${RUN}_${tag}o_${process.pid}`
      await build(O)
      await product(1, 'P'); await product(2, 'S')
      await conn.query(`ALTER TABLE tb_product ADD CONSTRAINT \`${CK_PRODUCT_KIND}\` CHECK (\`kind\` IN ('P', 'M', 'S'))`)
      const oldRefusesC = await errOf(() => product(3, 'C'))
      const partialRun = await errOf(() => apply(O))
      const ck5 = await checks(O)
      const afterPartialC = await errOf(() => product(4, 'C'))
      check(`[${mode}] 5. um CHECK anterior de mesmo nome (P/M/S) é trocado pelo da 087 e o C passa a entrar`,
        oldRefusesC === want && partialRun === 'ACEITOU' && Object.keys(ck5).length === 1 && hasDomain(ck5[CK_PRODUCT_KIND])
          && afterPartialC === 'ACEITOU', [oldRefusesC, partialRun, ck5, afterPartialC])

      // 6. o que pararia o ALTER para no passo 0, com nada mudado
      for (const [label, bad] of [["'X'", 'X'], ["'c' minúsculo", 'c']] as const) {
        await build(O)
        await product(1, 'P'); await product(2, 'S'); await product(3, bad)
        const snapshot = await data(O)
        const stopped = await errOf(() => apply(O))
        const ck6 = await checks(O)
        check(`[${mode}] 6. linha com ${label}: a 087 PARA no passo 0 (4025, ck_087_product_kind_in_domain), antes do DDL, com nada mudado`,
          stopped === '4025:ck_087_product_kind_in_domain' && Object.keys(ck6).length === 0 && (await data(O)) === snapshot,
          [stopped, ck6])
        await conn.query(`UPDATE tb_product SET kind = 'C' WHERE id = 3`)
        const fixed = await errOf(() => apply(O))
        check(`[${mode}] 6. corrigida a linha (${label} → C), a 087 completa`, fixed === 'ACEITOU' && hasDomain((await checks(O))[CK_PRODUCT_KIND]),
          fixed)
      }
      await conn.query(`DROP DATABASE IF EXISTS \`${O}\``)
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
        `SELECT SCHEMA_NAME s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'zz\\_tmp\\_e11\\_%'`)
      const rows = left as any[]
      console.log(`\nSchemas zz_tmp_e11_* sobrando: ${rows.length}${rows.length ? ` (${rows.map(r => r.s).join(', ')})` : ''}`)
      if (rows.length) ok = false
    } catch (e: any) {
      console.log(`\nSchemas zz_tmp_e11_* sobrando: NÃO CONFERIDO (${e?.message ?? e}) — conferir à mão`)
      ok = false
    } finally {
      clean?.release()
      await pool.end()
    }
  }
  console.log(ok ? '\nPROVA 087: TUDO OK' : '\nPROVA 087: FALHOU')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('[prove-087] FALHA:', err); process.exit(1) })
