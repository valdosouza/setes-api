/// <reference types="jest" />
// NFE.E1.P11.T5 (Q-P11-1, Valdo 2026-12-05: "Volta a aberta"; D-A36): a devolução cancelada sem registro fiscal volta a 'A' e é
// REFATURADA. No `persistInvoice`:
//  - o recomputo travado do saldo devolvível (`assertReturnableInTx`) roda logo depois da conferência do D-FAT1 e ANTES da nota — o
//    evento E da vida nova faria os elos da vida morta voltarem a contar; a invariante (as SUMs são as primeiras leituras NÃO travantes
//    da transação — regras 12 e 13 do §11 do PADROES_BANCO.md) segue valendo;
//  - os elos RENASCEM por upsert (`persistReturn`), sem nenhum apagado;
//  - saiu o cinto do NFE.E1.P9 que recusava a devolução revivida.
// Reais: `assertReturnableInTx` e `persistReturn` (peça `@shared/order-return`), sobre o `conn.query` simulado que grava a ordem e o
// texto de cada consulta. Simulados: `issueInvoice`, `assertBillingInputsUnchanged` e `resolveParcels`.
import pool from '../shared/db/connection'
import { persistInvoice } from '../modules/billing/billing.repository'

jest.mock('../modules/billing/billing.input-print', () => ({
  ...jest.requireActual('../modules/billing/billing.input-print'),
  assertBillingInputsUnchanged: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/invoice', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/invoice'),
  issueInvoice: jest.fn(),
}))

const mockGetConnection = (pool as any).getConnection as jest.Mock
const mockIssueInvoice = (jest.requireMock('../shared/invoice') as any).issueInvoice as jest.Mock
const mockInputs = (jest.requireMock('../modules/billing/billing.input-print') as any).assertBillingInputsUnchanged as jest.Mock

const ADJUST = 10        // a devolução (ordem de ajuste)
const ORIGIN = 9         // a venda de origem
const PLAN = {
  orderIdOri: ORIGIN, salesmanId: 3, customerId: 55,
  links: [{ itemId: 1, itemKind: 'P', quantity: 2, itemIdOri: 41, kindOri: 'P', productId: 100, priceListIdOri: null }],
}

const flat = (sql: string) => String(sql).replace(/\s+/g, ' ').trim()
const locking = (sql: string) => /FOR UPDATE|LOCK IN SHARE MODE/.test(sql)

/** Conexão simulada: responde às leituras do faturamento e da peça da devolução; grava a ordem de tudo. `returned` = Σ já devolvido. */
function conn(returned: number) {
  const c: any = {
    query: jest.fn(async (sql: string, params: any[] = []) => {
      const t = flat(sql)
      if (/^SELECT status FROM `setes_setes`\.tb_order WHERE id = \?/.test(t) && params[0] === ADJUST) return [[{ status: 'A' }], []]
      if (/^SELECT id, status FROM `setes_setes`\.tb_order WHERE id = \?/.test(t) && params[0] === ORIGIN) return [[{ id: ORIGIN, status: 'F' }], []]
      if (/^SELECT i\.id, i\.kind, i\.quantity FROM/.test(t)) return [[{ id: 1, kind: 'P', quantity: 2 }], []]
      if (/SUM\(quantity\) AS qty/.test(t)) return [[{ productId: 100, qty: 5 }], []]
      if (/SUM\(i\.quantity\) AS returned/.test(t)) return [[{ productId: 100, returned }], []]
      if (/^SELECT tb_order_id_ori AS orderIdOri FROM `setes_setes`\.tb_order_stock_adjust_return/.test(t)) return [[{ orderIdOri: ORIGIN }], []]
      if (/^(INSERT|UPDATE|DELETE)/.test(t)) return [{ affectedRows: 1, insertId: 0 }, []]
      return [[], []]
    }),
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), destroy: jest.fn(),
  }
  return c
}

const params = (resolveParcels: jest.Mock) => ({
  orderId: ADJUST, recipientEntityId: 55, model: '55', serie: '1', items: [], totalValue: 100, merchandiseTotalValue: null,
  inputPrint: '', resolveParcels, checks: [], financialKind: 'RA', financialOperation: 'C',
  noteText: '', approxTaxByItem: new Map(), userId: 7, automationConfig: {} as any, commissions: [], returnPlan: PLAN,
  dtEmission: '2026-12-05',
})
const sqlOf = (c: any) => c.query.mock.calls.map((x: any[]) => flat(x[0]))
const orderOf = (c: any, i: number) => c.query.mock.invocationCallOrder[i]

beforeEach(() => jest.clearAllMocks())

