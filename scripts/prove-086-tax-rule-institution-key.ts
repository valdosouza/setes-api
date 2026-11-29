/**
 * PROVA da migration 086 (regra de tributação com a institution na CHAVE — PM-30, passo setes-api:GRUPO.E7.P2, tarefa T1) em
 * SCHEMAS DESCARTÁVEIS (prefixo `zz_tmp_e7_`), com as 7 tabelas da família no estado de HOJE, montadas a partir dos `CREATE TABLE`
 * da 025 e da 083 TAL COMO ESTÃO, menos as FK para o `setes_central` (a prova é da chave; as FK centrais — entidade, UF, desoneração
 * e classificação de IBS/CBS — não mudam na 086 e são omitidas, o que a saída registra). A 086 é lida do arquivo e aplicada pelo
 * MESMO quebrador de comandos do executor (`splitStatements`).
 *
 * Roda tudo DUAS vezes, uma por modo de sessão montado de forma explícita a partir do modo do servidor (impresso; é o que o boot do
 * setes-api usa — o executor não liga o modo estrito, `src/migrations/runner.ts`): SEM modo estrito (o dev, PADROES_BANCO linha 121)
 * e COM `STRICT_ALL_TABLES`. Em cada modo:
 *  1. dados já gravados: regras e peças (todas as 6) em DUAS institutions, uma regra apagada (soft) com peças;
 *  2. aplica a 086: nenhuma linha perdida em nenhuma das 7 tabelas, e cada peça recebeu a institution da SUA regra;
 *  3. forma: PK (id, institution) na regra e nas peças (PIS/COFINS + kind), `tb_institution_id` NOT NULL nas 7, as 6 FK com o nome
 *     antigo e compostas para a regra, nenhuma trava `ck_txr_*_institution_filled` sobrando;
 *  4. reexecução: nenhum erro e nada muda (forma e dados);
 *  5. mesmo `id` de regra em duas institutions coexiste (regra e peças), e peça sem a regra do par é recusada pela FK (1452);
 *  6. estado parcial (processo morto depois de QUALQUER comando da 086 — DDL não é transacional): a 086 inteira de novo completa,
 *     com a forma final e sem perder linha, a partir de cada corte;
 *  7. o que já se sabe que pararia a 086 para no passo 0, ANTES de qualquer DDL, pelo nome da causa (4025), com nada mudado e nada
 *     apagado: peça órfã (gravada com a checagem de FK desligada; corrigida a causa, a 086 completa), regra com institution 0 e FK
 *     desconhecida apontando para a regra.
 * Apaga os schemas de prova no fim (inclusive em falha), e só os do prefixo `zz_tmp_e7_`. NUNCA escreve em `setes_central` nem em
 * schema de cliente.
 *
 * Uso (na pasta do setes-api, com o .env do servidor de dev):
 *   npx tsx --require tsconfig-paths/register scripts/prove-086-tax-rule-institution-key.ts
 */
import fs from 'fs'
import path from 'path'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'

const SQL = (f: string) => path.join(__dirname, '..', 'src', 'migrations', 'sql', f)
const M025 = SQL('025_tax_rule_family.sql')
const M083 = SQL('083_ibscbs_merchandise_classification.sql')
const M086 = SQL('086_tax_rule_institution_key.sql')
const PREFIX = 'zz_tmp_e7_'
const RUN = Date.now().toString(36)                    // marca da rodada no nome dos schemas (sem sentido de data)
const A = 900701, B = 900702, GHOST = 900799          // institutions de prova (matriz, filial) e uma que não tem regra

const PIECES = ['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins',
                'tb_tax_rule_ii', 'tb_tax_rule_ibscbs'] as const
const FAMILY = ['tb_tax_rule', ...PIECES] as const
const FK_NAME: Record<string, string> = {
  tb_tax_rule_icms: 'fk_txr_icms_rule', tb_tax_rule_icms_st: 'fk_txr_st_rule', tb_tax_rule_ipi: 'fk_txr_ipi_rule',
  tb_tax_rule_pis_cofins: 'fk_txr_piscofins_rule', tb_tax_rule_ii: 'fk_txr_ii_rule', tb_tax_rule_ibscbs: 'fk_txr_ibscbs_rule',
}

