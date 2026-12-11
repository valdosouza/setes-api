/// <reference types="jest" />
// CNPJ.E4.P2 (D-CJ4/D-CJ30/D-CJ31/D-CJ36) — a FORMA do DDL: o CHECK binário de forma do CNPJ (script central 85 e espelho no sql/01) e o
// CHECK da chave do "manter a nota" com tamanho e forma binária (migration 089 e espelho no sql/03).
// Os arquivos não são aplicados aqui: o teste lê o texto e cerca a forma decidida (prova ao vivo em
// scripts/prove-cnpj-e4-p2-checks.ts). Molde: product-kind-check-migration.test.ts (087).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'
import { CK_COMPANY_CNPJ_FORM, COMPANY_CNPJ_FORM_CLAUSE } from '../shared/fiscal/company-cnpj-form'
import { CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY, CANCEL_WAIVER_ACCESS_KEY_CLAUSE } from '../shared/invoice/invoice-cancel-waiver-check'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const SCRIPT_85 = path.join(SQL_DIR, '85_company_cnpj_form_ddl.sql')
const CENTRAL_DDL = path.join(SQL_DIR, '01_setes_central_ddl.sql')
const CLIENT_DDL = path.join(SQL_DIR, '03_schema_cliente_ddl.sql')
const MIGRATION_089 = path.join(__dirname, '..', 'migrations', 'sql', '089_cancel_waiver_access_key_binary.sql')

/** Nome do CHECK — contrato com o setes-sync (`CNPJ_FORM_CHECK`, setes-sync/src/shared/fiscal/fiscal.repository.ts). */
const CK_COMPANY = 'ck_company_cnpj_form'
/** O corpo como o 85 o escreve — LITERAL: um script já aplicado não reexecuta para mudar de forma (mudar = script novo). */
const COMPANY_FORM = "`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$'"
/** O CHECK da chave do "manter a nota": o NOME da 067 (a 089 o mantém) e o corpo como a 089 o escreve — LITERAL: a 089 aplicada nunca
 * reexecuta nos schemas que a têm; mudar = migration NOVA. */
const CK_WAIVER = 'ck_invoice_cancel_waiver_access_key'
const WAIVER_FORM = "CHAR_LENGTH(`access_key`) IN (44, 50) AND `access_key` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"

describe('o que o boot confere é o que o DDL grava (nome e corpo)', () => {
  it('as constantes das peças são os textos que o 85 e a 089 escrevem', () => {
    expect(CK_COMPANY_CNPJ_FORM).toBe(CK_COMPANY)
    expect(COMPANY_CNPJ_FORM_CLAUSE).toBe(COMPANY_FORM)
    expect(CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY).toBe(CK_WAIVER)
    expect(CANCEL_WAIVER_ACCESS_KEY_CLAUSE).toBe(WAIVER_FORM)
  })
})

const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
/** Os comandos como o executor de migrations os manda (sem comentário, um por `;` de fim de linha), com os espaços normalizados. O 85 vai
 * INTEIRO numa chamada pelo `apply-seed.ts` — a prova viva (scripts/prove-cnpj-e4-p2-checks.ts) roda os dois caminhos. */
const statementsOf = (file: string) => splitStatements(read(file)).map(s => s.replace(/\s+/g, ' ').trim())

// Com SQL_DIR informado o repositório é OBRIGATÓRIO; sem ele, vale o caminho padrão do repositório irmão e o teste só é pulado quando esse
// repositório não está na máquina (mesma regra da cerca da 087). Pulado = não testou: a ficha manda rodar com SQL_DIR.
const withSql = process.env.SQL_DIR || fs.existsSync(CENTRAL_DDL) ? describe : describe.skip

