/// <reference types="jest" />
// CNPJ.E4.P2 (D-CJ4/D-CJ30/D-CJ31) — a FORMA do DDL do CHECK binário de forma do CNPJ: o script central 85 e o espelho no sql/01.
// Os arquivos não são aplicados aqui: o teste lê o texto e cerca a forma decidida (prova ao vivo em
// scripts/prove-cnpj-e4-p2-checks.ts). Molde: product-kind-check-migration.test.ts (087).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const SCRIPT_85 = path.join(SQL_DIR, '85_company_cnpj_form_ddl.sql')
const CENTRAL_DDL = path.join(SQL_DIR, '01_setes_central_ddl.sql')

/** Nome do CHECK — contrato com o setes-sync (`CNPJ_FORM_CHECK`, setes-sync/src/shared/fiscal/fiscal.repository.ts). */
const CK_COMPANY = 'ck_company_cnpj_form'
/** O corpo como o 85 o escreve — LITERAL: um script já aplicado não reexecuta para mudar de forma (mudar = script novo). */
const COMPANY_FORM = "`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$'"

const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
/** Os comandos como o servidor os recebe (sem comentário, um por `;` de fim de linha), com os espaços normalizados. */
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

  it('o relatório das linhas fora da forma vem antes da pré-conferência (o operador lê o que a fez parar)', () => {
    const report = statements.findIndex(s => s.startsWith('SELECT `id`, `cnpj`, HEX(`cnpj`)'))
    expect(report).toBeGreaterThan(3)
    expect(report).toBeLessThan(statements.findIndex(s => /SQL85_FALHOU_/.test(s)))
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
