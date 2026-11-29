/// <reference types="jest" />
// GRUPO.E7.P2 (PM-30) — migration 086: a regra de tributação e as 6 peças com a institution na CHAVE.
// A migration não é aplicada aqui: o teste lê o arquivo e cerca a FORMA decidida (desenho §3; prova ao vivo em
// scripts/prove-086-tax-rule-institution-key.ts).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'

const MIGRATION = path.join(__dirname, '..', 'migrations', 'sql', '086_tax_rule_institution_key.sql')
const CANONICAL = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'), '03_schema_cliente_ddl.sql')

const PIECES = ['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins',
                'tb_tax_rule_ii', 'tb_tax_rule_ibscbs'] as const
const FK: Record<(typeof PIECES)[number], string> = {
  tb_tax_rule_icms: 'fk_txr_icms_rule', tb_tax_rule_icms_st: 'fk_txr_st_rule', tb_tax_rule_ipi: 'fk_txr_ipi_rule',
  tb_tax_rule_pis_cofins: 'fk_txr_piscofins_rule', tb_tax_rule_ii: 'fk_txr_ii_rule', tb_tax_rule_ibscbs: 'fk_txr_ibscbs_rule',
}
const CK: Record<(typeof PIECES)[number], string> = {
  tb_tax_rule_icms: 'ck_txr_icms_institution_filled', tb_tax_rule_icms_st: 'ck_txr_st_institution_filled',
  tb_tax_rule_ipi: 'ck_txr_ipi_institution_filled', tb_tax_rule_pis_cofins: 'ck_txr_piscofins_institution_filled',
  tb_tax_rule_ii: 'ck_txr_ii_institution_filled', tb_tax_rule_ibscbs: 'ck_txr_ibscbs_institution_filled',
}
const pkOf = (t: string) => (t === 'tb_tax_rule_pis_cofins' ? '(`id`, `tb_institution_id`, `kind`)' : '(`id`, `tb_institution_id`)')

