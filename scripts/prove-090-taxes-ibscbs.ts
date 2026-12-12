/**
 * PROVA da migration 090 (registro da reforma tributária do estabelecimento, `tb_taxes_ibscbs`, e o elo da regra — passo
 * setes-api:IBS.E10.P2, tarefa T2) em SCHEMAS DESCARTÁVEIS (prefixo `zz_tmp_e10_`). Ficha: Vault,
 * projetos/setes-api/SUBJECT/FATURAMENTO/ficha-ibs-e10-p2-registro-da-reforma.md, mudança 2.
 *
 * Estado de partida = o de HOJE, no molde do prove-086: a regra (025) e a peça `tb_tax_rule_ibscbs` (083) montadas a partir dos
 * `CREATE TABLE` TAL COMO ESTÃO, menos as FK para o `setes_central` (as da 025/083 não mudam aqui), e a 086 aplicada do arquivo. A 090
 * é lida do arquivo e aplicada pelo MESMO quebrador de comandos do executor (`splitStatements`); a FK da 090 ao catálogo central
 * (`setes_central.tb_tax_ibscbs_classification`) é a REAL — o central só é LIDO — e por isso as peças de prova usam códigos que
 * existem nele: `000001`, um código cujo nome oficial (linha de maior `valid_from` não excluída e presente) passa de 100 CARACTERES
 * (o `LEFT(name, 100)` da A-CLS5 provado ao vivo) e um terceiro código qualquer.
 *
 * Roda tudo DUAS vezes, uma por modo de sessão montado a partir do modo do servidor (impresso; é o que o boot usa — o executor não liga
 * o modo estrito): SEM modo estrito e COM `STRICT_ALL_TABLES`. Em cada modo:
 *  1. dados já gravados: duas institutions; na matriz, dois códigos (um em duas regras), regra apagada com peça viva, regra viva com
 *     peça apagada e regra sem peça; na filial, o MESMO id de regra da matriz e um código só;
 *  2. aplica a 090: um registro por (estabelecimento, código) das peças vivas de regras vivas, id MAX+1 por estabelecimento em ordem de
 *     código, descrição pela A-CLS5, nenhum registro de outro estabelecimento, nenhuma filha de diferimento; cada regra viva com peça
 *     viva aponta para o registro do SEU estabelecimento com o código que tinha na peça; regra apagada, peça apagada e regra sem peça
 *     ficam sem elo; a peça não muda;
 *  3. forma: a coluna velha saiu, o elo é `int(11)` anulável, índice e FK composta `fk_tax_rule_taxes_ibscbs`, as PKs e os 3 CHECK;
 *  4. reexecução: nenhum erro e nada muda (forma e dados);
 *  5. a FK composta recusa o elo para o registro de OUTRO estabelecimento (1452) e a filha sem o registro do par (1452);
 *  6. os CHECK recusam tributo fora do domínio e minúsculo, percentual 0 e acima de 100 (4025, pelo nome), e aceitam o domínio;
 *  7. estado parcial (processo morto depois de QUALQUER comando da 090 — DDL não é transacional): a 090 inteira de novo completa, com
 *     a forma final e os mesmos registros e elos, a partir de cada corte;
 *  8. `tb_taxes_id` preenchido (o valor seria órfão) PARA no passo 0 pelo nome da causa (4025), com nada mudado; corrigida a causa, a
 *     090 completa;
 *  9. a conferência final falha alto pelo nome: registro com descrição vazia e regra com elo para registro de outro código.
 * Apaga os schemas de prova no fim (inclusive em falha), e só os do prefixo `zz_tmp_e10_`. NUNCA escreve em `setes_central` nem em
 * schema de cliente.
 *
 * Uso (na pasta do setes-api, com o .env do servidor de dev):
 *   npx tsx --require tsconfig-paths/register scripts/prove-090-taxes-ibscbs.ts
 */
import fs from 'fs'
import path from 'path'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'

const SQL = (f: string) => path.join(__dirname, '..', 'src', 'migrations', 'sql', f)
const M025 = SQL('025_tax_rule_family.sql')
const M083 = SQL('083_ibscbs_merchandise_classification.sql')
const M086 = SQL('086_tax_rule_institution_key.sql')
const M090 = SQL('090_taxes_ibscbs.sql')
const PREFIX = 'zz_tmp_e10_'
const RUN = Date.now().toString(36)                    // marca da rodada no nome dos schemas (sem sentido de data)
const A = 901001, B = 901002                           // institutions de prova (matriz, filial)

