/// <reference types="jest" />
// MENU.E3.P6 (PM-42, SETES-APP#40) — a FORMA do DDL da marca "tela só da Setes": o script central 89 e o comentário no sql/01 (decisão 5
// do parecer: só o 89 cria a coluna). Os arquivos não são aplicados aqui: o teste lê o texto e cerca a forma decidida (prova ao vivo em
// scripts/prove-menu-e3-p6-vendor-only.ts). Molde: cnpj-e4-p2-ddl-fence.test.ts (85).
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'
import { CK_INTERFACE_VENDOR_ONLY, INTERFACE_VENDOR_ONLY_CLAUSE } from '../shared/catalog/vendor-only'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const SCRIPT_89 = path.join(SQL_DIR, '89_interface_vendor_only_ddl.sql')
const CENTRAL_DDL = path.join(SQL_DIR, '01_setes_central_ddl.sql')

/** O corpo e o nome como o 89 os escreve — LITERAIS: um script já aplicado não reexecuta para mudar de forma (mudar = script novo). */
const CK = 'ck_interface_vendor_only'
const CLAUSE = "`vendor_only` COLLATE utf8mb4_bin IN ('S','N')"

const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
/** Os comandos sem comentário, um por `;` de fim de linha, com os espaços normalizados (o 89 vai INTEIRO numa chamada pelo apply-seed). */
const statementsOf = (file: string) => splitStatements(read(file)).map(s => s.replace(/\s+/g, ' ').trim())

describe('o que o boot confere é o que o 89 grava (nome e corpo)', () => {
  it('as constantes da peça são os textos do 89', () => {
    expect(CK_INTERFACE_VENDOR_ONLY).toBe(CK)
    expect(INTERFACE_VENDOR_ONLY_CLAUSE).toBe(CLAUSE)
  })
})

const hasSql = fs.existsSync(SCRIPT_89) && fs.existsSync(CENTRAL_DDL)
const describeSql = hasSql ? describe : describe.skip

describeSql(`script central 89 (${SQL_DIR})`, () => {
  const stmts = hasSql ? statementsOf(SCRIPT_89) : []
  const indexOf = (re: RegExp) => stmts.findIndex(s => re.test(s))

  it('USE uma vez só, e todo information_schema por DATABASE() (a prova em descartável troca só o USE)', () => {
    expect(stmts.filter(s => /^USE /i.test(s))).toEqual(['USE `setes_central`'])
    const body = stmts.filter(s => !/^USE /i.test(s)).join('\n')
    expect(body).not.toMatch(/setes_central/)
    for (const s of stmts.filter(x => /information_schema/.test(x))) expect(s).toMatch(/DATABASE\(\)/)
  })

  it('espera curta nas duas variáveis, antes de tudo (PADROES §11 regra 7)', () => {
    expect(stmts.slice(0, 3)).toEqual([
      'SET NAMES utf8mb4', 'SET SESSION lock_wait_timeout = 10', 'SET SESSION innodb_lock_wait_timeout = 10',
    ])
  })

  it('a pré-conferência da grafia vem ANTES da coluna e compara pelo HEX (o utf8mb4_bin é PAD SPACE)', () => {
    const grafia = indexOf(/SQL89_FALHOU_grafia_do_super_veja_o_relatorio/)
    const coluna = indexOf(/ADD COLUMN `vendor_only`/)
    expect(grafia).toBeGreaterThan(-1)
    expect(coluna).toBeGreaterThan(grafia)
    expect(stmts.find(s => /^SET @sql89_out/.test(s))).toContain("HEX(`group_default`) <> HEX('Super')")
  })

  it("a coluna nasce com o DEFAULT 'N' PROVISÓRIO, char(1) utf8mb4_general_ci NOT NULL, depois de kind, só se ainda não existe", () => {
    const s = stmts.find(x => /ADD COLUMN `vendor_only`/.test(x))!
    expect(s).toContain("IF(@sql89_has = 0, 'ALTER TABLE `tb_interface` ADD COLUMN `vendor_only` char(1) CHARACTER SET utf8mb4 "
      + "COLLATE utf8mb4_general_ci NOT NULL DEFAULT ''N'' AFTER `kind`'")
  })

  it("o preenchimento é a regra do menu (group_default = 'Super'), sem tocar updated_at, e só com o ato aberto (o DEFAULT lá)", () => {
    const open = stmts.find(x => /^SET @sql89_open/.test(x))!
    expect(open).toContain('`COLUMN_DEFAULT` IS NOT NULL')
    const fill = stmts.find(x => /^SET @sql89_fill/.test(x))!
    expect(fill).toContain("IF(@sql89_open = 1, 'UPDATE `tb_interface` SET `vendor_only` = ''S'' "
      + "WHERE `group_default` = ''Super'' AND `vendor_only` <> ''S'''")
    expect(fill).not.toMatch(/updated_at/)
    expect(stmts.filter(x => /^UPDATE /i.test(x))).toEqual([])   // nenhum UPDATE fora do condicional
  })

  it('a conferência do preenchimento vem ANTES do ALTER que fecha o ato (a falha deixa o ato aberto)', () => {
    const left = indexOf(/^SET @sql89_left/)
    const fecha = indexOf(/^ALTER TABLE `tb_interface` ALTER COLUMN `vendor_only` DROP DEFAULT/)
    expect(left).toBeGreaterThan(indexOf(/^EXECUTE sql89_fill/))
    expect(stmts[left]).toContain("IF(@sql89_open = 1, (SELECT COUNT(*) FROM `tb_interface` WHERE `group_default` = 'Super' AND `vendor_only` <> 'S'), 0)")
    expect(indexOf(/SQL89_FALHOU_super_sem_marca/)).toBeGreaterThan(left)
    expect(fecha).toBeGreaterThan(indexOf(/SQL89_FALHOU_super_sem_marca/))
  })

  it('o ato se fecha num ALTER só: tira o DEFAULT e troca o CHECK binário pelo NOME', () => {
    expect(stmts.filter(s => /^ALTER TABLE `tb_interface` ALTER COLUMN/.test(s))).toEqual([
      'ALTER TABLE `tb_interface` ALTER COLUMN `vendor_only` DROP DEFAULT, '
      + `DROP CONSTRAINT IF EXISTS \`${CK}\`, ADD CONSTRAINT \`${CK}\` CHECK (${CLAUSE})`,
    ])
  })

  it('nenhum comando escreve fora da tb_interface nem apaga linha', () => {
    for (const s of stmts) {
      expect([s, /\b(DELETE|TRUNCATE|DROP TABLE|REPLACE INTO|INSERT INTO)\b/i.test(s)]).toEqual([s, false])
    }
  })
})

describeSql('o sql/01 não cria a coluna — só aponta o 89 (decisão 5)', () => {
  const ddl = hasSql ? read(CENTRAL_DDL) : ''
  const table = /CREATE TABLE IF NOT EXISTS `tb_interface` \(([\s\S]*?)\n\) ENGINE/.exec(ddl)?.[1] ?? ''
  const code = table.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')

  it('a definição da tb_interface não tem a coluna vendor_only nem o CHECK', () => {
    expect(table).not.toBe('')
    expect(code).not.toMatch(/vendor_only/)
    expect(code).not.toMatch(/ck_interface_vendor_only/)
  })

  it('um comentário na tb_interface aponta o 89', () => {
    expect(table).toMatch(/--.*89_interface_vendor_only_ddl\.sql/)
  })
})
