/**
 * PROVA do passo setes-api:CNPJ.E4.P2 (D-CJ4, D-CJ31, D-CJ36) em BANCOS DESCARTÁVEIS (prefixo `zz_tmp_cj4_`): o script central 85
 * (`ck_company_cnpj_form` e a saída do DEFAULT '0'), o espelho no `sql/01` e a migration 089 (a chave do "manter a nota" com tamanho e
 * forma binária). O 85 é lido do repositório `sql` (SQL_DIR) e aplicado comando a comando pelo MESMO quebrador do executor
 * (`splitStatements`) E, como o `apply-seed.ts` o manda, INTEIRO numa chamada (`multipleStatements`), trocando SÓ o comando
 * `USE setes_central` pelo banco descartável; do `01` sai por regex só o bloco
 * `CREATE TABLE tb_company` (o 01 inteiro tem `CREATE DATABASE`/`USE setes_central` e views do central — nunca rodá-lo aqui). A 089 é lida
 * do arquivo e a tabela de partida é o `CREATE TABLE` da própria 067 (arquivo imutável), menos a FK. As conferências são as MESMAS funções
 * do boot (`companyCnpjFormProblem`, `cancelWaiverAccessKeyCheckProblem`).
 *
 * Roda tudo DUAS vezes, sem modo estrito (o servidor do dev) e com `STRICT_ALL_TABLES`:
 *  A. central descartável com `tb_company` na forma VIVA da auditoria de 2026-12-11 (escrita LITERAL abaixo): o 85 aplica sem mudar linha;
 *     aceita numérico e alfanumérico canônico; recusa (4025 pelo NOME) '0', '', minúscula, letra no DV, 13 posições, UPDATE para minúscula;
 *     máscara e 15 posições: estrito = 1406, não estrito = cortadas a 14 antes do CHECK (a máscara cortada é recusada; os 15 alfanuméricos
 *     cortados viram uma forma válida e ENTRAM — limite da PADROES §11 regra 11(d), registrado); INSERT sem `cnpj` (o DEFAULT saiu):
 *     estrito = 1364, não estrito = '' recusado pelo CHECK; reexecutar = mesmo estado.
 *  B. homônimos de outra forma (`[0-9a-z]`, sem COLLATE como o da 067, e o rascunho com o sentinela da D-CJ5): o boot acusa e o 85 TROCA.
 *  C. o 85 para ANTES do ALTER pelo nome da causa, com DEFAULT e CHECK intactos: linha '0', linha minúscula, coluna de outra forma;
 *     corrigida a linha, completa. E o ALTER sozinho (sem a pré-conferência) sobre uma linha '0' falha INTEIRO: o DEFAULT fica.
 *  D. o bloco do `01` da worktree (o espelho) cria a `tb_company` já na forma do 85.
 *  E. a 089 sobre a tabela da 067: antes, minúscula e chave + quebra de linha ENTRAM (os defeitos) e o boot acusa; depois, recusadas pelo
 *     nome, 44 e 50 maiúsculas entram, o boot aceita; reexecuta; a sonda para antes do DDL com uma linha minúscula, nada mudado.
 * E, uma vez: `setes_central.tb_company` (SHOW CREATE TABLE + contagem) igual antes e depois. Apaga os bancos de prova no fim (inclusive em
 * falha), só os do prefixo. NUNCA escreve em `setes_central` nem em schema de cliente.
 *
 * Uso (Git Bash, na pasta do setes-api, com o .env do servidor e o SQL_DIR do repositório `sql`):
 *   SQL_DIR=D:/Analise/Gestao2027/sql-cnpj-e4-p2 npx tsx --require tsconfig-paths/register scripts/prove-cnpj-e4-p2-checks.ts
 */
import fs from 'fs'
import path from 'path'
import mysql from 'mysql2/promise'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'
import { checkClauseForm } from '../src/shared/db/check-clause'
import { CK_COMPANY_CNPJ_FORM, companyCnpjFormProblem } from '../src/shared/fiscal/company-cnpj-form'
import { CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY, cancelWaiverAccessKeyCheckProblem } from '../src/shared/invoice/invoice-cancel-waiver-check'

