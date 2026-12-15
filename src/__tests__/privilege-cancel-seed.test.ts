/// <reference types="jest" />
// NFE.E1.P11.T2 (PM-38; Q-NFE-P1-3 do setes-app; D-PV9, D-PV51): o privilégio CANCELAR vale também em `order-returns` — o par existe
// no catálogo de privilégios consumidos (sem a marca "ausente por decisão", que vinha da A-PV12) E no seed 84, aplicado antes do app; e
// a lista diz que a API, a API fiscal do ramo e o app o consomem. O seed mora no repositório `sql` (SQL_DIR); o banco do dev é conferido
// por `privilege-catalog-live.test.ts`; o app, pela cerca (`privilege-catalog-fence.test.ts`, com SETES_APP_DIR).
import * as fs from 'fs'
import * as path from 'path'
import { CONSUMED_PRIVILEGES } from '../shared/auth/privilege-catalog'
import { PRIVILEGE_CANCELAR } from '../shared/auth/privileges'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const FILE = '84_privilege_cancel_order_returns_seed.sql'
const seed = fs.readFileSync(path.join(SQL_DIR, FILE), 'utf8').replace(/\r\n/g, '\n')
const codeOnly = (sql: string) => sql.replace(/\r\n/g, '\n').split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')
const sqlOnly = codeOnly(seed)

const of = (k: string, privilege: string) => CONSUMED_PRIVILEGES.find(c => c.interface === k && c.privilege === privilege)

describe('seed 84 — CANCELAR em order-returns (NFE.E1.P11.T2)', () => {
  it('o catálogo: order-returns × CANCELAR existe SEM a marca de ausente, com api e nfse (sem o app), e o where diz a API fiscal do ramo', () => {
    const c = of('order-returns', 'CANCELAR')
    expect(c).toBeDefined()
    expect(c!.absentBy).toBeUndefined()
    // sem o app: a tela Devoluções sai com o Pedido de Ajuste (SETES-APP#35; Valdo 2026-12-06, Q-P11-2)
    // a API da NF-e também o pergunta (a declaração da auth-api lê a nfe-api — D-AU38, setes-api:AUTH.E7.P2.T7)
    expect([...c!.consumers].sort()).toEqual(['api', 'nfe', 'nfse'])
    expect(c!.where).toMatch(/^POST \/api\/billing\/cancel, \/cancel-waiver, GET \/:orderId\/cancel-plan · API fiscal do ramo: cancelar a NF-e de devolução/)
    expect(c!.where).not.toMatch(/order_return_page/)
    // a devolução tem agora os três pares da NF-e, nenhum marcado
    for (const p of ['TRANSMITIR', 'CONSULTAR', 'CANCELAR']) expect([p, of('order-returns', p)!.absentBy]).toEqual([p, undefined])
  })

  it('o seed liga EXATAMENTE a interface order-returns ao privilégio 7, ancorado por i18n_key, idempotente, no setes_central', () => {
    expect(PRIVILEGE_CANCELAR).toBe(7)
    expect(sqlOnly).toMatch(/^USE `setes_central`;$/m)
    expect((sqlOnly.match(/INSERT /g) ?? []).length).toBe(1)
    expect(sqlOnly).toMatch(/INSERT IGNORE INTO `tb_interface_has_privilege`\s+\(`tb_interface_id`, `tb_privilege_id`, `active`, `created_at`, `updated_at`, `deleted`\)/)
    expect(sqlOnly).toMatch(/JOIN `tb_privilege` p ON p\.`id` = 7 AND p\.`deleted` = 'N'/)
    expect(sqlOnly).toMatch(/WHERE i\.`i18n_key` IN \('order-returns'\) AND i\.`deleted` = 'N';/)
    expect(sqlOnly).not.toMatch(/\b(UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i)        // só acrescenta
    expect(sqlOnly).not.toMatch(/tb_interface_id`?\s*=\s*\d|VALUES\s*\(\s*\d/)      // nunca id fixo de interface
  })

  it('o número 84 é só deste seed e NENHUM outro arquivo da pasta liga order-returns ao privilégio 7', () => {
    const files = fs.readdirSync(SQL_DIR).filter(f => f.endsWith('.sql'))
    expect(files.filter(f => /^84[_b-z]/.test(f))).toEqual([FILE])
    // o 64 cita `('orders', 7)` e `order-returns` no MESMO comando — por isso o par se procura junto, nunca o `(7` solto
    expect(codeOnly(fs.readFileSync(path.join(SQL_DIR, '64_privileges_backfill_seed.sql'), 'utf8'))).toMatch(/\('orders',\s*7\)/)
    const others = files.filter(f => f !== FILE)
    expect(others.length).toBeGreaterThan(20)   // a varredura não passa no vazio
    // um arquivo "liga o par" se algum comando (até o `;`, sem os comentários) cita order-returns E o privilégio 7 (pelo id, pelo nome
    // ou pelo par `('order-returns', 7)`)
    const linking = others.filter(f => codeOnly(fs.readFileSync(path.join(SQL_DIR, f), 'utf8')).split(';')
      .some(stmt => /order-returns/.test(stmt) && /tb_interface_has_privilege|tmp_seed\w*_expected/.test(stmt)
        && (/p\.`id`\s*=\s*7\b/.test(stmt) || /`id`\s*=\s*7\b/.test(stmt) || /'CANCELAR'/.test(stmt)
          || /\(\s*'order-returns'\s*,\s*7\s*\)/.test(stmt))))
    expect(linking).toEqual([])
  })
})
