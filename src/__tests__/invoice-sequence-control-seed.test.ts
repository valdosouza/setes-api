/// <reference types="jest" />
// NFE.E1.P6.T3 (S5, S13 da ficha) — o seed 82 cria a interface `invoice-sequence-control` no catálogo central e o par VISUALIZAR,
// que é o único que o código opera (a guarda por roteador do GET). O seed mora no repositório `sql` (SQL_DIR) e é aplicado antes do
// app; o banco do dev é conferido por `privilege-catalog-live.test.ts`.
import * as fs from 'fs'
import * as path from 'path'
import router from '../gateway/router'
import { listGatedRoutes } from '../shared/auth/module-privilege-gate'
import { PRIVILEGE_VISUALIZAR } from '../shared/auth/privileges'
import { CONSUMED_PRIVILEGES } from '../shared/auth/privilege-catalog'
import { APP_INTERFACE_ROUTE_KEYS } from '../shared/auth/app-interface-routes'

void router                                                     // montar o gateway registra as guardas

const KEY = 'invoice-sequence-control'
const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const FILE = '82_invoice_sequence_control_interface_seed.sql'
const seed = fs.readFileSync(path.join(SQL_DIR, FILE), 'utf8').replace(/\r\n/g, '\n')
const sqlOnly = seed.split('\n').filter(l => !l.trimStart().startsWith('--')).map(l => l.replace(/\s+--.*$/, '')).join('\n')

describe('seed 82 — interface invoice-sequence-control', () => {
  it('o código opera EXATAMENTE um par da interface: VISUALIZAR, pelo GET do roteador', () => {
    const rows = listGatedRoutes().filter(r => r.moduleKey === KEY)
    expect(rows.map(r => [r.method, r.path, r.privilegeId, r.interfaces.join('|')])).toEqual([['GET', '/', PRIVILEGE_VISUALIZAR, KEY]])
    expect(PRIVILEGE_VISUALIZAR).toBe(6)
    // a declaração da auth-api (D-AU38 — setes-api:AUTH.E7.P2.T7) traz o par da guarda por roteador, só da API; e a chave está nas rotas
    // do app, que ganhou a tela no setes-app:NFE.E1.P3 (D-PV42; setes-api:NFE.E1.P12) — a guarda do catálogo a congela como tela
    expect(CONSUMED_PRIVILEGES.filter(c => c.interface === KEY).map(c => [c.privilege, [...c.consumers]])).toEqual([['VISUALIZAR', ['api']]])
    expect((APP_INTERFACE_ROUTE_KEYS as readonly string[]).includes(KEY)).toBe(true)
  })

  it('cria a interface no setes_central: chave, grupo Vendas, descrição, kind T, sem posição, id MAX+1 — idempotente por NOT EXISTS', () => {
    expect(sqlOnly).toMatch(/^USE `setes_central`;$/m)
    const flat = sqlOnly.replace(/\s+/g, ' ')
    expect(flat).toContain(
      "INSERT INTO `tb_interface` (`id`, `group_default`, `i18n_key`, `description`, `kind`, `position`, `created_at`, `updated_at`, `deleted`) "
      + "SELECT (SELECT COALESCE(MAX(i2.`id`), 0) + 1 FROM `tb_interface` i2), "
      + "'Vendas', 'invoice-sequence-control', 'Invoice Sequence Control', 'T', NULL, NOW(), NOW(), 'N' "
      + "WHERE NOT EXISTS (SELECT 1 FROM `tb_interface` WHERE `i18n_key` = 'invoice-sequence-control');")
  })

  it('liga a interface ao privilégio 6 pelo id E pelo nome, ancorado na chave, idempotente', () => {
    const flat = sqlOnly.replace(/\s+/g, ' ')
    expect(flat).toContain(
      "INSERT INTO `tb_interface_has_privilege` (`tb_interface_id`, `tb_privilege_id`, `active`, `created_at`, `updated_at`, `deleted`) "
      + "SELECT i.`id`, p.`id`, 'S', NOW(), NOW(), 'N' FROM `tb_interface` i "
      + "JOIN `tb_privilege` p ON p.`id` = 6 AND BINARY p.`description` = 'VISUALIZAR' AND p.`deleted` = 'N' "
      + "WHERE i.`deleted` = 'N' AND i.`i18n_key` = 'invoice-sequence-control' "
      + "AND NOT EXISTS (SELECT 1 FROM `tb_interface_has_privilege` x WHERE x.`tb_interface_id` = i.`id` AND x.`tb_privilege_id` = p.`id`);")
  })

  it('só acrescenta, e só o que é da tela: 2 INSERT, sem IGNORE, sem id fixo, sem vínculo com cliente, sem config, campo ou flag', () => {
    expect((sqlOnly.match(/\bINSERT\b/g) ?? []).length).toBe(2)
    expect(sqlOnly).not.toMatch(/INSERT\s+IGNORE/i)
    expect(sqlOnly).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER|TRUNCATE|REPLACE)\b/i)
    expect(sqlOnly).not.toMatch(/tb_interface_id`?\s*=\s*\d|VALUES\s*\(\s*\d/)
    expect(sqlOnly).not.toMatch(/tb_institution_has_interface|tb_interface_has_config|tb_interface_has_field|tb_feature_flag|tb_user_has_privilege/)
    expect(sqlOnly).not.toMatch(/`setes_(?!central`)/)                     // nenhum schema de cliente
  })

  it('termina com a conferência que FALHA ALTO: interface viva e única com o grupo, o tipo e a descrição; par VISUALIZAR vivo e ativo', () => {
    expect(sqlOnly).toMatch(/SET @seed82_bad := \(/)
    expect(sqlOnly).toMatch(/`group_default` = 'Vendas' AND `kind` = 'T' AND `description` = 'Invoice Sequence Control'/)
    expect(sqlOnly).toMatch(/ip\.`tb_privilege_id` = 6\s+AND ip\.`deleted` = 'N' AND ip\.`active` = 'S'/)
    expect(sqlOnly).toMatch(/IF\(@seed82_bad = 0, 'DO 0', 'SELECT 1 FROM `SEED82_FALHOU_interface_ou_par_visualizar_ausente`'\)/)
    expect(sqlOnly.trimEnd()).toMatch(/PREPARE seed82_check FROM @seed82_check;\nEXECUTE seed82_check;\nDEALLOCATE PREPARE seed82_check;$/)
  })

  it('o número 82 é só deste seed e nenhum outro arquivo da pasta cria a interface', () => {
    const files = fs.readdirSync(SQL_DIR).filter(f => f.endsWith('.sql'))
    expect(files.filter(f => /^82[_b-z]/.test(f))).toEqual([FILE])
    const others = files.filter(f => f !== FILE && /'invoice-sequence-control'/.test(fs.readFileSync(path.join(SQL_DIR, f), 'utf8')))
    expect(others).toEqual([])
  })
})
