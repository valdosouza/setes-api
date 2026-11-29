/// <reference types="jest" />
// PROD.E11.P1 (PM-31; D-PR80) — migration 087: o CHECK binário do tipo do produto (`tb_product.kind` em P, M, C e S).
// A migration não é aplicada aqui: o teste lê o arquivo e cerca a FORMA decidida (prova ao vivo em
// scripts/prove-087-product-kind-check.ts). Molde: tax-rule-institution-key-migration.test.ts (086).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'
import { PRODUCT_KINDS, CK_PRODUCT_KIND } from '../shared/product-kind'

const MIGRATION = path.join(__dirname, '..', 'migrations', 'sql', '087_product_kind_check.sql')
const CANONICAL = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'), '03_schema_cliente_ddl.sql')

/**
 * O domínio como a 087 o escreve — LITERAL, não gerado da peça: a 087 já aplicada nunca reexecuta nos schemas que a têm. Uma letra
 * nova no domínio pede migration NOVA (e esta cerca segue fixando o que a 087 gravou); nunca editar a 087.
 */
const DOMAIN = "`kind` COLLATE utf8mb4_bin IN ('P', 'M', 'C', 'S')"

/** Os comandos como o executor os vê (sem comentário, um por `;` de fim de linha), com os espaços normalizados. */
const statements = splitStatements(fs.readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')).map(s => s.replace(/\s+/g, ' ').trim())

describe('migration 087 — CHECK binário do tipo do produto', () => {
  it('o nome do CHECK é o da peça', () => {
    expect(CK_PRODUCT_KIND).toBe('ck_product_kind')
  })

  it('a lista da peça é o domínio que a 087 gravou no banco (mudar a lista = migration nova, não editar a 087)', () => {
    expect(DOMAIN).toBe(`\`kind\` COLLATE utf8mb4_bin IN (${PRODUCT_KINDS.map(k => `'${k}'`).join(', ')})`)
  })

  it('passo 0, ANTES do DDL: a sonda para pelo NOME se houver linha fora do domínio, e nada muda', () => {
    expect(statements).toHaveLength(5)
    expect(statements[0]).toBe('DROP TEMPORARY TABLE IF EXISTS `tmp_087_probe`')
    expect(statements[1].startsWith('CREATE TEMPORARY TABLE `tmp_087_probe`')).toBe(true)
    expect(statements[1]).toContain('CONSTRAINT `ck_087_product_kind_in_domain` CHECK (`out_of_domain` = 0)')
    expect(statements[2]).toBe(`INSERT INTO \`tmp_087_probe\` (\`out_of_domain\`) SELECT COUNT(*) FROM \`tb_product\` WHERE NOT (${DOMAIN})`)
    expect(statements[3]).toBe('DROP TEMPORARY TABLE `tmp_087_probe`')
  })

  it('passo 1: DROP IF EXISTS + ADD num ALTER só (re-executável), com o domínio binário P/M/C/S', () => {
    expect(statements[4]).toBe(
      `ALTER TABLE \`tb_product\` DROP CONSTRAINT IF EXISTS \`${CK_PRODUCT_KIND}\`, ADD CONSTRAINT \`${CK_PRODUCT_KIND}\` CHECK (${DOMAIN})`)
  })

  it('a migration não troca letra nenhuma (nenhum UPDATE/DELETE)', () => {
    expect(statements.some(s => /^(UPDATE|DELETE|REPLACE|TRUNCATE)\b/i.test(s))).toBe(false)
  })

  // Com SQL_DIR informado o espelho é OBRIGATÓRIO; sem ele, vale o caminho padrão do repositório irmão e o teste só é pulado
  // quando esse repositório não está na máquina (mesma regra da cerca da 086).
  const withCanonical = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip
  withCanonical('o canônico (sql/03) traz o mesmo CHECK, pelo nome e pelo domínio', () => {
    const canonical = fs.readFileSync(CANONICAL, 'utf8').replace(/\r\n/g, '\n').replace(/\s+/g, ' ')
    expect(canonical).toContain(
      `ALTER TABLE \`tb_product\` ADD CONSTRAINT IF NOT EXISTS \`${CK_PRODUCT_KIND}\` CHECK (${DOMAIN});`)
  })
})