/** O `CREATE TABLE IF NOT EXISTS \`<t>\` ( … ) …;` de um arquivo, sem as linhas de FK para o setes_central (molde prove-086). */
function createWithoutCentral(file: string, table: string): string {
  const sql = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
  if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado em ${path.basename(file)}`)
  const body = sql.slice(start, sql.indexOf(';', start))
  const lines = body.split('\n')
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/setes_central/.test(l)) {
      if (/^\s*REFERENCES/.test(l) && kept.length && /FOREIGN KEY/.test(kept[kept.length - 1])) kept.pop()
      continue
    }
    kept.push(l)
  }
  const close = kept.findIndex(l => /^\)/.test(l.trim()))
  if (close > 0) kept[close - 1] = kept[close - 1].replace(/,\s*$/, '')
  return kept.join('\n')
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
  const m086 = splitStatements(fs.readFileSync(M086, 'utf8'))
  const m090 = splitStatements(fs.readFileSync(M090, 'utf8'))
  const apply = async (schema: string, statements = m090) => {
    await conn.query(`USE \`${schema}\``)
    for (const st of statements) await conn.query(st)
  }

  /** Schema no estado de hoje: 025 (regra) + 083 (peça) sem as FK centrais, a 029 (direction) e a 086 aplicada. */
  const build = async (schema: string) => {
    if (!schema.startsWith(PREFIX)) throw new Error(`schema de prova fora do prefixo: ${schema}`)
    await conn.query(`DROP DATABASE IF EXISTS \`${schema}\``)
    await conn.query(`CREATE DATABASE \`${schema}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    if (!created.includes(schema)) created.push(schema)
    await conn.query(`USE \`${schema}\``)
    for (const t of ['tb_tax_rule', 'tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins',
                     'tb_tax_rule_ii']) await conn.query(createWithoutCentral(M025, t))
    await conn.query(createWithoutCentral(M083, 'tb_tax_rule_ibscbs'))
    await conn.query(`ALTER TABLE tb_tax_rule MODIFY COLUMN direction char(1) NOT NULL DEFAULT 'S'`)
    for (const st of m086) await conn.query(st)
  }

  const rule = (id: number, inst: number, deleted = 'N') => conn.query(
    `INSERT INTO tb_tax_rule (id, tb_institution_id, ncm, origin, final_consumer, simples, st, purpose, direction, tb_cfop_id,
       created_at, updated_at, deleted) VALUES (?, ?, '22021000', '0', 'N', 'N', 'N', '0', 'S', '5102', NOW(), NOW(), ?)`,
    [id, inst, deleted])
  const piece = (id: number, inst: number, code: string, deleted = 'N') => conn.query(
    `INSERT INTO tb_tax_rule_ibscbs (id, tb_institution_id, classification_code, created_at, updated_at, deleted)
     VALUES (?, ?, ?, NOW(), NOW(), ?)`, [id, inst, code, deleted])

  /** Retrato da FORMA do que a 090 toca. */
  const shape = async (schema: string) => {
    const [col] = await conn.query<any[]>(
      `SELECT COLUMN_NAME c, COLUMN_TYPE y, IS_NULLABLE n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_tax_rule' AND COLUMN_NAME IN ('tb_taxes_id', 'tb_taxes_ibscbs_id')`, [schema])
    const [pk] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, INDEX_NAME i, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) c FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('tb_taxes_ibscbs', 'tb_taxes_ibscbs_deferral', 'tb_tax_rule')
          AND INDEX_NAME IN ('PRIMARY', 'idx_taxes_ibscbs_institution', 'idx_tax_rule_taxes_ibscbs')
        GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`, [schema])
    const [fk] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, CONSTRAINT_NAME k, GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION) c,
              REFERENCED_TABLE_SCHEMA rs, REFERENCED_TABLE_NAME rt, GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION) r
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
          AND TABLE_NAME IN ('tb_taxes_ibscbs', 'tb_taxes_ibscbs_deferral', 'tb_tax_rule')
        GROUP BY TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME ORDER BY TABLE_NAME, CONSTRAINT_NAME`,
      [schema])
    const [ck] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, CONSTRAINT_NAME k, CHECK_CLAUSE c FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME IN ('tb_taxes_ibscbs', 'tb_taxes_ibscbs_deferral') ORDER BY CONSTRAINT_NAME`,
      [schema])
    return {
      // ordenado aqui (ordem binária), e não pelo ORDER BY da colação do information_schema
      col: (col as any[]).map(r => `${r.c} ${r.y} ${r.n === 'NO' ? 'NOT NULL' : 'NULL'}`).sort(),
      idx: (pk as any[]).map(r => `${r.t}.${r.i}(${r.c})`).sort(),
      fk: (fk as any[]).map(r => `${r.t}.${r.k}(${r.c})->${r.rs === schema ? '' : `${r.rs}.`}${r.rt}(${r.r})`).sort(),
      ck: (ck as any[]).map(r => `${r.t}.${r.k}: ${r.c}`).sort(),
    }
  }
  const q = async (sql: string) => ((await conn.query<any[]>(sql))[0] as unknown[])
  /** As peças `tb_tax_rule_ibscbs`, com os instantes (a 090 não as toca). */
  const piecesOf = async (schema: string) => JSON.stringify(await q(
    `SELECT id, tb_institution_id, classification_code, deleted, created_at, updated_at
       FROM \`${schema}\`.tb_tax_rule_ibscbs ORDER BY tb_institution_id, id`))
  /** Retrato dos DADOS: registros (sem os instantes), filhas, elos das regras e peças. */
  const data = async (schema: string) => {
    return JSON.stringify({
      reg: await q(`SELECT id, tb_institution_id, description, classification_code, deleted FROM \`${schema}\`.tb_taxes_ibscbs
                     ORDER BY tb_institution_id, id`),
      dif: await q(`SELECT COUNT(*) n FROM \`${schema}\`.tb_taxes_ibscbs_deferral`),
      rule: await q(`SELECT id, tb_institution_id, tb_taxes_ibscbs_id, deleted FROM \`${schema}\`.tb_tax_rule
                      ORDER BY tb_institution_id, id`),
      piece: JSON.parse(await piecesOf(schema)),
    })
  }

  try {
    console.log('As FK da 025/083 para o setes_central foram OMITIDAS de propósito (a 090 não as toca); a FK da 090 ao catálogo é a REAL.')
    // Códigos reais do catálogo central (só leitura), e a descrição que a A-CLS5 manda gravar, calculada aqui por conta própria
    const nameOf = async (code: string): Promise<string | null> => {
      const [rows] = await conn.query<any[]>(
        `SELECT name FROM setes_central.tb_tax_ibscbs_classification_validity
          WHERE code = ? AND deleted = 'N' AND absent_since_version IS NULL ORDER BY valid_from DESC LIMIT 1`, [code])
      return (rows as any[])[0]?.name ?? null
    }
    const [[longRow]] = await conn.query<any[]>(
      `SELECT v.code FROM setes_central.tb_tax_ibscbs_classification_validity v
        WHERE v.deleted = 'N' AND v.absent_since_version IS NULL AND CHAR_LENGTH(v.name) > 100
          AND v.valid_from = (SELECT MAX(w.valid_from) FROM setes_central.tb_tax_ibscbs_classification_validity w
                               WHERE w.code = v.code AND w.deleted = 'N' AND w.absent_since_version IS NULL)
        ORDER BY v.code LIMIT 1`) as any
    const C1 = '000001'
    const CL = String(longRow?.code ?? '')
    const [[thirdRow]] = await conn.query<any[]>(
      `SELECT code FROM setes_central.tb_tax_ibscbs_classification WHERE code NOT IN (?, ?) ORDER BY code LIMIT 1`, [C1, CL]) as any
    const C3 = String(thirdRow?.code ?? '')
    const nameC1 = await nameOf(C1)
    const nameCL = await nameOf(CL)
    const cut100 = (s: string) => [...s].slice(0, 100).join('')
    check(`pré: códigos reais do central — ${C1}, ${CL} (nome de ${nameCL ? [...nameCL].length : '?'} caracteres) e ${C3}`,
      !!nameC1 && !!nameCL && [...nameCL].length > 100 && /^\d{6}$/.test(C3) && C1 < CL && C1 !== C3 && CL !== C3,
      { C1, CL, C3, nameC1: !!nameC1 })
    const descC1 = cut100(nameC1 ?? '')
    const descCL = cut100(nameCL ?? '')

    const [[srv]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
    const serverModes = String(srv.m ?? '').split(',').filter(Boolean)
    console.log(`Modo do servidor (o que o boot do setes-api usa): '${serverModes.join(',')}'`)
    const MODES = {
      'sem estrito': serverModes.filter(x => x !== 'STRICT_TRANS_TABLES' && x !== 'STRICT_ALL_TABLES'),
      estrito: [...serverModes.filter(x => x !== 'STRICT_ALL_TABLES'), 'STRICT_ALL_TABLES'],
    }

    /** Os dados de partida (depois da 086, antes da 090). */
    const seed = async () => {
      await rule(1, A); await piece(1, A, C1)
      await rule(2, A); await piece(2, A, C1)            // o mesmo código em duas regras: um registro só
      await rule(3, A); await piece(3, A, CL)            // segundo código na matriz
      await rule(4, A, 'S'); await piece(4, A, C3)       // regra apagada com peça viva: sem registro, sem elo
      await rule(5, A); await piece(5, A, C3, 'S')       // peça apagada: sem registro, sem elo
      await rule(6, A)                                   // regra sem peça
      await rule(1, B); await piece(1, B, CL)            // filial: o MESMO id 1 da matriz, outro código
      await rule(10, B); await piece(10, B, CL)
    }

    let finalShape: Awaited<ReturnType<typeof shape>> | null = null
    let finalData = ''
    for (const mode of ['sem estrito', 'estrito'] as const) {
      await conn.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      const [[m]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
      console.log(`\n=== modo ${mode}: sql_mode = '${m.m}' ===`)
      const strict = /STRICT_(TRANS|ALL)_TABLES/.test(String(m.m))
      check(`[${mode}] 0. a sessão está ${mode === 'estrito' ? 'COM' : 'SEM'} modo estrito`, mode === 'estrito' ? strict : !strict, m.m)
      const tag = mode === 'estrito' ? 'x' : 's'
      const S = `${PREFIX}${RUN}_${tag}_${process.pid}`

      // 1. estado de hoje com dados
      await build(S)
      await seed()
      const pieceBefore = await piecesOf(S)

      // 2. aplica a 090
      await apply(S)
      const [reg] = await conn.query<any[]>(
        `SELECT id, tb_institution_id i, description d, classification_code c, deleted x FROM \`${S}\`.tb_taxes_ibscbs
          ORDER BY tb_institution_id, id`)
      const regs = (reg as any[]).map(r => `${r.i}:${r.id}:${r.c}:${r.x}`)
      check(`[${mode}] 2. registros: matriz 1=${C1} e 2=${CL} (MAX+1 em ordem de código), filial 1=${CL}; nenhum ${C3}`,
        JSON.stringify(regs) === JSON.stringify([`${A}:1:${C1}:N`, `${A}:2:${CL}:N`, `${B}:1:${CL}:N`]), regs)
      const byKey = Object.fromEntries((reg as any[]).map(r => [`${r.i}:${r.id}`, String(r.d)]))
      check(`[${mode}] 2. descrição pela A-CLS5: o nome oficial de ${C1}`, byKey[`${A}:1`] === descC1, byKey[`${A}:1`])
      check(`[${mode}] 2. … e o de ${CL} cortado em 100 caracteres (LEFT(name, 100)), nas duas institutions`,
        byKey[`${A}:2`] === descCL && byKey[`${B}:1`] === descCL && [...descCL].length === 100, byKey[`${A}:2`])
      const [[dif]] = await conn.query<any[]>(`SELECT COUNT(*) n FROM \`${S}\`.tb_taxes_ibscbs_deferral`) as any
      check(`[${mode}] 2. nenhuma filha de diferimento (a peça não tinha)`, Number(dif.n) === 0, dif)
      const [links] = await conn.query<any[]>(
        `SELECT id, tb_institution_id i, tb_taxes_ibscbs_id l FROM \`${S}\`.tb_tax_rule ORDER BY tb_institution_id, id`)
      const link = (links as any[]).map(r => `${r.i}:${r.id}->${r.l ?? 'NULL'}`)
      check(`[${mode}] 2. elos: matriz 1 e 2 → 1, 3 → 2; regra apagada (4), peça apagada (5) e sem peça (6) sem elo; filial 1 e 10 → 1`,
        JSON.stringify(link) === JSON.stringify([`${A}:1->1`, `${A}:2->1`, `${A}:3->2`, `${A}:4->NULL`, `${A}:5->NULL`, `${A}:6->NULL`,
                                                 `${B}:1->1`, `${B}:10->1`]), link)
      const [[same]] = await conn.query<any[]>(
        `SELECT COUNT(*) n, SUM(t.classification_code = p.classification_code AND t.tb_institution_id = r.tb_institution_id) ok
           FROM \`${S}\`.tb_tax_rule r
           JOIN \`${S}\`.tb_tax_rule_ibscbs p ON p.id = r.id AND p.tb_institution_id = r.tb_institution_id
           JOIN \`${S}\`.tb_taxes_ibscbs t ON t.id = r.tb_taxes_ibscbs_id AND t.tb_institution_id = r.tb_institution_id`) as any
      check(`[${mode}] 2. cada regra ligada aponta para o registro do SEU estabelecimento com o código da SUA peça (5 de 5)`,
        Number(same.n) === 5 && Number(same.ok) === 5, same)
      check(`[${mode}] 2. a peça tb_tax_rule_ibscbs não mudou (linhas, códigos, instantes)`,
        (await piecesOf(S)) === pieceBefore)

      // 3. forma
      const s1 = await shape(S)
      check(`[${mode}] 3. a coluna velha saiu; o elo é int(11) anulável`,
        JSON.stringify(s1.col) === JSON.stringify(['tb_taxes_ibscbs_id int(11) NULL']), s1.col)
      check(`[${mode}] 3. PKs e índices: registro (id, institution) + (institution, id); filha (id, institution, tax); elo (elo, institution)`,
        JSON.stringify(s1.idx) === JSON.stringify([
          'tb_tax_rule.PRIMARY(id,tb_institution_id)', 'tb_tax_rule.idx_tax_rule_taxes_ibscbs(tb_taxes_ibscbs_id,tb_institution_id)',
          'tb_taxes_ibscbs.PRIMARY(id,tb_institution_id)', 'tb_taxes_ibscbs.idx_taxes_ibscbs_institution(tb_institution_id,id)',
          'tb_taxes_ibscbs_deferral.PRIMARY(id,tb_institution_id,tax)']), s1.idx)
      check(`[${mode}] 3. FKs: elo composto ao registro, filha composta ao registro, registro ao catálogo central`,
        JSON.stringify(s1.fk) === JSON.stringify([
          'tb_tax_rule.fk_tax_rule_taxes_ibscbs(tb_taxes_ibscbs_id,tb_institution_id)->tb_taxes_ibscbs(id,tb_institution_id)',
          'tb_taxes_ibscbs.fk_taxes_ibscbs_classification(classification_code)->setes_central.tb_tax_ibscbs_classification(code)',
          'tb_taxes_ibscbs_deferral.fk_taxes_ibscbs_deferral_parent(id,tb_institution_id)->tb_taxes_ibscbs(id,tb_institution_id)']),
        s1.fk)
      check(`[${mode}] 3. os 3 CHECK presentes pelo nome`,
        JSON.stringify(s1.ck.map(c => c.split(':')[0])) === JSON.stringify([
          'tb_taxes_ibscbs.ck_taxes_ibscbs_code', 'tb_taxes_ibscbs_deferral.ck_taxes_ibscbs_deferral_rate',
          'tb_taxes_ibscbs_deferral.ck_taxes_ibscbs_deferral_tax']), s1.ck)
      for (const c of s1.ck) console.log(`     corpo gravado — ${c}`)
      if (finalShape) {
        // os schemas mudam de nome; a forma é comparada sem o schema
        check(`[${mode}] 3. a mesma forma do outro modo`, JSON.stringify(s1) === JSON.stringify(finalShape), s1)
      }
      finalShape = s1

      // 4. reexecução
      const d1 = await data(S)
      const rerun = await errOf(() => apply(S))
      check(`[${mode}] 4. reexecução: nenhum erro`, rerun === 'ACEITOU', rerun)
      check(`[${mode}] 4. … e nada mudou (forma e dados)`, JSON.stringify(await shape(S)) === JSON.stringify(s1) && (await data(S)) === d1)
      finalData = JSON.stringify({ reg: JSON.parse(d1).reg, rule: JSON.parse(d1).rule })

      // 5. a FK composta: elo para registro de OUTRO estabelecimento (o 2 só existe na matriz) e filha sem o registro do par
      await conn.query(`USE \`${S}\``)
      const cross = await errOf(() => conn.query(`UPDATE tb_tax_rule SET tb_taxes_ibscbs_id = 2 WHERE id = 10 AND tb_institution_id = ?`, [B]))
      check(`[${mode}] 5. elo da regra da filial para o registro 2 (só da matriz): recusado pela FK (1452)`, cross.startsWith('1452:'), cross)
      const orphanDif = await errOf(() => conn.query(
        `INSERT INTO tb_taxes_ibscbs_deferral (id, tb_institution_id, tax, rate, created_at, updated_at, deleted)
         VALUES (2, ?, 'C', 10, NOW(), NOW(), 'N')`, [B]))
      check(`[${mode}] 5. diferimento do registro 2 na filial (que não o tem): recusado pela FK (1452)`, orphanDif.startsWith('1452:'), orphanDif)

      // 6. os CHECK
      const dif6 = (tax: string, rate: string) => errOf(() => conn.query(
        `INSERT INTO tb_taxes_ibscbs_deferral (id, tb_institution_id, tax, rate, created_at, updated_at, deleted)
         VALUES (1, ?, ?, ${rate}, NOW(), NOW(), 'N')`, [A, tax]))
      check(`[${mode}] 6. tributo 'X': recusado (4025, ck_taxes_ibscbs_deferral_tax)`,
        (await dif6('X', '10')) === '4025:ck_taxes_ibscbs_deferral_tax', await dif6('X', '10'))
      check(`[${mode}] 6. tributo 'u' minúsculo: recusado (CHECK binário)`,
        (await dif6('u', '10')) === '4025:ck_taxes_ibscbs_deferral_tax', await dif6('u', '10'))
      check(`[${mode}] 6. percentual 0: recusado (4025, ck_taxes_ibscbs_deferral_rate)`,
        (await dif6('C', '0')) === '4025:ck_taxes_ibscbs_deferral_rate', await dif6('C', '0'))
      check(`[${mode}] 6. percentual 100.0001: recusado (4025, ck_taxes_ibscbs_deferral_rate)`,
        (await dif6('C', '100.0001')) === '4025:ck_taxes_ibscbs_deferral_rate', await dif6('C', '100.0001'))
      const okU = await dif6('U', '0.0001'), okM = await dif6('M', '100'), okC = await dif6('C', '33.3333')
      check(`[${mode}] 6. U 0.0001, M 100 e C 33.3333: aceitos`, okU === 'ACEITOU' && okM === 'ACEITOU' && okC === 'ACEITOU',
        { okU, okM, okC })
      const badCode = await errOf(() => conn.query(
        `INSERT INTO tb_taxes_ibscbs (id, tb_institution_id, description, classification_code, created_at, updated_at, deleted)
         VALUES (9, ?, 'x', '00001A', NOW(), NOW(), 'N')`, [A]))
      check(`[${mode}] 6. código fora da forma (00001A): recusado (CHECK de formato ou FK ao catálogo)`,
        badCode === '4025:ck_taxes_ibscbs_code' || badCode.startsWith('1452:'), badCode)
      console.log(`     (código fora da forma recusado por: ${badCode})`)

      // 7. estado parcial: processo morto depois de QUALQUER comando da 090 → a 090 inteira de novo completa
      const P = `${PREFIX}${RUN}_${tag}p_${process.pid}`
      const failedCuts: Array<{ k: number; why: string }> = []
      for (let k = 1; k < m090.length; k++) {
        await build(P)
        await seed()
        const partialRun = await errOf(() => apply(P, m090.slice(0, k)))
        if (partialRun !== 'ACEITOU') { failedCuts.push({ k, why: `parte da 090: ${partialRun}` }); continue }
        const resumed = await errOf(() => apply(P))
        if (resumed !== 'ACEITOU') { failedCuts.push({ k, why: `090 inteira: ${resumed}` }); continue }
        const sp = await shape(P)
        if (JSON.stringify(sp) !== JSON.stringify(s1)) { failedCuts.push({ k, why: 'forma diferente da final' }); continue }
        const dp = JSON.parse(await data(P))
        if (JSON.stringify({ reg: dp.reg, rule: dp.rule }) !== finalData) failedCuts.push({ k, why: 'registros ou elos diferentes' })
      }
      await conn.query(`DROP DATABASE IF EXISTS \`${P}\``)
      check(`[${mode}] 7. a 090 completa a partir de cada um dos ${m090.length - 1} estados parciais (forma final, mesmos registros e elos)`,
        failedCuts.length === 0, failedCuts)

      // 8. tb_taxes_id preenchido PARA no passo 0, antes de qualquer DDL, pelo nome da causa; nada muda
      const O = `${PREFIX}${RUN}_${tag}o_${process.pid}`
      const untouched = async (schema: string) => {
        const [[t]] = await conn.query<any[]>(
          `SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE 'tb\\_taxes\\_ibscbs%'`, [schema]) as any
        const sh = await shape(schema)
        return Number(t.n) === 0 && JSON.stringify(sh.col) === JSON.stringify(['tb_taxes_id int(11) NULL'])
      }
      for (const filled of [7, 0]) {
        await build(O)
        await seed()
        await conn.query(`UPDATE tb_tax_rule SET tb_taxes_id = ? WHERE id = 1 AND tb_institution_id = ?`, [filled, A])
        const probeRun = await errOf(() => apply(O))
        check(`[${mode}] 8. tb_taxes_id = ${filled}: a 090 PARA no passo 0 (4025, ck_090_old_link_empty), antes de qualquer DDL`,
          probeRun === '4025:ck_090_old_link_empty' && await untouched(O), probeRun)
        const [[kept]] = await conn.query<any[]>(`SELECT tb_taxes_id v FROM \`${O}\`.tb_tax_rule WHERE id = 1 AND tb_institution_id = ?`, [A]) as any
        check(`[${mode}] 8. … e o valor continua lá (nada apagado)`, Number(kept.v) === filled, kept)
      }
      await conn.query(`USE \`${O}\``)
      await conn.query(`UPDATE tb_tax_rule SET tb_taxes_id = NULL WHERE id = 1 AND tb_institution_id = ?`, [A])
      const fixedRun = await errOf(() => apply(O))
      check(`[${mode}] 8. … corrigida a causa, a 090 completa com a forma final`,
        fixedRun === 'ACEITOU' && JSON.stringify(await shape(O)) === JSON.stringify(s1), fixedRun)

      // 9. a conferência final falha alto pelo nome
      //    9a. registro com descrição vazia (gravado entre um corte e a reexecução)
      await build(O)
      await seed()
      const createReg = m090.findIndex(st => st.startsWith('CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs` ('))
      await apply(O, m090.slice(0, createReg + 1))
      await conn.query(`INSERT INTO tb_taxes_ibscbs (id, tb_institution_id, description, classification_code, created_at, updated_at, deleted)
                        VALUES (1, ?, '', ?, NOW(), NOW(), 'N')`, [A, C3])
      const emptyRun = await errOf(() => apply(O))
      check(`[${mode}] 9a. registro com descrição vazia: a conferência final PARA (4025, ck_090_description_filled)`,
        emptyRun === '4025:ck_090_description_filled', emptyRun)
      //    9b. regra com elo para registro de outro código (a reexecução confere)
      await build(O)
      await seed()
      await apply(O)
      await conn.query(`UPDATE tb_tax_rule SET tb_taxes_ibscbs_id = 2 WHERE id = 1 AND tb_institution_id = ?`, [A])
      const wrongRun = await errOf(() => apply(O))
      check(`[${mode}] 9b. regra com elo para registro de outro código: a conferência final PARA (4025, ck_090_link_same_code)`,
        wrongRun === '4025:ck_090_link_same_code', wrongRun)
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
        `SELECT SCHEMA_NAME s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'zz\\_tmp\\_e10\\_%'`)
      const rows = left as any[]
      console.log(`\nSchemas zz_tmp_e10_* sobrando: ${rows.length}${rows.length ? ` (${rows.map(r => r.s).join(', ')})` : ''}`)
      if (rows.length) ok = false
    } catch (e: any) {
      console.log(`\nSchemas zz_tmp_e10_* sobrando: NÃO CONFERIDO (${e?.message ?? e}) — conferir à mão`)
      ok = false
    } finally {
      clean?.release()
      await pool.end()
    }
  }
  console.log(ok ? '\nPROVA 090: TUDO OK' : '\nPROVA 090: FALHOU')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('[prove-090] FALHA:', err); process.exit(1) })