withSql('script central 85 — CHECK binário de forma em setes_central.tb_company.cnpj', () => {
  const statements = statementsOf(SCRIPT_85)
  const alterAt = statements.findIndex(s => /^ALTER TABLE\b/i.test(s))

  it('espera curta de trava (duas variáveis) e o schema nomeado UMA vez, por USE', () => {
    expect(statements.slice(0, 4)).toEqual([
      'SET NAMES utf8mb4',
      'SET SESSION lock_wait_timeout = 10',
      'SET SESSION innodb_lock_wait_timeout = 10',
      'USE `setes_central`',
    ])
    // a prova em descartável troca só o USE: nenhum outro comando nomeia o central
    expect(statements.slice(4).some(s => /setes_central/i.test(s))).toBe(false)
  })

  it('um ALTER só, com DROP DEFAULT (D-CJ31) + DROP IF EXISTS + ADD do CHECK binário (D-CJ4), na tb_company', () => {
    expect(statements.filter(s => /^ALTER TABLE\b/i.test(s))).toEqual([
      `ALTER TABLE \`tb_company\` ALTER COLUMN \`cnpj\` DROP DEFAULT, DROP CONSTRAINT IF EXISTS \`${CK_COMPANY}\`, `
        + `ADD CONSTRAINT \`${CK_COMPANY}\` CHECK (${COMPANY_FORM})`,
    ])
  })

  it('a pré-conferência para ANTES do ALTER pelo nome da causa: a coluna e as linhas fora da forma, em BINÁRIO', () => {
    const before = statements.slice(0, alterAt)
    const fails = before.filter(s => /SQL85_FALHOU_/.test(s))
    expect(fails.map(s => s.match(/SQL85_FALHOU_\w+/)![0])).toEqual([
      'SQL85_FALHOU_coluna_cnpj_nao_e_char14_general_ci_not_null',
      'SQL85_FALHOU_cnpj_fora_da_forma_em_tb_company_veja_o_relatorio',
    ])
    // cada uma dispara pelo PREPARE/EXECUTE logo em seguida (o servidor para no primeiro erro — nada depois roda)
    for (const f of fails) {
      const at = before.indexOf(f)
      expect(before.slice(at + 1, at + 4)).toEqual([
        'PREPARE sql85_check FROM @sql85_check', 'EXECUTE sql85_check', 'DEALLOCATE PREPARE sql85_check'])
    }
    // as linhas fora da forma são contadas em TODAS as linhas (sem filtro de deleted), comparadas em binário
    expect(before).toContain(
      "SET @sql85_out := ( SELECT COUNT(*) FROM `tb_company` WHERE NOT (`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$'))")
    // a coluna conferida é a de sempre: char(14), general_ci (mantida — D-CJ4), NOT NULL
    const col = before.find(s => s.startsWith('SET @sql85_col :='))!
    expect(col).toContain("c.`DATA_TYPE` = 'char' AND c.`CHARACTER_MAXIMUM_LENGTH` = 14 AND c.`COLLATION_NAME` = 'utf8mb4_general_ci'")
    expect(col).toContain("c.`IS_NULLABLE` = 'NO'")
  })

  it('a ordem: a coluna conferida PRIMEIRO, depois o relatório e por fim a contagem das linhas (o operador lê o que a fez parar)', () => {
    const report = statements.findIndex(s => s.startsWith('SELECT `id`, `cnpj`, HEX(`cnpj`)'))
    const colFail = statements.findIndex(s => /SQL85_FALHOU_coluna_/.test(s))
    const rowsFail = statements.findIndex(s => /SQL85_FALHOU_cnpj_fora_da_forma_/.test(s))
    // o relatório e a contagem comparam em BINÁRIO: com a coluna noutro conjunto de caracteres parariam por erro genérico, não pela causa
    expect(colFail).toBeGreaterThan(3)
    expect(report).toBeGreaterThan(colFail)
    expect(report).toBeLessThan(rowsFail)
  })

  it('o script não troca dado nenhum (nenhum UPDATE/DELETE/INSERT) e nunca desliga o CHECK da sessão', () => {
    expect(statements.some(s => /^(UPDATE|DELETE|INSERT|REPLACE|TRUNCATE)\b/i.test(s))).toBe(false)
    expect(read(SCRIPT_85)).not.toMatch(/check_constraint_checks/i)
  })
})

