/// <reference types="jest" />
// IBS.E10.P2 (A-CLS8, A-CLS11; mudança 6 da ficha) — o seed 86 cria a interface `taxes-ibscbs` no catálogo central com os pares que o
// código opera (o CRUD da guarda por roteador) e o CONFIGURAR (D-PV25: a tela tem config e campos), a paginação e o catálogo de campos.
// O seed mora no repositório `sql` (SQL_DIR) e é aplicado logo antes da junção (Q-CLS15 (a)); o banco do dev é conferido por
// `privilege-catalog-live.test.ts`.
import * as fs from 'fs'
import * as path from 'path'
import router from '../gateway/router'
import { listGatedRoutes } from '../shared/auth/module-privilege-gate'
import {
  PRIVILEGE_INSERIR, PRIVILEGE_ALTERAR, PRIVILEGE_EXCLUIR, PRIVILEGE_VISUALIZAR, PRIVILEGE_CONFIGURAR,
} from '../shared/auth/privileges'
import { CONSUMED_PRIVILEGES } from '../shared/auth/privilege-catalog'
import { APP_INTERFACE_ROUTE_KEYS } from '../shared/auth/app-interface-routes'

void router                                                     // montar o gateway registra as guardas

const KEY = 'taxes-ibscbs'
const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const FILE = '86_taxes_ibscbs_interface_seed.sql'
const seed = fs.readFileSync(path.join(SQL_DIR, FILE), 'utf8').replace(/\r\n/g, '\n')
const sqlOnly = seed.split('\n').filter(l => !l.trimStart().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')
const flat = sqlOnly.replace(/\s+/g, ' ')

describe('seed 86 — interface taxes-ibscbs', () => {
  it('o código opera o CRUD da interface pela guarda por roteador (VISUALIZAR, INSERIR, ALTERAR, EXCLUIR) — e a declaração o traz (D-AU38)', () => {
    const rows = listGatedRoutes().filter(r => r.moduleKey === KEY)
    expect(rows.map(r => [r.method, r.path, r.privilegeId, r.interfaces.join('|')])).toEqual([
      ['GET', '/', PRIVILEGE_VISUALIZAR, KEY],
      ['GET', '/search-criteria', PRIVILEGE_VISUALIZAR, KEY],
      ['GET', '/:id', PRIVILEGE_VISUALIZAR, KEY],
      ['POST', '/', PRIVILEGE_INSERIR, KEY],
      ['PUT', '/:id', PRIVILEGE_ALTERAR, KEY],
      ['DELETE', '/:id', PRIVILEGE_EXCLUIR, KEY],
    ])
    expect([PRIVILEGE_INSERIR, PRIVILEGE_ALTERAR, PRIVILEGE_EXCLUIR, PRIVILEGE_VISUALIZAR, PRIVILEGE_CONFIGURAR]).toEqual([1, 2, 3, 6, 11])
    expect(CONSUMED_PRIVILEGES.filter(c => c.interface === KEY).map(c => `${c.privilege}:${c.consumers.join('+')}`).sort())
      .toEqual(['ALTERAR:api', 'EXCLUIR:api', 'INSERIR:api', 'VISUALIZAR:api'])
  })

  it('A-CLS8: a chave fica FORA das rotas do app até o setes-app:IBS.E5.P1 ter a tela (ao contrário do seed 82)', () => {
    expect((APP_INTERFACE_ROUTE_KEYS as readonly string[]).includes(KEY)).toBe(false)
  })

  it('cria a interface no setes_central: chave, grupo Registers, descrição Tax Reform, kind T, sem posição, id MAX+1 — idempotente por NOT EXISTS', () => {
    expect(sqlOnly).toMatch(/^USE `setes_central`;$/m)
    expect(flat).toContain(
      "INSERT INTO `tb_interface` (`id`, `group_default`, `i18n_key`, `description`, `kind`, `position`, `created_at`, `updated_at`, `deleted`) "
      + "SELECT (SELECT COALESCE(MAX(i2.`id`), 0) + 1 FROM `tb_interface` i2), "
      + "'Registers', 'taxes-ibscbs', 'Tax Reform', 'T', NULL, NOW(), NOW(), 'N' "
      + "WHERE NOT EXISTS (SELECT 1 FROM `tb_interface` WHERE `i18n_key` = 'taxes-ibscbs');")
    expect(seed).not.toMatch(/'Taxas'/)
  })

  it('liga a interface aos privilégios 1, 2, 3, 6 e 11 pelo id E pelo nome, ancorado na chave, idempotente', () => {
    expect(flat).toContain(
      "INSERT INTO `tb_interface_has_privilege` (`tb_interface_id`, `tb_privilege_id`, `active`, `created_at`, `updated_at`, `deleted`) "
      + "SELECT i.`id`, p.`id`, 'S', NOW(), NOW(), 'N' FROM `tb_interface` i JOIN ( "
      + "SELECT 1 AS id, 'INSERIR' AS name UNION ALL SELECT 2, 'ALTERAR' UNION ALL SELECT 3, 'EXCLUIR' "
      + "UNION ALL SELECT 6, 'VISUALIZAR' UNION ALL SELECT 11, 'CONFIGURAR' ) w "
      + "JOIN `tb_privilege` p ON p.`id` = w.`id` AND BINARY p.`description` = w.`name` AND p.`deleted` = 'N' "
      + "WHERE i.`deleted` = 'N' AND i.`i18n_key` = 'taxes-ibscbs' "
      + "AND NOT EXISTS (SELECT 1 FROM `tb_interface_has_privilege` x WHERE x.`tb_interface_id` = i.`id` AND x.`tb_privilege_id` = p.`id`);")
  })

  it('a paginação (page_size, como toda lista nova) e o catálogo de campos com description e classification_code obrigatórios (A-CLS11)', () => {
    expect(flat).toMatch(/INSERT INTO `tb_interface_has_config` .* SELECT i\.`id`, 'page_size', .* 'Options', '10=10;25=25;50=50;100=100', '25', 'U',/)
    expect(flat).toContain(
      "SELECT 'description' AS field_name, 'tb_taxes_ibscbs' AS table_name, 'String' AS kind, 'S' AS required "
      + "UNION ALL SELECT 'classification_code', 'tb_taxes_ibscbs', 'String', 'S' ) f")
    expect(flat).not.toMatch(/'(tax|rate|deferrals?)'/)                  // o diferimento é filha e não entra no catálogo de campos
  })

  it('só acrescenta, e só o que é da tela: 4 INSERT, sem IGNORE, sem id fixo, sem vínculo com cliente, sem flag nem concessão', () => {
    expect((sqlOnly.match(/\bINSERT\b/g) ?? []).length).toBe(4)
    expect(sqlOnly).not.toMatch(/INSERT\s+IGNORE/i)
    expect(sqlOnly).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER|TRUNCATE|REPLACE)\b/i)
    expect(sqlOnly).not.toMatch(/tb_interface_id`?\s*=\s*\d|VALUES\s*\(\s*\d/)
    expect(sqlOnly).not.toMatch(/tb_institution_has_interface|tb_feature_flag|tb_user_has_privilege/)
    expect(sqlOnly).not.toMatch(/`setes_(?!central`)/)                     // nenhum schema de cliente
  })

  it('termina com a conferência que FALHA ALTO: interface viva e única; os 5 pares com o nome; a config; os 2 campos', () => {
    expect(sqlOnly).toMatch(/SET @seed86_bad := \(/)
    expect(sqlOnly).toMatch(/`group_default` = 'Registers' AND `kind` = 'T' AND `description` = 'Tax Reform'/)
    expect(flat).toContain("SELECT 5 - COUNT(DISTINCT ip.`tb_privilege_id`)")
    expect(flat).toContain("ip.`tb_privilege_id` IN (1, 2, 3, 6, 11) AND ip.`deleted` = 'N' AND ip.`active` = 'S'")
    expect(flat).toContain("BINARY p.`description` = ELT(FIELD(p.`id`, 1, 2, 3, 6, 11), 'INSERIR', 'ALTERAR', 'EXCLUIR', 'VISUALIZAR', 'CONFIGURAR')")
    expect(flat).toContain("SELECT 1 - COUNT(DISTINCT c.`name`)")
    expect(flat).toContain("SELECT 2 - COUNT(DISTINCT f.`field_name`)")
    expect(sqlOnly).toMatch(/IF\(@seed86_bad = 0, 'DO 0', 'SELECT 1 FROM `SEED86_FALHOU_interface_par_config_ou_campo_ausente`'\)/)
    expect(sqlOnly.trimEnd()).toMatch(/PREPARE seed86_check FROM @seed86_check;\nEXECUTE seed86_check;\nDEALLOCATE PREPARE seed86_check;$/)
  })

  it('o número 86 é só deste seed e nenhum outro arquivo da pasta cria a interface', () => {
    const files = fs.readdirSync(SQL_DIR).filter(f => f.endsWith('.sql'))
    expect(files.filter(f => /^86[_b-z]/.test(f))).toEqual([FILE])
    const others = files.filter(f => f !== FILE && /'taxes-ibscbs'/.test(fs.readFileSync(path.join(SQL_DIR, f), 'utf8')))
    expect(others).toEqual([])
  })
})
