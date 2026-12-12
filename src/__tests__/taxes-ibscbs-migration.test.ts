/// <reference types="jest" />
// IBS.E10.P2 — migration 090: o registro da reforma tributária do estabelecimento (`tb_taxes_ibscbs`), a filha do diferimento e
// o elo da regra de mercadoria (decisões 2.1, 2.3, 2.4 e 2.5 da frente; A-CLS2, A-CLS4, A-CLS5 e A-CLS10 da ficha).
// A migration não é aplicada aqui: o teste lê o arquivo e cerca a FORMA decidida (prova ao vivo em
// scripts/prove-090-taxes-ibscbs.ts). Moldes: tax-rule-institution-key-migration.test.ts e ibscbs-merchandise-migration.test.ts.
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'

const MIGRATION = path.join(__dirname, '..', 'migrations', 'sql', '090_taxes_ibscbs.sql')
const CANONICAL = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'), '03_schema_cliente_ddl.sql')

const text = fs.readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')
/** Os comandos como o executor os vê (sem comentário, um por `;` de fim de linha), com os espaços normalizados. */
const statements = splitStatements(text).map(s => s.replace(/\s+/g, ' ').trim())
/** Índice do primeiro comando que satisfaz o predicado (-1 = nenhum). */
const at = (pred: (s: string) => boolean) => statements.findIndex(pred)

/** O SQL sem comentários de linha. */
const sqlOf = (raw: string): string =>
  raw.replace(/\r\n/g, '\n').split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