const SQL_DIR = process.env.SQL_DIR
if (!SQL_DIR) throw new Error('SQL_DIR obrigatório (o 85 e o 01 vêm do repositório sql da worktree do passo)')
const S85 = path.join(SQL_DIR, '85_company_cnpj_form_ddl.sql')
const S01 = path.join(SQL_DIR, '01_setes_central_ddl.sql')
const MIG = (f: string) => path.join(__dirname, '..', 'src', 'migrations', 'sql', f)
const PREFIX = 'zz_tmp_cj4_'
const RUN = Date.now().toString(36)
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')

/** A `tb_company` como está no central vivo (auditoria de 2026-12-11, SHOW CREATE TABLE): DEFAULT '0', sem CHECK. */
const LIVE_COMPANY = `CREATE TABLE tb_company (
  id int(11) NOT NULL,
  cnpj char(14) NOT NULL DEFAULT '0',
  ie varchar(45) DEFAULT NULL, im varchar(45) DEFAULT NULL, iest varchar(45) DEFAULT NULL, dt_foundation date DEFAULT NULL,
  created_at datetime NOT NULL, updated_at datetime NOT NULL, deleted char(1) NOT NULL DEFAULT 'N', updated_by int(11) DEFAULT NULL,
  PRIMARY KEY (id), UNIQUE KEY cnpj (cnpj),
  CONSTRAINT fk_company_to_entity FOREIGN KEY (id) REFERENCES tb_entity (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`

/** O bloco `CREATE TABLE IF NOT EXISTS tb_company (…);` do 01 (o espelho), sem nada mais do arquivo. */
function companyFrom01(): string {
  const s = read(S01)
  const start = s.indexOf('CREATE TABLE IF NOT EXISTS `tb_company` (')
  if (start < 0) throw new Error('CREATE TABLE de tb_company não achado no 01')
  return s.slice(start, s.indexOf(';', start))
}

/** O `CREATE TABLE IF NOT EXISTS tb_invoice_cancel_waiver (…)` da 067, sem as linhas da FK (a prova é do CHECK da chave). */
function waiverFrom067(): string {
  const s = read(MIG('067_fiscal_cancel_code_and_cancel_waiver.sql'))
  const start = s.indexOf('CREATE TABLE IF NOT EXISTS `tb_invoice_cancel_waiver` (')
  if (start < 0) throw new Error('CREATE TABLE de tb_invoice_cancel_waiver não achado na 067')
  const kept = s.slice(start, s.indexOf(';', start)).split('\n')
    .filter(l => !/fk_invoice_cancel_waiver_invoice|FOREIGN KEY|REFERENCES|ON DELETE/.test(l))
  const close = kept.findIndex(l => /^\)/.test(l.trim()))
  if (close > 0) kept[close - 1] = kept[close - 1].replace(/,\s*$/, '')
  return kept.join('\n')
}