/** O `CREATE TABLE IF NOT EXISTS \`<t>\` ( … ) …;` de um arquivo, sem as linhas de FK para o setes_central. */
function createWithoutCentral(file: string, table: string): string {
  const sql = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
  if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado em ${path.basename(file)}`)
  const body = sql.slice(start, sql.indexOf(';', start))
  const lines = body.split('\n')
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    // a FK central pode ocupar duas linhas (`… FOREIGN KEY (…)` e `REFERENCES \`setes_central\`…`)
    if (/setes_central/.test(l)) {
      if (/^\s*REFERENCES/.test(l) && kept.length && /FOREIGN KEY/.test(kept[kept.length - 1])) kept.pop()
      continue
    }
    kept.push(l)
  }
  // a linha antes do `)` final não pode terminar em vírgula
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
  const apply = async (schema: string, statements = m086) => {
    await conn.query(`USE \`${schema}\``)
    for (const st of statements) await conn.query(st)
  }

  const build = async (schema: string) => {
    if (!schema.startsWith(PREFIX)) throw new Error(`schema de prova fora do prefixo: ${schema}`)
    await conn.query(`DROP DATABASE IF EXISTS \`${schema}\``)
    await conn.query(`CREATE DATABASE \`${schema}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    if (!created.includes(schema)) created.push(schema)
    await conn.query(`USE \`${schema}\``)
    for (const t of FAMILY.slice(0, 6)) await conn.query(createWithoutCentral(M025, t))
    await conn.query(createWithoutCentral(M083, 'tb_tax_rule_ibscbs'))
    // 029: direction NOT NULL DEFAULT 'S' (estado de hoje; não muda a chave)
    await conn.query(`ALTER TABLE tb_tax_rule MODIFY COLUMN direction char(1) NOT NULL DEFAULT 'S'`)
  }

  const rule = (id: number, inst: number, deleted = 'N') => conn.query(
    `INSERT INTO tb_tax_rule (id, tb_institution_id, ncm, origin, final_consumer, simples, st, purpose, direction, tb_cfop_id,
       created_at, updated_at, deleted) VALUES (?, ?, '22021000', '0', 'N', 'N', 'N', '0', 'S', '5102', NOW(), NOW(), ?)`,
    [id, inst, deleted])
  /** As 6 peças de uma regra; `inst` só vai na coluna depois da 086 (antes ela não existe). */
  const pieces = async (id: number, inst: number | null, deleted = 'N') => {
    const c = inst === null ? '' : 'tb_institution_id, '
    const v = inst === null ? [] : [inst]
    const q = inst === null ? '' : '?, '
    await conn.query(`INSERT INTO tb_tax_rule_icms (id, ${c}tb_tax_icms_nr_id, aliq, created_at, updated_at, deleted)
                      VALUES (?, ${q}'00', 18.00, NOW(), NOW(), ?)`, [id, ...v, deleted])
    await conn.query(`INSERT INTO tb_tax_rule_icms_st (id, ${c}tb_deter_base_tax_icms_st_id, created_at, updated_at, deleted)
                      VALUES (?, ${q}'4', NOW(), NOW(), ?)`, [id, ...v, deleted])
    await conn.query(`INSERT INTO tb_tax_rule_ipi (id, ${c}tb_tax_ipi_id, aliq, created_at, updated_at, deleted)
                      VALUES (?, ${q}'50', 5.00, NOW(), NOW(), ?)`, [id, ...v, deleted])
    for (const kind of ['P', 'C']) {
      await conn.query(`INSERT INTO tb_tax_rule_pis_cofins (id, ${c}kind, cst, aliq, created_at, updated_at, deleted)
                        VALUES (?, ${q}?, '01', 1.65, NOW(), NOW(), ?)`, [id, ...v, kind, deleted])
    }
    await conn.query(`INSERT INTO tb_tax_rule_ii (id, ${c}ii_aliq, created_at, updated_at, deleted)
                      VALUES (?, ${q}10.00, NOW(), NOW(), ?)`, [id, ...v, deleted])
    await conn.query(`INSERT INTO tb_tax_rule_ibscbs (id, ${c}classification_code, created_at, updated_at, deleted)
                      VALUES (?, ${q}'000001', NOW(), NOW(), ?)`, [id, ...v, deleted])
  }

  const counts = async (schema: string) => {
    const out: Record<string, number> = {}
    for (const t of FAMILY) {
      const [[r]] = await conn.query<any[]>(`SELECT COUNT(*) n FROM \`${schema}\`.\`${t}\``) as any
      out[t] = Number(r.n)
    }
    return out
  }
  /** Retrato da FORMA: colunas da PK, nulidade da coluna, FK para a regra e travas que sobraram. */
  const shape = async (schema: string) => {
    const [pk] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) c FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ? AND INDEX_NAME = 'PRIMARY' GROUP BY TABLE_NAME ORDER BY TABLE_NAME`, [schema])
    const [col] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, IS_NULLABLE n, COLUMN_TYPE y, ORDINAL_POSITION p FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'tb_institution_id' ORDER BY TABLE_NAME`, [schema])
    const [fk] = await conn.query<any[]>(
      `SELECT TABLE_NAME t, CONSTRAINT_NAME k, GROUP_CONCAT(COLUMN_NAME ORDER BY ORDINAL_POSITION) c,
              GROUP_CONCAT(REFERENCED_COLUMN_NAME ORDER BY ORDINAL_POSITION) r
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME = 'tb_tax_rule' GROUP BY TABLE_NAME, CONSTRAINT_NAME ORDER BY TABLE_NAME`,
      [schema])
    const [ck] = await conn.query<any[]>(
      `SELECT CONSTRAINT_NAME k FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME LIKE 'ck\\_txr\\_%\\_institution\\_filled'`, [schema])
    return {
      pk: Object.fromEntries((pk as any[]).map(r => [r.t, String(r.c)])),
      col: Object.fromEntries((col as any[]).map(r => [r.t, `${r.y} ${r.n === 'NO' ? 'NOT NULL' : 'NULL'}`])),
      fk: Object.fromEntries((fk as any[]).map(r => [r.t, `${r.k}(${r.c})->(${r.r})`])),
      ck: (ck as any[]).map(r => String(r.k)),
    }
  }
  /** Retrato dos DADOS: todas as linhas das 7 tabelas, em ordem. */
  const data = async (schema: string) => {
    const out: Record<string, unknown[]> = {}
    for (const t of FAMILY) {
      const [rows] = await conn.query<any[]>(`SELECT * FROM \`${schema}\`.\`${t}\` ORDER BY 1, 2`)
      out[t] = rows as unknown[]
    }
    return JSON.stringify(out)
  }

  try {
    console.log('As FK para o setes_central (entidade, UF, desoneração, classificação IBS/CBS) foram OMITIDAS de propósito: a 086 não as toca.')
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

      // 1. dados já gravados, em duas institutions
      await build(S)
      await rule(1, A); await pieces(1, null)
      await rule(2, A); await pieces(2, null)
      await rule(3, A, 'S'); await pieces(3, null, 'S')
      await rule(10, B); await pieces(10, null)
      await rule(11, B)                                   // regra sem peça nenhuma
      const before = await counts(S)
      check(`[${mode}] 1. dados gravados no estado de hoje (regra: 5, peças: 4 de cada, PIS/COFINS: 8)`,
        before.tb_tax_rule === 5 && before.tb_tax_rule_pis_cofins === 8 && before.tb_tax_rule_icms === 4, before)

      // 2. aplica a 086
      await apply(S)
      const after = await counts(S)
      check(`[${mode}] 2. nenhuma linha perdida nas 7 tabelas`, JSON.stringify(after) === JSON.stringify(before), { before, after })
      let mismatched = 0
      for (const t of PIECES) {
        const [[r]] = await conn.query<any[]>(
          `SELECT COUNT(*) n FROM \`${S}\`.\`${t}\` x LEFT JOIN \`${S}\`.tb_tax_rule r
              ON r.id = x.id AND r.tb_institution_id = x.tb_institution_id WHERE r.id IS NULL`) as any
        mismatched += Number(r.n)
      }
      check(`[${mode}] 2. cada peça recebeu a institution da SUA regra (0 peças sem a regra do par)`, mismatched === 0, mismatched)

      // 3. forma
      const s1 = await shape(S)
      const pkOk = s1.pk.tb_tax_rule === 'id,tb_institution_id' && s1.pk.tb_tax_rule_pis_cofins === 'id,tb_institution_id,kind'
        && PIECES.filter(t => t !== 'tb_tax_rule_pis_cofins').every(t => s1.pk[t] === 'id,tb_institution_id')
      check(`[${mode}] 3. PK (id, tb_institution_id) na regra e nas peças; PIS/COFINS com kind`, pkOk, s1.pk)
      check(`[${mode}] 3. tb_institution_id int(11) NOT NULL nas 7 tabelas`,
        FAMILY.every(t => s1.col[t] === 'int(11) NOT NULL'), s1.col)
      check(`[${mode}] 3. as 6 FK com o nome antigo, compostas (id, tb_institution_id) para a regra`,
        PIECES.every(t => s1.fk[t] === `${FK_NAME[t]}(id,tb_institution_id)->(id,tb_institution_id)`), s1.fk)
      check(`[${mode}] 3. nenhuma trava ck_txr_*_institution_filled sobrando`, s1.ck.length === 0, s1.ck)

      // 4. reexecução
      const d1 = await data(S)
      const rerun = await errOf(() => apply(S))
      check(`[${mode}] 4. reexecução: nenhum erro`, rerun === 'ACEITOU', rerun)
      check(`[${mode}] 4. … e nada mudou (forma e dados)`,
        JSON.stringify(await shape(S)) === JSON.stringify(s1) && (await data(S)) === d1)

      // 5. mesmo id em duas institutions
      await conn.query(`USE \`${S}\``)
      const same = await errOf(async () => { await rule(1, B); await pieces(1, B) })
      check(`[${mode}] 5. a regra 1 da filial (com as 6 peças) entra ao lado da regra 1 da matriz`, same === 'ACEITOU', same)
      const [[two]] = await conn.query<any[]>(
        `SELECT COUNT(*) n, COUNT(DISTINCT tb_institution_id) i FROM tb_tax_rule_icms WHERE id = 1`) as any
      check(`[${mode}] 5. … e as peças de id 1 são duas, uma por institution`, Number(two.n) === 2 && Number(two.i) === 2, two)
      const ghost = await errOf(() => conn.query(
        `INSERT INTO tb_tax_rule_icms (id, tb_institution_id, tb_tax_icms_nr_id, created_at, updated_at, deleted)
         VALUES (1, ?, '00', NOW(), NOW(), 'N')`, [GHOST]))
      check(`[${mode}] 5. peça sem a regra do par (id 1 de uma institution sem regra) recusada pela FK composta`,
        ghost.startsWith('1452:'), ghost)

      // 6. estado parcial: processo morto depois de QUALQUER comando da 086 (DDL não é transacional) → a 086 inteira de novo
      //    completa, com a forma final e sem perder linha. Um schema por corte, refeito a cada volta.
      const P = `${PREFIX}${RUN}_${tag}p_${process.pid}`
      const fkAdds = m086.filter(st => /ADD CONSTRAINT `fk_txr_\w+_rule` FOREIGN KEY IF NOT EXISTS/.test(st))
      check(`[${mode}] 6. pré: a 086 tem 6 comandos de FK composta`, fkAdds.length === 6, fkAdds.length)
      const midCut = m086.indexOf(fkAdds[3])
      const failedCuts: Array<{ k: number; why: string }> = []
      let midFk = -1
      for (let k = 1; k < m086.length; k++) {
        await build(P)
        await rule(1, A); await pieces(1, null)
        await rule(10, B); await pieces(10, null)
        const seeded = await counts(P)
        const partialRun = await errOf(() => apply(P, m086.slice(0, k)))
        if (partialRun !== 'ACEITOU') { failedCuts.push({ k, why: `parte da 086: ${partialRun}` }); continue }
        if (k === midCut) midFk = Object.keys((await shape(P)).fk).length
        const resumed = await errOf(() => apply(P))
        if (resumed !== 'ACEITOU') { failedCuts.push({ k, why: `086 inteira: ${resumed}` }); continue }
        if (JSON.stringify(await shape(P)) !== JSON.stringify(s1)) { failedCuts.push({ k, why: 'forma diferente da final' }); continue }
        if (JSON.stringify(await counts(P)) !== JSON.stringify(seeded)) failedCuts.push({ k, why: 'contagem de linhas mudou' })
      }
      await conn.query(`DROP DATABASE IF EXISTS \`${P}\``)
      check(`[${mode}] 6. pré: no corte do meio das FK compostas, o estado parcial tinha 3 delas`, midFk === 3, midFk)
      check(`[${mode}] 6. a 086 completa a partir de cada um dos ${m086.length - 1} estados parciais (forma final, nenhuma linha perdida)`,
        failedCuts.length === 0, failedCuts)

      // 7. o que já se sabe que pararia a 086 para no passo 0, ANTES de qualquer DDL, pelo nome da causa; nada muda, nada é apagado
      /** Nenhum DDL da 086 aconteceu: nenhuma coluna nova nas peças, nenhuma trava, a PK só `id` e as 6 FK antigas no lugar. */
      const untouched = async (schema: string) => {
        const [[c]] = await conn.query<any[]>(
          `SELECT COUNT(*) n FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = ? AND COLUMN_NAME = 'tb_institution_id' AND TABLE_NAME <> 'tb_tax_rule'`, [schema]) as any
        const sh = await shape(schema)
        return Number(c.n) === 0 && sh.ck.length === 0 && sh.pk.tb_tax_rule === 'id'
          && PIECES.every(t => sh.fk[t] === `${FK_NAME[t]}(id)->(id)`)
      }
      const O = `${PREFIX}${RUN}_${tag}o_${process.pid}`
      // 7a. peça órfã (gravada com a checagem de FK desligada)
      await build(O)
      await rule(1, A); await pieces(1, null)
      await conn.query('SET SESSION foreign_key_checks = 0')
      await conn.query(`INSERT INTO tb_tax_rule_ipi (id, tb_tax_ipi_id, created_at, updated_at, deleted)
                        VALUES (77, '50', NOW(), NOW(), 'N')`)
      await conn.query('SET SESSION foreign_key_checks = 1')
      const orphanRun = await errOf(() => apply(O))
      check(`[${mode}] 7a. peça órfã: a 086 PARA no passo 0 (4025, ck_086_no_orphan_piece)`,
        orphanRun === '4025:ck_086_no_orphan_piece', orphanRun)
      check(`[${mode}] 7a. … antes de qualquer DDL: nenhuma coluna nova, nenhuma trava, a PK e as 6 FK antigas no lugar`,
        await untouched(O))
      const [[orphan]] = await conn.query<any[]>(`SELECT COUNT(*) n FROM \`${O}\`.tb_tax_rule_ipi WHERE id = 77`) as any
      check(`[${mode}] 7a. … e a peça órfã continua lá (nada apagado)`, Number(orphan.n) === 1, orphan)
      await conn.query(`USE \`${O}\``)
      await rule(77, A)                                   // corrigida a causa (a regra que faltava), a 086 de novo completa
      const fixedRun = await errOf(() => apply(O))
      check(`[${mode}] 7a. … corrigida a causa, a 086 completa com a forma final`,
        fixedRun === 'ACEITOU' && JSON.stringify(await shape(O)) === JSON.stringify(s1), fixedRun)
      // 7b. regra com institution 0 (o que um servidor sem modo estrito grava calado)
      await build(O)
      await rule(1, A); await pieces(1, null)
      await rule(2, 0)
      const zeroRun = await errOf(() => apply(O))
      check(`[${mode}] 7b. regra com institution 0: a 086 PARA no passo 0 (4025, ck_086_rule_has_institution), antes de qualquer DDL`,
        zeroRun === '4025:ck_086_rule_has_institution' && await untouched(O), zeroRun)
      // 7c. FK desconhecida apontando para a regra (o passo 5 não trocaria a PK)
      await build(O)
      await rule(1, A); await pieces(1, null)
      await conn.query(`CREATE TABLE zz_alheia (id INT NOT NULL, PRIMARY KEY (id),
                          CONSTRAINT fk_alheia_rule FOREIGN KEY (id) REFERENCES tb_tax_rule (id))`)
      const fkRun = await errOf(() => apply(O))
      check(`[${mode}] 7c. FK desconhecida para a regra: a 086 PARA no passo 0 (4025, ck_086_known_rule_fks), antes de qualquer DDL`,
        fkRun === '4025:ck_086_known_rule_fks' && await untouched(O), fkRun)
      await conn.query(`DROP DATABASE IF EXISTS \`${O}\``)
    }
  } finally {
    await conn.query(`SET SESSION foreign_key_checks = 1`).catch(() => undefined)
    conn.release()
    // limpeza e contagem por uma conexão NOVA (a da prova pode ter caído): contagem que falha = "NÃO CONFERIDO", nunca "0"
    let clean: any = null
    try {
      clean = await pool.getConnection()
      for (const s of created) {
        if (s.startsWith(PREFIX)) await clean.query(`DROP DATABASE IF EXISTS \`${s}\``)
      }
      const [left] = await clean.query(
        `SELECT SCHEMA_NAME s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'zz\\_tmp\\_e7\\_%'`)
      const rows = left as any[]
      console.log(`\nSchemas zz_tmp_e7_* sobrando: ${rows.length}${rows.length ? ` (${rows.map(r => r.s).join(', ')})` : ''}`)
      if (rows.length) ok = false
    } catch (e: any) {
      console.log(`\nSchemas zz_tmp_e7_* sobrando: NÃO CONFERIDO (${e?.message ?? e}) — conferir à mão`)
      ok = false
    } finally {
      clean?.release()
      await pool.end()
    }
  }
  console.log(ok ? '\nPROVA 086: TUDO OK' : '\nPROVA 086: FALHOU')
  process.exit(ok ? 0 : 1)
}

main().catch(err => { console.error('[prove-086] FALHA:', err); process.exit(1) })