/** O corpo `CREATE TABLE IF NOT EXISTS \`<table>\` ( … ) ENGINE…;` de uma tabela. */
function createOf(sql: string, table: string): string {
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
  if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado`)
  return sql.slice(start, sql.indexOf(';', start) + 1)
}

/** Nomes das colunas declaradas (linhas que começam com `nome` — fora PRIMARY KEY, KEY e CONSTRAINT). */
const columnsOf = (create: string): string[] =>
  create.split('\n').map(l => l.trim()).filter(l => l.startsWith('`')).map(l => l.slice(1, l.indexOf('`', 1)))

const AUDIT = ['created_at', 'updated_at', 'deleted']
const sql = sqlOf(text)

/** Os corpos dos três CHECK como a 090 os escreve (a peça @shared/taxes-ibscbs os compara no boot pela checkClauseForm). */
const CHECKS = {
  ck_taxes_ibscbs_code: "CHECK (`classification_code` REGEXP '^[0-9]{6}$')",
  ck_taxes_ibscbs_deferral_tax: "CHECK (`tax` COLLATE utf8mb4_bin IN ('U', 'M', 'C'))",
  ck_taxes_ibscbs_deferral_rate: 'CHECK (`rate` > 0 AND `rate` <= 100)',
}

describe('migration 090 — registro da reforma tributária do estabelecimento e o elo da regra', () => {
  it('passo 0, ANTES de qualquer DDL: a referência central existe e nenhuma regra tem o elo velho preenchido', () => {
    expect(statements[0]).toBe('SELECT 1 FROM `setes_central`.`tb_tax_ibscbs_classification` LIMIT 0')
    expect(statements[1]).toBe('SELECT 1 FROM `setes_central`.`tb_tax_ibscbs_classification_validity` LIMIT 0')
    expect(statements[2]).toBe('DROP TEMPORARY TABLE IF EXISTS `tmp_090_probe`')
    expect(statements[3].startsWith('CREATE TEMPORARY TABLE `tmp_090_probe`')).toBe(true)
    expect(statements[3]).toContain('CONSTRAINT `ck_090_old_link_empty` CHECK (`filled_old_links` = 0)')
    // A sonda só lê a coluna velha se ela ainda existir (reexecução depois da troca de nome): SQL montado por PREPARE
    expect(statements[4].startsWith('SET @sql_090 := IF(')).toBe(true)
    expect(statements[4]).toContain("`TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'tb_tax_rule' AND `COLUMN_NAME` = 'tb_taxes_id'")
    expect(statements[4]).toContain(
      "'INSERT INTO `tmp_090_probe` (`filled_old_links`) SELECT COUNT(*) FROM `tb_tax_rule` WHERE `tb_taxes_id` IS NOT NULL'")
    expect(statements[4]).toContain("'INSERT INTO `tmp_090_probe` (`filled_old_links`) VALUES (0)'")
    expect(statements.slice(5, 9)).toEqual([
      'PREPARE stmt_090 FROM @sql_090', 'EXECUTE stmt_090', 'DEALLOCATE PREPARE stmt_090', 'DROP TEMPORARY TABLE `tmp_090_probe`',
    ])
    // nenhum DDL antes das sondas
    const firstDdl = at(s => /^(CREATE TABLE|ALTER TABLE)/.test(s))
    expect(firstDdl).toBe(9)
  })

  it('o SQL dinâmico sobrevive ao executor: nenhum `--` e nenhuma linha terminada em `;` dentro do texto do PREPARE', () => {
    const set = text.slice(text.indexOf('SET @sql_090'), text.indexOf('PREPARE stmt_090'))
    expect(set).not.toContain('--')
    expect(set.trim().split('\n').slice(0, -1).every(l => !l.trim().endsWith(';'))).toBe(true)
  })

  it('a sequência: sondas → registro → filha → troca de nome → índice → FK → registros → elos → conferência', () => {
    const order = [
      at(s => s.startsWith('CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs` (')),
      at(s => s.startsWith('CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs_deferral` (')),
      at(s => s.startsWith('ALTER TABLE `tb_tax_rule` CHANGE COLUMN IF EXISTS `tb_taxes_id` `tb_taxes_ibscbs_id` INT(11) DEFAULT NULL')),
      at(s => s === 'ALTER TABLE `tb_tax_rule` ADD INDEX IF NOT EXISTS `idx_tax_rule_taxes_ibscbs` (`tb_taxes_ibscbs_id`, `tb_institution_id`)'),
      at(s => s === 'ALTER TABLE `tb_tax_rule` ADD CONSTRAINT `fk_tax_rule_taxes_ibscbs` FOREIGN KEY IF NOT EXISTS '
        + '(`tb_taxes_ibscbs_id`, `tb_institution_id`) REFERENCES `tb_taxes_ibscbs` (`id`, `tb_institution_id`)'),
      at(s => s.startsWith('INSERT INTO `tb_taxes_ibscbs` (')),
      at(s => s.startsWith('UPDATE `tb_tax_rule` r JOIN `tb_tax_rule_ibscbs` p')),
      at(s => s === 'DROP TEMPORARY TABLE IF EXISTS `tmp_090_check`'),
    ]
    expect(order.every(i => i > 8)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(statements).toHaveLength(order[order.length - 1] + 4)   // check: DROP IF EXISTS, CREATE, INSERT, DROP
  })

  it('re-executável e sem apagar nada: tabelas por IF NOT EXISTS, troca de nome por IF EXISTS, índice e FK por IF NOT EXISTS', () => {
    for (const s of statements) {
      expect(s).not.toMatch(/\bDELETE\b|\bREPLACE\b|\bTRUNCATE\b|INSERT IGNORE|DROP TABLE(?! IF EXISTS `tmp_090)|DROP COLUMN|sql_mode|foreign_key_checks/i)
    }
    expect(statements.filter(s => s.startsWith('CREATE TABLE ')).every(s => s.startsWith('CREATE TABLE IF NOT EXISTS'))).toBe(true)
    expect(statements.filter(s => s.startsWith('ALTER TABLE `tb_tax_rule`'))).toHaveLength(3)
  })

  it('tb_taxes_ibscbs: tabela do estabelecimento, PK (id, institution), índice para o MAX+1, FK ao catálogo e CHECK de formato', () => {
    const create = createOf(sql, 'tb_taxes_ibscbs')
    expect(columnsOf(create)).toEqual(['id', 'tb_institution_id', 'description', 'classification_code', ...AUDIT])
    expect(create).toContain('`description`          VARCHAR(100) NOT NULL')
    expect(create).toContain('`classification_code`  CHAR(6) NOT NULL')
    expect(create).toContain('PRIMARY KEY (`id`, `tb_institution_id`)')
    expect(create).toContain('KEY `idx_taxes_ibscbs_institution` (`tb_institution_id`, `id`)')
    expect(create).toMatch(/CONSTRAINT `fk_taxes_ibscbs_classification` FOREIGN KEY \(`classification_code`\)\s+REFERENCES `setes_central`\.`tb_tax_ibscbs_classification` \(`code`\)/)
    expect(create).toContain(`CONSTRAINT \`ck_taxes_ibscbs_code\` ${CHECKS.ck_taxes_ibscbs_code}`)
    expect(create).toContain('COLLATE=utf8mb4_unicode_ci')
    expect(create).toMatch(/COMMENT='Registro da reforma tributaria \(IBS\/CBS\) do estabelecimento[^']*setes_central\.tb_tax_ibscbs\)'/)
    // nada de CST (é o prefixo do código), de modelo (A-CLS6) nem de valor
    for (const column of columnsOf(create)) expect(column).not.toMatch(/cst|model|aliq|value|rate|defer/)
  })

  it('tb_taxes_ibscbs_deferral: uma linha por tributo, FK composta ao registro, CHECK binário do tributo e do percentual (A-CLS4)', () => {
    const create = createOf(sql, 'tb_taxes_ibscbs_deferral')
    expect(columnsOf(create)).toEqual(['id', 'tb_institution_id', 'tax', 'rate', ...AUDIT])
    expect(create).toContain('`tax`                CHAR(1) NOT NULL')
    expect(create).toContain('`rate`               DECIMAL(7,4) NOT NULL')
    expect(create).toContain('PRIMARY KEY (`id`, `tb_institution_id`, `tax`)')
    expect(create).toMatch(/CONSTRAINT `fk_taxes_ibscbs_deferral_parent` FOREIGN KEY \(`id`, `tb_institution_id`\)\s+REFERENCES `tb_taxes_ibscbs` \(`id`, `tb_institution_id`\)/)
    expect(create).toContain(`CONSTRAINT \`ck_taxes_ibscbs_deferral_tax\` ${CHECKS.ck_taxes_ibscbs_deferral_tax}`)
    expect(create).toContain(`CONSTRAINT \`ck_taxes_ibscbs_deferral_rate\` ${CHECKS.ck_taxes_ibscbs_deferral_rate}`)
    expect(create).toContain('COLLATE=utf8mb4_unicode_ci')
    expect(create).toContain("COMMENT='Diferimento do registro da reforma tributaria do estabelecimento")
  })

  it('o elo: a coluna velha vira tb_taxes_ibscbs_id, anulável, com FK composta pela institution (A-CLS2)', () => {
    expect(statements).toContain('ALTER TABLE `tb_tax_rule` CHANGE COLUMN IF EXISTS `tb_taxes_id` `tb_taxes_ibscbs_id` INT(11) DEFAULT NULL '
      + "COMMENT 'tb_taxes_ibscbs.id: registro da reforma do mesmo estabelecimento (NULL = sem registro)'")
    expect(statements.join('\n')).not.toMatch(/tb_taxes_ibscbs_id` INT\(11\) NOT NULL/)
  })

  it('os registros: um por (estabelecimento, código) das peças vivas de regras vivas, id MAX+1 por estabelecimento, descrição da A-CLS5', () => {
    const insert = statements[at(s => s.startsWith('INSERT INTO `tb_taxes_ibscbs` ('))]
    expect(insert).toContain('COALESCE((SELECT MAX(t.`id`) FROM `tb_taxes_ibscbs` t WHERE t.`tb_institution_id` = n.`tb_institution_id`), 0) '
      + '+ ROW_NUMBER() OVER (PARTITION BY n.`tb_institution_id` ORDER BY n.`classification_code`)')
    expect(insert).toContain('COALESCE((SELECT LEFT(v.`name`, 100) FROM `setes_central`.`tb_tax_ibscbs_classification_validity` v '
      + "WHERE v.`code` = n.`classification_code` AND v.`deleted` = 'N' AND v.`absent_since_version` IS NULL "
      + 'ORDER BY v.`valid_from` DESC LIMIT 1), n.`classification_code`)')
    expect(insert).toContain('SELECT DISTINCT r.`tb_institution_id`, p.`classification_code` FROM `tb_tax_rule` r JOIN `tb_tax_rule_ibscbs` p '
      + "ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N' WHERE r.`deleted` = 'N'")
    expect(insert).toContain("AND NOT EXISTS (SELECT 1 FROM `tb_taxes_ibscbs` e WHERE e.`tb_institution_id` = r.`tb_institution_id` "
      + "AND e.`classification_code` = p.`classification_code` AND e.`deleted` = 'N')")
    // nenhuma filha de diferimento nasce da migração (a peça não tinha), nenhuma reconferência de vigência (A-CLS10)
    expect(statements.some(s => s.startsWith('INSERT INTO `tb_taxes_ibscbs_deferral`'))).toBe(false)
    expect(insert).not.toMatch(/valid_until|CURDATE|NOW\(\) *[<>]/)
  })

  it('os elos: só regra viva, com peça viva e sem elo, para o registro vivo do mesmo estabelecimento e código', () => {
    expect(statements).toContain('UPDATE `tb_tax_rule` r JOIN `tb_tax_rule_ibscbs` p '
      + "ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N' "
      + 'SET r.`tb_taxes_ibscbs_id` = (SELECT MIN(t.`id`) FROM `tb_taxes_ibscbs` t WHERE t.`tb_institution_id` = r.`tb_institution_id` '
      + "AND t.`classification_code` = p.`classification_code` AND t.`deleted` = 'N') "
      + "WHERE r.`deleted` = 'N' AND r.`tb_taxes_ibscbs_id` IS NULL")
  })

  it('a conferência final falha alto pelo NOME: regra sem elo, elo para outro código ou registro morto, descrição vazia', () => {
    const create = statements[at(s => s.startsWith('CREATE TEMPORARY TABLE `tmp_090_check`'))]
    expect(create).toContain('CONSTRAINT `ck_090_every_rule_linked` CHECK (`rules_without_link` = 0)')
    expect(create).toContain('CONSTRAINT `ck_090_link_same_code` CHECK (`rules_wrong_link` = 0)')
    expect(create).toContain('CONSTRAINT `ck_090_description_filled` CHECK (`empty_descriptions` = 0)')
    const insert = statements[at(s => s.startsWith('INSERT INTO `tmp_090_check`'))]
    expect(insert).toContain("WHERE r.`deleted` = 'N' AND r.`tb_taxes_ibscbs_id` IS NULL")
    expect(insert).toContain("WHERE r.`deleted` = 'N' AND (t.`classification_code` <> p.`classification_code` OR t.`deleted` <> 'N')")
    expect(insert).toContain("(SELECT COUNT(*) FROM `tb_taxes_ibscbs` WHERE TRIM(`description`) = '')")
    expect(statements[statements.length - 1]).toBe('DROP TEMPORARY TABLE `tmp_090_check`')
  })

  // Com SQL_DIR informado o espelho é OBRIGATÓRIO (arquivo ausente = teste vermelho); sem ele, vale o caminho padrão do
  // repositório irmão e o teste só é pulado quando esse repositório não está na máquina.
  const withCanonical = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip
  withCanonical('o canônico (sql/03) espelha as duas tabelas novas ANTES da regra, e a regra com o elo, o índice e a FK', () => {
    const canonical = sqlOf(fs.readFileSync(CANONICAL, 'utf8'))
    expect(createOf(canonical, 'tb_taxes_ibscbs')).toBe(createOf(sql, 'tb_taxes_ibscbs'))
    expect(createOf(canonical, 'tb_taxes_ibscbs_deferral')).toBe(createOf(sql, 'tb_taxes_ibscbs_deferral'))
    // o canônico não desliga a checagem de FK: o registro nasce antes da regra que o aponta
    const registerAt = canonical.indexOf('CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs` (')
    expect(registerAt).toBeGreaterThan(-1)
    expect(registerAt).toBeLessThan(canonical.indexOf('CREATE TABLE IF NOT EXISTS `tb_tax_rule` ('))
    const rule = createOf(canonical, 'tb_tax_rule').replace(/\s+/g, ' ')
    expect(rule).toContain("`tb_taxes_ibscbs_id` INT(11) DEFAULT NULL COMMENT 'tb_taxes_ibscbs.id: registro da reforma do mesmo "
      + "estabelecimento (NULL = sem registro)'")
    expect(rule).not.toContain('`tb_taxes_id`')
    expect(rule).toContain('KEY `idx_tax_rule_taxes_ibscbs` (`tb_taxes_ibscbs_id`,`tb_institution_id`)')
    expect(rule).toContain('CONSTRAINT `fk_tax_rule_taxes_ibscbs` FOREIGN KEY (`tb_taxes_ibscbs_id`,`tb_institution_id`) '
      + 'REFERENCES `tb_taxes_ibscbs` (`id`,`tb_institution_id`)')
  })
})
