/// <reference types="jest" />
// NFE.E1.P10.T1 (PM-38; Q-NFE-P1-3 e Q-NFE-P1-4 do setes-app; D-PV9, D-PV51): o privilégio CONSULTAR vale também em `order-returns` —
// o par existe no catálogo de privilégios consumidos (sem a marca "ausente por decisão") E no seed 83, aplicado antes do app; e a lista
// diz que o app consome TRANSMITIR e CONSULTAR em `orders` e em `order-returns`. O seed mora no repositório `sql` (SQL_DIR); o banco do
// dev é conferido por `privilege-catalog-live.test.ts`; o app, pela cerca (`privilege-catalog-fence.test.ts`, com SETES_APP_DIR).
import * as fs from 'fs'
import * as path from 'path'
import { CONSUMED_PRIVILEGES } from '../shared/auth/privilege-catalog'
import { PRIVILEGE_CONSULTAR } from '../shared/auth/privileges'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const FILE = '83_privilege_consult_order_returns_seed.sql'
const seed = fs.readFileSync(path.join(SQL_DIR, FILE), 'utf8').replace(/\r\n/g, '\n')
const codeOnly = (sql: string) => sql.replace(/\r\n/g, '\n').split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')
const sqlOnly = codeOnly(seed)

const of = (k: string, privilege: string) => CONSUMED_PRIVILEGES.find(c => c.interface === k && c.privilege === privilege)

describe('seed 83 — CONSULTAR em order-returns e o app na lista (NFE.E1.P10.T1)', () => {
  it('o catálogo: order-returns × CONSULTAR existe SEM a marca de ausente e o where diz a API fiscal do ramo; o CANCELAR também (P11)', () => {
    expect(of('order-returns', 'CONSULTAR')).toBeDefined()
    expect(of('order-returns', 'CONSULTAR')!.absentBy).toBeUndefined()
    expect(of('order-returns', 'CONSULTAR')!.where).toMatch(/^API fiscal do ramo: consultar a NF-e de devolução/)
    // NFE.E1.P11.T2: o CANCELAR da devolução passou a existir (seed 84 — privilege-cancel-seed.test.ts)
    expect(of('order-returns', 'CANCELAR')!.absentBy).toBeUndefined()
  })

  it('a lista diz que o app consome TRANSMITIR e CONSULTAR em orders e em order-returns; o CANCELAR só no pedido', () => {
    for (const k of ['orders', 'order-returns']) {
      for (const p of ['TRANSMITIR', 'CONSULTAR']) {
        // a API da NF-e também (a declaração da auth-api lê a nfe-api — D-AU38, setes-api:AUTH.E7.P2.T7)
        expect([k, p, [...of(k, p)!.consumers].sort()]).toEqual([k, p, ['app', 'nfe', 'nfse']])
        expect([k, p, of(k, p)!.absentBy]).toEqual([k, p, undefined])
      }
    }
    expect(of('orders', 'CANCELAR')!.consumers).toContain('app')
    // NFE.E1.P11.T2: o CANCELAR da devolução existe, mas o app não o consome — a tela Devoluções sai com o Pedido de Ajuste
    // (SETES-APP#35; Valdo 2026-12-06, Q-P11-2)
    expect(of('order-returns', 'CANCELAR')!.consumers).not.toContain('app')
  })

  it('o seed liga EXATAMENTE a interface order-returns ao privilégio 12, ancorado por i18n_key, idempotente, no setes_central', () => {
    expect(PRIVILEGE_CONSULTAR).toBe(12)
    expect(sqlOnly).toMatch(/^USE `setes_central`;$/m)
    expect((sqlOnly.match(/INSERT /g) ?? []).length).toBe(1)
    expect(sqlOnly).toMatch(/INSERT IGNORE INTO `tb_interface_has_privilege`\s+\(`tb_interface_id`, `tb_privilege_id`, `active`, `created_at`, `updated_at`, `deleted`\)/)
    expect(sqlOnly).toMatch(/JOIN `tb_privilege` p ON p\.`id` = 12 AND p\.`deleted` = 'N'/)
    expect(sqlOnly).toMatch(/WHERE i\.`i18n_key` IN \('order-returns'\) AND i\.`deleted` = 'N';/)
    expect(sqlOnly).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i)        // só acrescenta
    expect(sqlOnly).not.toMatch(/tb_interface_id`?\s*=\s*\d|VALUES\s*\(\s*\d/)      // nunca id fixo de interface
  })

  it('o número 83 é só deste seed e NENHUM outro arquivo da pasta liga order-returns ao privilégio 12 (o 68 deixou o par fora)', () => {
    const files = fs.readdirSync(SQL_DIR).filter(f => f.endsWith('.sql'))
    expect(files.filter(f => /^83[_b-z]/.test(f))).toEqual([FILE])
    expect(codeOnly(fs.readFileSync(path.join(SQL_DIR, '68_privilege_configure_consult_seed.sql'), 'utf8')))
      .toMatch(/\('bank-slips', 12\), \('orders', 12\), \('service-orders', 12\);/)
    const others = files.filter(f => f !== FILE)
    expect(others.length).toBeGreaterThan(20)   // a varredura não passa no vazio
    // um arquivo "liga o par" se algum comando (até o `;`, sem os comentários) cita order-returns E o privilégio 12 (pelo id ou pelo nome)
    const linking = others.filter(f => codeOnly(fs.readFileSync(path.join(SQL_DIR, f), 'utf8')).split(';')
      .some(stmt => /order-returns/.test(stmt) && /tb_interface_has_privilege|tmp_seed68_expected/.test(stmt)
        && (/`?id`?\s*=\s*12\b/.test(stmt) || /'CONSULTAR'/.test(stmt) || /\(\s*'?[a-z-]*'?,?\s*12\s*[,)]/.test(stmt))))
    expect(linking).toEqual([])
  })
})
