/// <reference types="jest" />
// NFE.E1.P6.T1 (D-NE300, D-NE301) — migration 088: a tabela de controle de sequência de notas. A migration não é aplicada aqui: o
// teste lê o arquivo e cerca a FORMA decidida (prova ao vivo em scripts/prove-088-invoice-sequence-control.ts). Molde:
// product-kind-check-migration.test.ts (087).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'
import {
  SEQUENCE_SITUATIONS, SEQUENCE_MODELS, SEQUENCE_ENVIRONMENTS, SEQUENCE_CHECKS, SEQUENCE_TABLE, SEQUENCE_SERIE_MAX, SEQUENCE_NUMBER_MAX,
  assertInvoiceSequenceControlChecks,
} from '../shared/invoice-sequence-control'

const MIGRATION = path.join(__dirname, '..', 'migrations', 'sql', '088_invoice_sequence_control.sql')
const CANONICAL = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'), '03_schema_cliente_ddl.sql')

const statements = splitStatements(fs.readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')).map(s => s.replace(/\s+/g, ' ').trim())
const create = statements[0] ?? ''
const quoted = (list: readonly string[]) => list.map(k => `'${k}'`).join(', ')

/**
 * Os domínios como a 088 os escreve — LITERAIS, não gerados da peça: a 088 já aplicada nunca reexecuta. Letra, modelo ou ambiente
 * novo pede migration NOVA (e esta cerca segue fixando o que a 088 gravou); nunca editar a 088.
 */
const CHECKS: Record<string, string> = {
  ck_invoice_sequence_control_model: "`model` COLLATE utf8mb4_bin IN ('55', '65')",
  ck_invoice_sequence_control_serie: '`serie` BETWEEN 0 AND 999',
  ck_invoice_sequence_control_environment: "`environment` COLLATE utf8mb4_bin IN ('H', 'P')",
  ck_invoice_sequence_control_number: '`number` BETWEEN 1 AND 999999999',
  ck_invoice_sequence_control_situation: "`situation` COLLATE utf8mb4_bin IN ('A', 'C', 'D', 'I')",
  ck_invoice_sequence_control_void_invoice: "(`situation` COLLATE utf8mb4_bin = 'I') = (`tb_invoice_id` IS NULL)",
}

describe('migration 088 — tabela de controle de sequência de notas', () => {
  it('um comando só: CREATE TABLE IF NOT EXISTS (re-executável, nasce inteira ou não nasce), sem tocar dado', () => {
    expect(statements).toHaveLength(1)
    expect(create.startsWith(`CREATE TABLE IF NOT EXISTS \`${SEQUENCE_TABLE}\` (`)).toBe(true)
    expect(create.endsWith(') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci')).toBe(true)
    expect(/\b(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP)\b/i.test(create)).toBe(false)
  })

  it('a chave é o número (estabelecimento, modelo, série, ambiente e número), sem id próprio; índice não único pela nota', () => {
    expect(create).toContain('PRIMARY KEY (`tb_institution_id`, `model`, `serie`, `environment`, `number`)')
    expect(create).toContain('KEY `idx_invoice_sequence_control_invoice` (`tb_institution_id`, `tb_invoice_id`, `terminal`)')
    expect(create).not.toMatch(/`id`/)
    expect(create).not.toMatch(/UNIQUE/i)
  })

  it('colunas: as da chave e a situação NOT NULL; nota, vida, chave e data anuláveis (a inutilizada não tem nota nem chave)', () => {
    for (const col of ['`tb_institution_id` INT(11) NOT NULL', '`model` CHAR(2) NOT NULL', '`serie` SMALLINT UNSIGNED NOT NULL',
      '`environment` CHAR(1) NOT NULL', '`number` INT UNSIGNED NOT NULL', '`situation` CHAR(1) NOT NULL',
      '`tb_invoice_id` INT(11) DEFAULT NULL', '`terminal` INT(11) DEFAULT NULL', '`life_event` INT(11) DEFAULT NULL',
      '`access_key` CHAR(44) DEFAULT NULL', '`dt_record` DATETIME DEFAULT NULL', '`note` VARCHAR(100) DEFAULT NULL',
      '`created_at` DATETIME DEFAULT NULL', '`updated_at` DATETIME DEFAULT NULL', "`deleted` CHAR(1) NOT NULL DEFAULT 'N'"]) {
      expect([col, create.includes(col)]).toEqual([col, true])
    }
    // nenhuma situação "pendente" nem coluna de emissor (D-NE300, D-NE301)
    expect(create).not.toMatch(/issuer|pending/i)
  })

  it('os CHECK nomeados são os da peça, com os domínios binários', () => {
    expect(Object.keys(CHECKS)).toEqual([...SEQUENCE_CHECKS])
    for (const [name, clause] of Object.entries(CHECKS)) {
      expect([name, create.includes(`CONSTRAINT \`${name}\` CHECK (${clause})`)]).toEqual([name, true])
    }
    expect(create.match(/CONSTRAINT `/g)).toHaveLength(SEQUENCE_CHECKS.length)
  })

  it('as listas da peça são os domínios que a 088 gravou (mudar a lista = migration nova)', () => {
    expect(CHECKS.ck_invoice_sequence_control_situation).toBe(`\`situation\` COLLATE utf8mb4_bin IN (${quoted(SEQUENCE_SITUATIONS)})`)
    expect(CHECKS.ck_invoice_sequence_control_model).toBe(`\`model\` COLLATE utf8mb4_bin IN (${quoted(SEQUENCE_MODELS)})`)
    expect(CHECKS.ck_invoice_sequence_control_environment).toBe(`\`environment\` COLLATE utf8mb4_bin IN (${quoted(SEQUENCE_ENVIRONMENTS)})`)
    expect(CHECKS.ck_invoice_sequence_control_serie).toBe(`\`serie\` BETWEEN 0 AND ${SEQUENCE_SERIE_MAX}`)
    expect(CHECKS.ck_invoice_sequence_control_number).toBe(`\`number\` BETWEEN 1 AND ${SEQUENCE_NUMBER_MAX}`)
  })

  // Com SQL_DIR informado o espelho é OBRIGATÓRIO; sem ele, vale o caminho padrão do repositório irmão e o teste só é pulado
  // quando esse repositório não está na máquina (mesma regra da cerca da 087).
  const withCanonical = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip
  withCanonical('o canônico (sql/03) traz a MESMA tabela, comando por comando', () => {
    const canonical = fs.readFileSync(CANONICAL, 'utf8').replace(/\r\n/g, '\n').replace(/--[^\n]*\n/g, '\n').replace(/\s+/g, ' ')
    // o comando INTEIRO, logo depois do fim do comando anterior: texto solto antes dele (resto de comentário) quebraria o arquivo
    expect(canonical).toContain(`; ${create};`)
    expect(canonical.split('`tb_invoice_sequence_control`').length - 1).toBe(1)
  })
})

describe('sonda do boot — assertInvoiceSequenceControlChecks', () => {
  /** Conexão simulada: a 1ª consulta devolve os schemas vivos; as seguintes, os CHECK de cada schema. */
  const fakeDb = (bySchema: Record<string, string[]>) => {
    const calls: Array<{ sql: string; params?: unknown[] }> = []
    return {
      calls,
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params })
        if (/setes_central\.tb_institution/.test(sql)) return [Object.keys(bySchema).map(s => ({ s }))]
        return [(bySchema[String(params?.[0])] ?? []).map(n => ({ n }))]
      },
    }
  }

  it('passa com os 6 CHECK presentes em cada schema vivo e diz o que conferiu', async () => {
    const db = fakeDb({ setes_a: [...SEQUENCE_CHECKS], setes_b: [...SEQUENCE_CHECKS, 'ck_outro'] })
    await expect(assertInvoiceSequenceControlChecks(db)).resolves.toBe('6 CHECK em 2 schema(s)')
    expect(db.calls).toHaveLength(3)
    expect(db.calls[1].params).toEqual(['setes_a', SEQUENCE_TABLE])
    expect(db.calls[1].sql).toMatch(/information_schema\.CHECK_CONSTRAINTS/)
  })

  it('falha pelo NOME quando falta um CHECK (e diz o schema)', async () => {
    const db = fakeDb({ setes_a: [...SEQUENCE_CHECKS], setes_b: SEQUENCE_CHECKS.filter(n => n !== 'ck_invoice_sequence_control_situation') })
    await expect(assertInvoiceSequenceControlChecks(db)).rejects.toThrow(
      /setes_b: tb_invoice_sequence_control\.ck_invoice_sequence_control_situation ausente — confira a migration 088/)
  })

  it('falha com a tabela inteira ausente (migration não aplicada): os 6 nomes', async () => {
    const db = fakeDb({ setes_a: [] })
    const err = await assertInvoiceSequenceControlChecks(db).catch(e => String(e.message))
    for (const n of SEQUENCE_CHECKS) expect(err).toContain(`setes_a: tb_invoice_sequence_control.${n} ausente`)
  })

  it('o boot chama a sonda depois das migrations', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const migrations = server.indexOf('await runMigrationsForAllInstitutions()')
    const probe = server.indexOf('await assertInvoiceSequenceControlChecks(pool)')
    expect(migrations).toBeGreaterThan(0)
    expect(probe).toBeGreaterThan(migrations)
  })
})