/** Os comandos como o executor os vê (sem comentário, um por `;` de fim de linha), com os espaços normalizados. */
const statements = splitStatements(fs.readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')).map(s => s.replace(/\s+/g, ' ').trim())
/** Índice do primeiro comando que satisfaz o predicado (-1 = nenhum). */
const at = (pred: (s: string) => boolean) => statements.findIndex(pred)
const alter = (t: string) => (s: string) => s.startsWith(`ALTER TABLE \`${t}\``)

describe('migration 086 — chave composta (id, institution) da regra de tributação e das peças', () => {
  /** O passo 0 (sondas na tabela temporária) e o resto. */
  const PROBE = statements.slice(0, 4)
  const DDL = statements.slice(4)

  it('passo 0, ANTES de qualquer DDL: as sondas param pelo NOME da causa (órfã, regra sem institution, FK desconhecida)', () => {
    expect(PROBE[0]).toBe('DROP TEMPORARY TABLE IF EXISTS `tmp_086_probe`')
    expect(PROBE[1].startsWith('CREATE TEMPORARY TABLE `tmp_086_probe`')).toBe(true)
    expect(PROBE[1]).toContain('CONSTRAINT `ck_086_no_orphan_piece` CHECK (`orphan_pieces` = 0)')
    expect(PROBE[1]).toContain('CONSTRAINT `ck_086_rule_has_institution` CHECK (`rules_without_institution` = 0)')
    expect(PROBE[1]).toContain('CONSTRAINT `ck_086_known_rule_fks` CHECK (`unknown_rule_fks` = 0)')
    expect(PROBE[2].startsWith('INSERT INTO `tmp_086_probe`')).toBe(true)
    for (const t of PIECES) {
      expect(PROBE[2]).toContain(`FROM \`${t}\` x LEFT JOIN \`tb_tax_rule\` r ON r.\`id\` = x.\`id\` WHERE r.\`id\` IS NULL`)
      expect(PROBE[2]).toContain(`'${FK[t]}'`)
    }
    expect(PROBE[2]).toContain("FROM `tb_tax_rule` WHERE `tb_institution_id` IS NULL OR `tb_institution_id` = 0")
    expect(PROBE[2]).toContain("`REFERENCED_TABLE_SCHEMA` = DATABASE() AND `REFERENCED_TABLE_NAME` = 'tb_tax_rule'")
    expect(PROBE[3]).toBe('DROP TEMPORARY TABLE `tmp_086_probe`')
  })

  it('depois das sondas, só ALTER e UPDATE nas 7 tabelas da família; em nenhum comando DELETE, DROP TABLE, INSERT IGNORE ou sql_mode', () => {
    for (const s of DDL) expect(s).toMatch(/^(ALTER TABLE|UPDATE) `tb_tax_rule(_icms|_icms_st|_ipi|_pis_cofins|_ii|_ibscbs)?`/)
    for (const s of statements) expect(s).not.toMatch(/\bDELETE\b|DROP TABLE|INSERT IGNORE|sql_mode|foreign_key_checks/i)
  })

  it('re-executável: coluna por IF NOT EXISTS, travas e FK saem por IF EXISTS antes de entrar', () => {
    for (const t of PIECES) {
      expect(statements).toContain(`ALTER TABLE \`${t}\` ADD COLUMN IF NOT EXISTS \`tb_institution_id\` INT(11) NULL AFTER \`id\``)
      expect(statements).toContain(`ALTER TABLE \`${t}\` DROP CONSTRAINT IF EXISTS \`${CK[t]}\``)
      expect(statements).toContain(`ALTER TABLE \`${t}\` DROP FOREIGN KEY IF EXISTS \`${FK[t]}\``)
      expect(at(s => s.includes(`ADD CONSTRAINT \`${FK[t]}\` FOREIGN KEY IF NOT EXISTS`))).toBeGreaterThan(-1)
    }
    expect(statements.join('\n')).not.toMatch(/ADD COLUMN `tb_institution_id`(?! IF NOT EXISTS)/)
  })

  it('o preenchimento vem da regra e só toca o que está vazio ou 0', () => {
    for (const t of PIECES) {
      expect(statements).toContain(
        `UPDATE \`${t}\` x JOIN \`tb_tax_rule\` r ON r.\`id\` = x.\`id\` SET x.\`tb_institution_id\` = r.\`tb_institution_id\` `
        + 'WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0')
    }
  })

  it('a ordem: coluna → preenchimento → trava → FK saem → PK da regra → (trava sai + NOT NULL + PK) das peças → FK compostas', () => {
    const rulePk = at(s => s === 'ALTER TABLE `tb_tax_rule` DROP PRIMARY KEY, ADD PRIMARY KEY (`id`, `tb_institution_id`)')
    expect(rulePk).toBeGreaterThan(-1)
    for (const t of PIECES) {
      const add = at(s => s.startsWith(`ALTER TABLE \`${t}\` ADD COLUMN IF NOT EXISTS`))
      const fill = at(s => s.startsWith(`UPDATE \`${t}\` x JOIN`))
      const lockOff = at(s => s === `ALTER TABLE \`${t}\` DROP CONSTRAINT IF EXISTS \`${CK[t]}\``)
      const lockOn = at(s => s === `ALTER TABLE \`${t}\` ADD CONSTRAINT \`${CK[t]}\` CHECK (\`tb_institution_id\` IS NOT NULL AND \`tb_institution_id\` <> 0)`)
      const fkOff = at(s => s === `ALTER TABLE \`${t}\` DROP FOREIGN KEY IF EXISTS \`${FK[t]}\``)
      const piecePk = at(s => s === `ALTER TABLE \`${t}\` DROP CONSTRAINT \`${CK[t]}\`, MODIFY COLUMN \`tb_institution_id\` INT(11) NOT NULL, `
        + `DROP PRIMARY KEY, ADD PRIMARY KEY ${pkOf(t)}`)
      const fkOn = at(s => s === `ALTER TABLE \`${t}\` ADD CONSTRAINT \`${FK[t]}\` FOREIGN KEY IF NOT EXISTS (\`id\`, \`tb_institution_id\`) `
        + 'REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`)')
      expect([add, fill, lockOff, lockOn, fkOff, piecePk, fkOn].every(i => i > -1)).toBe(true)
      expect(lockOff).toBeLessThan(lockOn)       // a trava de uma tentativa anterior sai antes (senão o ADD repetiria o nome)
      expect(add).toBeLessThan(fill)
      expect(fill).toBeLessThan(lockOn)          // a trava confere as linhas JÁ preenchidas (órfã = 4025, nunca 0 calado)
      expect(lockOn).toBeLessThan(piecePk)       // a trava entra antes do MODIFY e sai no MESMO ALTER dele
      expect(fkOff).toBeLessThan(rulePk)         // a PK composta da regra não sai enquanto uma FK a usa (reexecução)
      expect(rulePk).toBeLessThan(fkOn)
      expect(piecePk).toBeLessThan(fkOn)
    }
  })

  it('nenhuma trava sobra: cada ADD CONSTRAINT ck_… tem o DROP no ALTER do MODIFY', () => {
    for (const t of PIECES) {
      expect(statements.filter(s => s.includes(`ADD CONSTRAINT \`${CK[t]}\``))).toHaveLength(1)
      expect(statements.filter(s => s.includes(`DROP CONSTRAINT \`${CK[t]}\`, MODIFY COLUMN`))).toHaveLength(1)
    }
  })

  // Com SQL_DIR informado o espelho é OBRIGATÓRIO; sem ele, vale o caminho padrão do repositório irmão e o teste só é pulado
  // quando esse repositório não está na máquina (mesma regra da cerca da 083).
  const withCanonical = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip
  withCanonical('o canônico (sql/03) traz a forma final da 086 nas 7 tabelas', () => {
    const canonical = fs.readFileSync(CANONICAL, 'utf8').replace(/\r\n/g, '\n')
    const createOf = (table: string) => {
      const start = canonical.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
      if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado no canônico`)
      return canonical.slice(start, canonical.indexOf(';', start) + 1).replace(/\s+/g, ' ')
    }
    const rule = createOf('tb_tax_rule')
    expect(rule).toContain('PRIMARY KEY (`id`,`tb_institution_id`)')
    for (const t of PIECES) {
      const c = createOf(t)
      expect(c).toMatch(/^CREATE TABLE IF NOT EXISTS `\w+` \( `id` INT\(11\) NOT NULL[^,]*, `tb_institution_id` INT\(11\) NOT NULL,/)
      expect(c).toContain(`PRIMARY KEY ${pkOf(t).replace(/, /g, ',')}`)
      expect(c).toContain(`CONSTRAINT \`${FK[t]}\` FOREIGN KEY (\`id\`,\`tb_institution_id\`) REFERENCES \`tb_tax_rule\` (\`id\`,\`tb_institution_id\`)`)
      expect(c).not.toContain('REFERENCES `tb_tax_rule` (`id`)')
    }
  })
})
