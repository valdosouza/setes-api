/// <reference types="jest" />
// NFE.E1.P11.T2 (PM-38; Q-G29, D-A31): "o usuário sem CANCELAR em `order-returns` é recusado". Teste de CARACTERIZAÇÃO: a guarda por
// ramo já existe (`billing.routes.ts` — `requirePrivilegeFor(PRIVILEGE_CANCELAR, resolveFromBody)`) e passa antes do passo; ele prova
// que o CANCELAR da devolução é o da interface `order-returns` e não o de `orders`. O resolver é o REAL (`resolveFromBody` → a view
// `vw_order_interface`, simulada aqui); o veredito vem do dublê das views de acesso (`test-setup/access-model`, como em
// `require-privilege.test.ts`). A regra da D-A31 (âncora soft-deletada → `order-returns`) mora na view e tem teste próprio
// (`billing-interface-resolver.test.ts`); aqui só se confere que a linha da view chega à guarda.
import * as fs from 'fs'
import * as path from 'path'
import pool from '../shared/db/connection'
import { requirePrivilegeFor } from '../shared/auth/require-privilege'
import { PRIVILEGE_CANCELAR } from '../shared/auth/privileges'
import { resolveFromBody } from '../modules/billing/billing.interface-resolver'
import { accessAnswer, AccessModel } from '../test-setup/access-model'

jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn() } }))
const mockQuery = (pool as any).query as jest.Mock

const USER = { institutionId: 2, userId: 9, role: 'user', schemaName: 'setes_x' }
/** a linha da `vw_order_interface` por pedido — 701 é a devolução viva, 702 a devolução cuja âncora foi soft-deletada (D-A31) */
const VIEW: Record<number, string> = { 701: 'order-returns', 702: 'order-returns', 703: 'orders' }
let granted: Record<string, string[]>
function routeDb(): void {
  mockQuery.mockImplementation(async (sql: string, params: any[] = []) => {
    if (/vw_order_interface/.test(String(sql))) {
      expect(String(sql)).toMatch(/FROM `setes_x`\.vw_order_interface/)
      const k = VIEW[Number(params[1])]
      return [k ? [{ k }] : [], []]
    }
    const model: AccessModel = { profile: 'user', contracted: ['orders', 'service-orders', 'order-returns'], granted }
    const a = accessAnswer(sql, params, () => model)
    if (a) return [a, []]
    throw new Error(`SQL inesperado: ${String(sql).slice(0, 90)}`)
  })
}
function res() {
  const r: any = { status: jest.fn(() => r), json: jest.fn(() => r) }
  return r
}
const guard = requirePrivilegeFor(PRIVILEGE_CANCELAR, resolveFromBody)
async function run(orderId: number) {
  const r = res(); const next = jest.fn()
  await guard({ institution: USER, body: { orderId } } as any, r, next)
  return { status: r.status.mock.calls[0]?.[0], code: r.json.mock.calls[0]?.[0]?.code, next: next.mock.calls.length }
}

beforeEach(() => { jest.clearAllMocks(); granted = {}; routeDb() })

describe('NFE.E1.P11.T2 — o CANCELAR da devolução é o de order-returns', () => {
  it('a rota de cancelar (e a de manter a nota e a do plano) usa a guarda do RAMO com o CANCELAR', () => {
    const routes = fs.readFileSync(path.join(__dirname, '..', 'modules', 'billing', 'billing.routes.ts'), 'utf8')
    expect(routes).toMatch(/router\.post\('\/cancel', requirePrivilegeFor\(PRIVILEGE_CANCELAR, resolveFromBody\), controller\.cancel\)/)
    expect(routes).toMatch(/router\.post\('\/cancel-waiver', requirePrivilegeFor\(PRIVILEGE_CANCELAR, resolveFromBody\)/)
    expect(routes).toMatch(/router\.get\('\/:orderId\/cancel-plan', requirePrivilegeFor\(PRIVILEGE_CANCELAR, resolveFromParam\)/)
  })

  it('o usuário com CANCELAR só em orders, cancelando a devolução, recebe 403 PRIVILEGE_REQUIRED e não segue', async () => {
    granted = { orders: ['CANCELAR'], 'order-returns': ['FATURAR'] }
    expect(await run(701)).toEqual({ status: 403, code: 'PRIVILEGE_REQUIRED', next: 0 })
    // o mesmo vínculo cancela a venda (prova de que o 403 é do ramo, não do usuário)
    expect(await run(703)).toEqual({ status: undefined, code: undefined, next: 1 })
  })

  it('com CANCELAR em order-returns, a rota segue', async () => {
    granted = { 'order-returns': ['CANCELAR'] }
    expect(await run(701)).toEqual({ status: undefined, code: undefined, next: 1 })
    // e não serve para a venda
    expect((await run(703)).status).toBe(403)
  })

  it('a âncora soft-deletada (a view diz order-returns — D-A31) pede o mesmo CANCELAR de order-returns', async () => {
    granted = { orders: ['CANCELAR'] }
    expect(await run(702)).toEqual({ status: 403, code: 'PRIVILEGE_REQUIRED', next: 0 })
    granted = { 'order-returns': ['CANCELAR'] }
    expect(await run(702)).toEqual({ status: undefined, code: undefined, next: 1 })
  })
})