async function main() {
  let ok = true
  const created: string[] = []
  const conn = await pool.getConnection()
  // o caminho do operador: o `apply-seed.ts` abre conexão própria com multipleStatements e manda o arquivo inteiro
  const batch = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, multipleStatements: true, charset: 'utf8mb4' })
  const check = (label: string, cond: boolean, got?: unknown) => {
    console.log(`${cond ? 'OK  ' : 'FALHA'} ${label}${cond || got === undefined ? '' : `  (obtido: ${JSON.stringify(got)})`}`)
    ok &&= cond
  }
  /** 'ACEITOU', `4025:<nome do CHECK>`, `1146:<causa SQL85_FALHOU_…>` ou `<errno>:<início da mensagem>`. */
  const errOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return 'ACEITOU' } catch (e: any) {
      // a causa do 85 vem no nome da tabela que não existe; no Windows (lower_case_table_names=1) o servidor a devolve em minúsculas
      const cause = /SQL85_FALHOU_(\w+)/i.exec(e.message)?.[1]
      const name = /CONSTRAINT `?(\w+)`?/.exec(e.message)?.[1] ?? (cause ? `SQL85_FALHOU_${cause}` : undefined)
      return `${e.errno}:${name ?? e.message.slice(0, 90)}`
    }
  }
  const text85 = read(S85)
  const s85 = splitStatements(text85)
  if (text85.split('USE `setes_central`;').length !== 2) throw new Error('o 85 tem de ter UMA linha `USE `setes_central`;`')
  const s089 = splitStatements(read(MIG('089_cancel_waiver_access_key_binary.sql')))
  const useAt = s85.findIndex(st => st.trim() === 'USE `setes_central`')
  if (useAt < 0 || s85.filter(st => /setes_central/.test(st)).length !== 1) throw new Error('o 85 tem de nomear o central UMA vez, no USE')

  const fresh = async (db: string, collation: string) => {
    if (!db.startsWith(PREFIX)) throw new Error(`banco de prova fora do prefixo: ${db}`)
    await conn.query(`DROP DATABASE IF EXISTS \`${db}\``)
    await conn.query(`CREATE DATABASE \`${db}\` DEFAULT CHARSET utf8mb4 COLLATE ${collation}`)
    if (!created.includes(db)) created.push(db)
    await conn.query(`USE \`${db}\``)
  }
  const central = async (db: string, companyDdl = LIVE_COMPANY) => {
    await fresh(db, 'utf8mb4_general_ci')
    await conn.query('CREATE TABLE tb_entity (id int(11) NOT NULL, PRIMARY KEY (id)) ENGINE=InnoDB')
    await conn.query('INSERT INTO tb_entity (id) SELECT seq FROM seq_1_to_99')
    await conn.query(companyDdl)
  }
  /** 'comando' = um por vez (como a cerca o lê); 'lote' = o arquivo inteiro numa chamada, como o `apply-seed.ts` o manda. */
  const apply85 = async (db: string, via: 'comando' | 'lote' = 'comando') => {
    if (via === 'lote') { await batch.query(text85.replace('USE `setes_central`;', `USE \`${db}\`;`)); return }
    for (const [i, st] of s85.entries()) await conn.query(i === useAt ? `USE \`${db}\`` : st)
  }
  const company = (id: number, cnpj: string | null, deleted = 'N') => cnpj === null
    ? conn.query(`INSERT INTO tb_company (id, created_at, updated_at, deleted) VALUES (?, NOW(), NOW(), ?)`, [id, deleted])
    : conn.query(`INSERT INTO tb_company (id, cnpj, created_at, updated_at, deleted) VALUES (?, ?, NOW(), NOW(), ?)`, [id, cnpj, deleted])
  const companyData = async (db: string) =>
    JSON.stringify((await conn.query<any[]>(`SELECT id, HEX(cnpj) h, deleted FROM \`${db}\`.tb_company ORDER BY id`))[0])
  const cnpjDefault = async (db: string) => ((await conn.query<any[]>(
    `SELECT COLUMN_DEFAULT d FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_company' AND COLUMN_NAME = 'cnpj'`,
    [db]))[0] as any[])[0]?.d ?? null
  const checksOf = async (db: string, table: string) => Object.fromEntries(((await conn.query<any[]>(
    `SELECT CONSTRAINT_NAME k, CHECK_CLAUSE c FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY CONSTRAINT_NAME`, [db, table]))[0] as any[]).map(r => [String(r.k), String(r.c)]))
  const centralSnapshot = async () => {
    const [[show]] = await conn.query<any[]>('SHOW CREATE TABLE setes_central.tb_company') as any
    const [[n]] = await conn.query<any[]>('SELECT COUNT(*) n, MAX(updated_at) u FROM setes_central.tb_company') as any
    return JSON.stringify([show['Create Table'], n.n, String(n.u)])
  }

  const centralBefore = await centralSnapshot()
  try {
    const [[srv]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
    const serverModes = String(srv.m ?? '').split(',').filter(Boolean)
    console.log(`Modo do servidor: '${serverModes.join(',')}'`)
    const MODES = {
      'sem estrito': serverModes.filter(x => x !== 'STRICT_TRANS_TABLES' && x !== 'STRICT_ALL_TABLES'),
      estrito: [...serverModes.filter(x => x !== 'STRICT_ALL_TABLES'), 'STRICT_ALL_TABLES'],
    }
    const wantC = `4025:${CK_COMPANY_CNPJ_FORM}`
    const wantW = `4025:${CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY}`
    for (const mode of ['sem estrito', 'estrito'] as const) {
      await conn.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      await batch.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      const [[m]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
      const strict = /STRICT_(TRANS|ALL)_TABLES/.test(String(m.m))
      console.log(`\n=== modo ${mode}: sql_mode = '${m.m}' ===`)
      check(`[${mode}] 0. a sessão está ${strict ? 'COM' : 'SEM'} modo estrito`, mode === 'estrito' ? strict : !strict, m.m)
      const tag = mode === 'estrito' ? 'x' : 's'
      const db = (s: string) => `${PREFIX}${RUN}_${tag}${s}_${process.pid}`

      // A. o 85 sobre a forma viva
      const A = db('a')
      await central(A)
      await company(1, '07742094000113'); await company(2, '11222333000181', 'S'); await company(3, '12ABC34501DE35')
      const zeroBefore = await errOf(() => company(9, null))   // a forma viva aceita o sentinela pelo DEFAULT
      await conn.query('DELETE FROM tb_company WHERE id = 9')
      check(`[${mode}] A. antes do 85: a forma viva grava o '0' pelo DEFAULT e o boot acusa a falta do CHECK`,
        zeroBefore === 'ACEITOU' && (await companyCnpjFormProblem(conn, A)) === `${A}.tb_company sem o CHECK ${CK_COMPANY_CNPJ_FORM}`,
        zeroBefore)
      const before = await companyData(A)
      const run1 = await errOf(() => apply85(A, 'lote'))
      check(`[${mode}] A. o 85, INTEIRO numa chamada (o caminho do apply-seed), aplica sobre numérico vivo, numérico excluído e alfanumérico, sem mudar linha`,
        run1 === 'ACEITOU' && (await companyData(A)) === before, run1)
      const ckA = await checksOf(A, 'tb_company')
      check(`[${mode}] A. depois: o boot aceita (companyCnpjFormProblem = null), um CHECK só, a coluna sem DEFAULT`,
        (await companyCnpjFormProblem(conn, A)) === null && Object.keys(ckA).length === 1 && (await cnpjDefault(A)) === null,
        [ckA, await cnpjDefault(A)])
      // conhecimento negativo: em SQL o CHECK_CLAUSE (utf8_general_ci) iguala o corpo com [0-9a-z]; a forma do TS não
      const lowered = String(ckA[CK_COMPANY_CNPJ_FORM]).replace('[0-9A-Z]', '[0-9a-z]')
      const [[sqlEq]] = await conn.query<any[]>(`SELECT CHECK_CLAUSE = ? AS eq FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND CONSTRAINT_NAME = ?`, [lowered, A, CK_COMPANY_CNPJ_FORM]) as any
      check(`[${mode}] A. comparar o corpo em SQL aceitaria [0-9a-z] (eq = 1); a checkClauseForm o distingue`,
        Number(sqlEq?.eq) === 1 && checkClauseForm(lowered) !== checkClauseForm(String(ckA[CK_COMPANY_CNPJ_FORM])), [sqlEq?.eq, lowered])
      const acc = [await errOf(() => company(10, '11444777000161')), await errOf(() => company(11, 'ZZ9ZZ9ZZ9ZZ901'))]
      check(`[${mode}] A. aceita numérico e alfanumérico canônico`, acc.every(r => r === 'ACEITOU'), acc)
      const refused: Array<[string, string | null]> = [['0', '0'], ['vazio', ''], ['minúscula', 'ab12cd34ef5601'],
        ['letra no DV', '12ABC34501DEAB'], ['13 posições', '1234567890123'], ['espaço no início', ' 123456789012']]
      for (const [i, [label, v]] of refused.entries()) {
        const r = await errOf(() => company(20 + i, v))
        check(`[${mode}] A. recusa ${label} (${wantC})`, r === wantC, r)
      }
      const upd = await errOf(() => conn.query(`UPDATE tb_company SET cnpj = 'zz9zz9zz9zz901' WHERE id = 11`))
      check(`[${mode}] A. recusa UPDATE para minúscula (${wantC})`, upd === wantC, upd)
      const mask = await errOf(() => company(30, '07.742.094/0001-13'))
      check(`[${mode}] A. máscara (18 posições): ${strict ? '1406 (longo demais)' : 'cortada a 14 e recusada pelo CHECK'}`,
        strict ? mask.startsWith('1406:') : mask === wantC, mask)
      const fifteen = await errOf(() => company(31, '123456789012345'))
      const [[c31]] = await conn.query<any[]>('SELECT cnpj FROM tb_company WHERE id = 31') as any
      check(`[${mode}] A. 15 alfanuméricos: ${strict ? '1406' : 'cortados a 14 e ACEITOS (limite da regra 11(d))'}`,
        strict ? fifteen.startsWith('1406:') : fifteen === 'ACEITOU' && c31?.cnpj === '12345678901234', [fifteen, c31?.cnpj])
      const noCnpj = await errOf(() => company(32, null))
      check(`[${mode}] A. INSERT sem cnpj (o DEFAULT saiu): ${strict ? '1364' : "'' recusado pelo CHECK"}`,
        strict ? noCnpj.startsWith('1364:') : noCnpj === wantC, noCnpj)
      const [[left]] = await conn.query<any[]>('SELECT COUNT(*) n FROM tb_company WHERE id BETWEEN 20 AND 32 AND id <> 31') as any
      check(`[${mode}] A. nada do recusado ficou gravado`, Number(left.n) === 0, left.n)
      const afterA = await companyData(A)
      const rerun = await errOf(() => apply85(A))
      check(`[${mode}] A. reexecutar o 85 = mesmo estado (sem erro, o mesmo CHECK, os mesmos dados, sem DEFAULT)`,
        rerun === 'ACEITOU' && JSON.stringify(await checksOf(A, 'tb_company')) === JSON.stringify(ckA)
          && (await companyData(A)) === afterA && (await cnpjDefault(A)) === null, rerun)

      // B. homônimos de outra forma: o boot acusa, o 85 troca
      const homonyms: Array<[string, string]> = [
        ['[0-9a-z]', "`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9a-z]{12}[0-9]{2}$'"],
        ['sem COLLATE (como o da 067)', "`cnpj` REGEXP '^[0-9A-Z]{12}[0-9]{2}$'"],
        ["rascunho com o sentinela (D-CJ5)", "`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$' OR `cnpj` = '0'"],
      ]
      for (const [i, [label, body]] of homonyms.entries()) {
        const B = db(`b${i}`)
        await central(B)
        await company(1, '07742094000113')
        await conn.query(`ALTER TABLE tb_company ADD CONSTRAINT \`${CK_COMPANY_CNPJ_FORM}\` CHECK (${body})`)
        const accused = await companyCnpjFormProblem(conn, B)
        const r = await errOf(() => apply85(B))
        const ck = await checksOf(B, 'tb_company')
        check(`[${mode}] B. homônimo ${label}: o boot acusa "de outra forma", o 85 o troca pelo certo e o boot aceita`,
          /de outra forma/.test(String(accused)) && r === 'ACEITOU' && Object.keys(ck).length === 1
            && (await companyCnpjFormProblem(conn, B)) === null, [accused, r, ck])
      }

      // C. o 85 para ANTES do ALTER pelo nome da causa, com nada mudado
      const stops: Array<[string, string | null, string]> = [
        ["linha '0' (pelo DEFAULT)", null, 'SQL85_FALHOU_cnpj_fora_da_forma_em_tb_company_veja_o_relatorio'],
        ['linha minúscula', 'ab12cd34ef5601', 'SQL85_FALHOU_cnpj_fora_da_forma_em_tb_company_veja_o_relatorio'],
      ]
      for (const [i, [label, bad, cause]] of stops.entries()) {
        const C = db(`c${i}`)
        const via = i === 0 ? 'lote' : 'comando'
        await central(C)
        await company(1, '07742094000113'); await company(2, bad, 'S')
        const r = await errOf(() => apply85(C, via))
        const intact = (await cnpjDefault(C)) === "'0'" && Object.keys(await checksOf(C, 'tb_company')).length === 0
        await conn.query(`UPDATE \`${C}\`.tb_company SET cnpj = '11222333000181' WHERE id = 2`)   // dado DESCARTÁVEL corrigido
        const r2 = await errOf(() => apply85(C))
        check(`[${mode}] C. ${label} (excluída), por ${via}: o 85 para com 1146 ${cause}, DEFAULT e CHECK intactos; corrigida a linha, completa`,
          r === `1146:${cause}` && intact && r2 === 'ACEITOU' && (await companyCnpjFormProblem(conn, C)) === null, [r, intact, r2])
      }
      const C2 = db('c2')
      await central(C2, LIVE_COMPANY.replace('cnpj char(14) NOT NULL', 'cnpj varchar(14) NOT NULL'))
      const rc = await errOf(() => apply85(C2, 'lote'))
      check(`[${mode}] C. coluna de outra forma (varchar), por lote: o 85 para pela causa, sem CHECK`,
        rc === '1146:SQL85_FALHOU_coluna_cnpj_nao_e_char14_general_ci_not_null'
          && Object.keys(await checksOf(C2, 'tb_company')).length === 0, rc)
      const C3 = db('c3')
      await central(C3, LIVE_COMPANY.replace('cnpj char(14) NOT NULL DEFAULT', 'cnpj char(14) CHARACTER SET latin1 NOT NULL DEFAULT'))
      const rLatin = await errOf(() => apply85(C3, 'lote'))
      check(`[${mode}] C. coluna noutro conjunto de caracteres (latin1): o 85 para pela causa da COLUNA, antes do relatório binário`,
        rLatin === '1146:SQL85_FALHOU_coluna_cnpj_nao_e_char14_general_ci_not_null', rLatin)
      // o ALTER sozinho, sem a pré-conferência, sobre uma linha '0': tudo ou nada — falha pelo CHECK e o DROP DEFAULT do mesmo ALTER não fica
      const C4 = db('c4')
      await central(C4)
      await company(1, '07742094000113'); await company(2, null, 'S')
      const alterOnly = s85.find(st => /^\s*ALTER TABLE `tb_company`/.test(st))!
      const rAlter = await errOf(() => conn.query(alterOnly))
      check(`[${mode}] C. o ALTER do 85 sozinho sobre uma linha '0' falha pelo CHECK e nada fica: DEFAULT '0', sem CHECK`,
        rAlter === wantC && (await cnpjDefault(C4)) === "'0'" && Object.keys(await checksOf(C4, 'tb_company')).length === 0,
        [rAlter, await cnpjDefault(C4)])

      // D. o espelho no 01
      const D = db('d')
      await central(D, companyFrom01())
      const dLower = await errOf(() => company(1, 'ab12cd34ef5601'))
      const dOk = await errOf(() => company(2, '12ABC34501DE35'))
      check(`[${mode}] D. o bloco do 01 cria a tb_company já na forma do 85 (boot aceita, sem DEFAULT, recusa minúscula, aceita canônico)`,
        (await companyCnpjFormProblem(conn, D)) === null && (await cnpjDefault(D)) === null && dLower === wantC && dOk === 'ACEITOU',
        [await companyCnpjFormProblem(conn, D), await cnpjDefault(D), dLower, dOk])

      // E. a 089 sobre a tabela da 067
      const E = db('e')
      await fresh(E, 'utf8mb4_unicode_ci')
      await conn.query(waiverFrom067())
      const key44 = '4'.repeat(6) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + '0'.repeat(12)
      const key50 = key44 + 'ZZZZZZ'
      const waiver = (inv: number, key: string) => conn.query(
        `INSERT INTO tb_invoice_cancel_waiver (tb_institution_id, tb_invoice_id, terminal, access_key, reason, tb_user_id, created_at)
         VALUES (1, ?, 0, ?, 'prova CNPJ.E4.P2', 1, NOW())`, [inv, key])
      const lowerBefore = await errOf(() => waiver(1, key44.toLowerCase()))
      const nlBefore = await errOf(() => waiver(2, key44 + '\n'))
      const accused = await cancelWaiverAccessKeyCheckProblem(conn, E)
      check(`[${mode}] E. antes da 089 (corpo da 067): minúscula e chave + quebra de linha ENTRAM (os defeitos) e o boot acusa`,
        lowerBefore === 'ACEITOU' && nlBefore === 'ACEITOU' && /de outra forma/.test(String(accused)), [lowerBefore, nlBefore, accused])
      const probeStop = await errOf(async () => { for (const st of s089) await conn.query(st) })
      const still067 = /de outra forma/.test(String(await cancelWaiverAccessKeyCheckProblem(conn, E)))
      check(`[${mode}] E. com essas linhas, a sonda da 089 para ANTES do DDL pelo nome (4025 ck_089_access_key_in_form), CHECK da 067 intacto`,
        probeStop === '4025:ck_089_access_key_in_form' && still067, [probeStop, still067])
      await conn.query('DELETE FROM tb_invoice_cancel_waiver')   // dado DESCARTÁVEL
      const run089 = await errOf(async () => { for (const st of s089) await conn.query(st) })
      check(`[${mode}] E. tabela limpa: a 089 aplica e o boot aceita (cancelWaiverAccessKeyCheckProblem = null)`,
        run089 === 'ACEITOU' && (await cancelWaiverAccessKeyCheckProblem(conn, E)) === null
          && Object.keys(await checksOf(E, 'tb_invoice_cancel_waiver')).length === 1, run089)
      const wRef = [await errOf(() => waiver(10, key44.toLowerCase())), await errOf(() => waiver(11, key44 + '\n')),
        await errOf(() => waiver(12, key44.slice(0, 43))), await errOf(() => waiver(13, key44 + 'A'))]
      check(`[${mode}] E. depois: recusa minúscula, chave + quebra de linha, 43 e 45 posições (${wantW})`, wRef.every(r => r === wantW), wRef)
      const wAcc = [await errOf(() => waiver(20, key44)), await errOf(() => waiver(21, key50))]
      check(`[${mode}] E. depois: aceita 44 e 50 maiúsculas/números`, wAcc.every(r => r === 'ACEITOU'), wAcc)
      const rerun089 = await errOf(async () => { for (const st of s089) await conn.query(st) })
      check(`[${mode}] E. reexecutar a 089 = mesmo estado`,
        rerun089 === 'ACEITOU' && (await cancelWaiverAccessKeyCheckProblem(conn, E)) === null, rerun089)
    }
  } finally {
    for (const d of created) await conn.query(`DROP DATABASE IF EXISTS \`${d}\``)
    const [left] = await conn.query<any[]>(`SHOW DATABASES LIKE '${PREFIX}${RUN}%'`)
    check('fim: nenhum banco de prova desta rodada sobrando', (left as any[]).length === 0, left)
    check('fim: setes_central.tb_company igual antes e depois (estrutura, contagem, último updated_at)',
      (await centralSnapshot()) === centralBefore)
    conn.release()
    await batch.end()
    await pool.end()
  }
  console.log(ok ? '\nTUDO OK' : '\nHÁ FALHAS')
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error(e); process.exit(1) })