withSql('espelho no sql/01 — o CREATE TABLE tb_company nasce como o 85 o deixa', () => {
  const ddl = read(CENTRAL_DDL)
  const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS `tb_company` (')
  const table = ddl.slice(start, ddl.indexOf(';', start)).replace(/\s+/g, ' ')

  it('a coluna sem DEFAULT (o sentinela saiu — D-CJ31)', () => {
    expect(start).toBeGreaterThan(-1)
    expect(table).toContain('`cnpj` char(14) NOT NULL,')
    expect(table).not.toMatch(/`cnpj`[^,]*DEFAULT/)
  })

  it('o mesmo CHECK, pelo nome e pelo corpo binário', () => {
    expect(table).toContain(`CONSTRAINT \`${CK_COMPANY}\` CHECK (${COMPANY_FORM})`)
  })
})

describe('migration 089 — a chave do "manter a nota" com tamanho e forma binária (D-CJ4 + D-CJ36)', () => {
  const statements = statementsOf(MIGRATION_089)

  it('passo 0, ANTES do DDL: a sonda para pelo NOME se houver linha fora da forma nova, e nada muda', () => {
    expect(statements).toHaveLength(5)
    expect(statements[0]).toBe('DROP TEMPORARY TABLE IF EXISTS `tmp_089_probe`')
    expect(statements[1].startsWith('CREATE TEMPORARY TABLE `tmp_089_probe`')).toBe(true)
    expect(statements[1]).toContain('CONSTRAINT `ck_089_access_key_in_form` CHECK (`out_of_form` = 0)')
    expect(statements[2]).toBe(
      `INSERT INTO \`tmp_089_probe\` (\`out_of_form\`) SELECT COUNT(*) FROM \`tb_invoice_cancel_waiver\` WHERE NOT (${WAIVER_FORM})`)
    expect(statements[3]).toBe('DROP TEMPORARY TABLE `tmp_089_probe`')
  })

  it('passo 1: DROP IF EXISTS + ADD num ALTER só (re-executável), no MESMO nome da 067, com o tamanho e o COLLATE binário', () => {
    expect(statements[4]).toBe(
      `ALTER TABLE \`tb_invoice_cancel_waiver\` DROP CONSTRAINT IF EXISTS \`${CK_WAIVER}\`, ADD CONSTRAINT \`${CK_WAIVER}\` CHECK (${WAIVER_FORM})`)
  })

  it('a migration não troca dado nenhum (nenhum UPDATE/DELETE) e nunca desliga o CHECK da sessão', () => {
    expect(statements.some(s => /^(UPDATE|DELETE|REPLACE|TRUNCATE)\b/i.test(s))).toBe(false)
    expect(read(MIGRATION_089)).not.toMatch(/check_constraint_checks|sql_mode|INSERT IGNORE/i)
  })
})

withSql('espelho no sql/03 — o CREATE TABLE tb_invoice_cancel_waiver nasce como a 089 o deixa', () => {
  const ddl = read(CLIENT_DDL)
  const start = ddl.indexOf('CREATE TABLE IF NOT EXISTS `tb_invoice_cancel_waiver` (')
  const table = ddl.slice(start, ddl.indexOf(';', start)).replace(/--[^\n]*\n/g, '\n').replace(/\s+/g, ' ')

  it('o mesmo CHECK, pelo nome e pelo corpo (tamanho + forma binária); o corpo antigo da 067 saiu', () => {
    expect(start).toBeGreaterThan(-1)
    expect(table).toContain(`CONSTRAINT \`${CK_WAIVER}\` CHECK (${WAIVER_FORM})`)
    expect(table).not.toContain("CHECK (`access_key` REGEXP")
  })
})