describe('NFE.E1.P11.T5 — refaturar a devolução reaberta', () => {
  it('1. ordem: a trava da venda de origem logo depois da conferência; as SUMs são as 1ªs leituras não travantes; tudo antes das parcelas e da nota', async () => {
    const c = conn(0)
    mockGetConnection.mockResolvedValue(c)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 1, revived: false })
    const parcels = jest.fn().mockResolvedValue([])
    await persistInvoice('setes_setes', 1, params(parcels) as any)
    const sqls: string[] = sqlOf(c)
    // 0 = o pedido (FOR UPDATE); depois a conferência (simulada); 1 = a trava da venda de origem
    expect(sqls[0]).toMatch(/^SELECT status FROM `setes_setes`\.tb_order WHERE .* FOR UPDATE$/)
    expect(sqls[1]).toMatch(/^SELECT id, status FROM `setes_setes`\.tb_order WHERE .* FOR UPDATE$/)
    expect(c.query.mock.calls[1][1][0]).toBe(ORIGIN)
    expect(mockInputs.mock.invocationCallOrder[0]).toBeGreaterThan(orderOf(c, 0))
    expect(mockInputs.mock.invocationCallOrder[0]).toBeLessThan(orderOf(c, 1))
    // a 1ª leitura sem trava é a dos itens vivos; depois as duas somas
    const firstPlain = sqls.findIndex(s => /^SELECT/.test(s) && !locking(s))
    expect(firstPlain).toBe(2)
    expect(sqls[2]).toMatch(/^SELECT i\.id, i\.kind, i\.quantity FROM/)
    expect(sqls[3]).toMatch(/SUM\(quantity\) AS qty/)
    expect(sqls[4]).toMatch(/SUM\(i\.quantity\) AS returned/)
    // e tudo isso antes das parcelas e da nota
    expect(orderOf(c, 4)).toBeLessThan(parcels.mock.invocationCallOrder[0])
    expect(parcels.mock.invocationCallOrder[0]).toBeLessThan(mockIssueInvoice.mock.invocationCallOrder[0])
    // os elos vêm DEPOIS da nota
    const linkAt = sqls.findIndex(s => /^INSERT INTO `setes_setes`\.tb_order_item_return/.test(s))
    expect(orderOf(c, linkAt)).toBeGreaterThan(mockIssueInvoice.mock.invocationCallOrder[0])
    expect(c.commit).toHaveBeenCalledTimes(1)
  })

  it('2. revivida (issued.revived = true): não lança; os elos renascem por upsert (deleted = N) e nenhum é apagado', async () => {
    const c = conn(0)
    mockGetConnection.mockResolvedValue(c)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 3, revived: true })
    await persistInvoice('setes_setes', 1, params(jest.fn().mockResolvedValue([])) as any)
    expect(c.commit).toHaveBeenCalledTimes(1)
    const sqls: string[] = sqlOf(c)
    const links = sqls.filter(s => /^INSERT INTO `setes_setes`\.tb_order_item_return/.test(s))
    expect(links).toHaveLength(1)
    expect(links[0]).toMatch(/ON DUPLICATE KEY UPDATE tb_order_id_ori = VALUES\(tb_order_id_ori\), tb_order_item_id_ori = VALUES\(tb_order_item_id_ori\), terminal_ori = 0, kind_ori = VALUES\(kind_ori\), deleted = 'N', updated_at = NOW\(\)$/)
    expect(sqls.some(s => /^(UPDATE|DELETE)\b.*tb_order_item_return/.test(s))).toBe(false)
    const at = sqls.findIndex(s => /^INSERT INTO `setes_setes`\.tb_order_item_return/.test(s))
    expect(c.query.mock.calls[at][1]).toEqual([1, 1, ADJUST, 'P', ORIGIN, 41, 'P'])
  })

  it('3. 1ª vida (revived = false): a soma, a nota e os elos, na ordem nova', async () => {
    const c = conn(1)                                  // 1 já devolvido de 5: cabe devolver 2
    mockGetConnection.mockResolvedValue(c)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 1, revived: false })
    await persistInvoice('setes_setes', 1, params(jest.fn().mockResolvedValue([])) as any)
    expect(c.commit).toHaveBeenCalledTimes(1)
    const sqls: string[] = sqlOf(c)
    const sumAt = sqls.findIndex(s => /SUM\(i\.quantity\) AS returned/.test(s))
    const anchorAt = sqls.findIndex(s => /tb_order_stock_adjust_return/.test(s))
    const linkAt = sqls.findIndex(s => /^INSERT INTO `setes_setes`\.tb_order_item_return/.test(s))
    expect(orderOf(c, sumAt)).toBeLessThan(mockIssueInvoice.mock.invocationCallOrder[0])
    expect(mockIssueInvoice.mock.invocationCallOrder[0]).toBeLessThan(orderOf(c, anchorAt))
    expect(anchorAt).toBeLessThan(linkAt)
    // a soma conta só o vigente (D-A36): a ordem viva e o último evento da nota ≠ 'C'
    expect(sqls[sumAt]).toMatch(/adj\.deleted = 'N'/)
    expect(sqls[sumAt]).toMatch(/vw_invoice_life lv .*'E'\) <> 'C'/)
    // e cruza com o item VIVO da devolução: o elo de item removido da reaberta fica vivo e não pode somar (S5 da ficha; gates do P11)
    expect(sqls[sumAt]).toMatch(/JOIN `setes_setes`\.tb_order_item i ON \(i\.id = r\.id .* AND i\.deleted = 'N'\)/)
  })

  it('4. saldo excedido: 422 RETURN_INVALID e a nota NEM é emitida (nada confirmado)', async () => {
    const c = conn(4)                                  // 4 já devolvido de 5: devolver 2 excede
    mockGetConnection.mockResolvedValue(c)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 3, revived: true })
    const parcels = jest.fn().mockResolvedValue([])
    await expect(persistInvoice('setes_setes', 1, params(parcels) as any))
      .rejects.toMatchObject({ statusCode: 422, code: 'RETURN_INVALID' })
    expect(mockIssueInvoice).not.toHaveBeenCalled()
    expect(parcels).not.toHaveBeenCalled()
    expect(c.commit).not.toHaveBeenCalled()
    expect(c.rollback).toHaveBeenCalled()
  })
})
