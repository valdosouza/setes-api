/// <reference types="jest" />
// CINTO do NFE.E1.P9 (leitura 4 da ficha; molde do teste do cinto de `cancel-autorizada-adversarial.test.ts:66-85`): a devolução
// nunca é REVIVIDA — se um dia for, a cópia da vida anterior (`beforeNewLife`) teria lido sem trava ANTES do recomputo do saldo
// devolvível (invariante do `assertReturnableInTx`, billing.repository.ts). Erro de programação: falha alto, nada é confirmado.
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
jest.mock('../shared/order-return', () => ({
  __esModule: true,
  ...jest.requireActual('../shared/order-return'),
  assertReturnableInTx: jest.fn(),
  persistReturn: jest.fn(),
}))

const mockGetConnection = (pool as any).getConnection as jest.Mock
const mockIssueInvoice = (jest.requireMock('../shared/invoice') as any).issueInvoice as jest.Mock
const mockAssertReturnable = (jest.requireMock('../shared/order-return') as any).assertReturnableInTx as jest.Mock
const { recordEndedLifeSequenceLine } = jest.requireActual('../shared/invoice-sequence-control')

function openOrderConn() {
  return {
    query: jest.fn()
      .mockResolvedValueOnce([[{ status: 'A' }]])   // SELECT status ... FOR UPDATE: pedido aberto
      .mockResolvedValue([[]]),
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), destroy: jest.fn(),
  }
}

const returnParams = (returnPlan: any) => ({
  orderId: 10, recipientEntityId: 55, model: '55', serie: '1', items: [], totalValue: 100, merchandiseTotalValue: null,
  inputPrint: '', resolveParcels: jest.fn().mockResolvedValue([]), checks: [], financialKind: 'RA', financialOperation: 'C',
  noteText: '', approxTaxByItem: new Map(), userId: 7, automationConfig: {} as any, commissions: [], returnPlan,
  dtEmission: '2026-12-04',
})
const PLAN = { originalOrderId: 9, lines: [] }

beforeEach(() => jest.clearAllMocks())

describe('NFE.E1.P9 — cinto: devolução com a nota revivida', () => {
  it('devolução + issueInvoice com revived=true → erro alto, nada confirmado, o saldo devolvível nem é recalculado', async () => {
    const conn = openOrderConn()
    mockGetConnection.mockResolvedValue(conn)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 3, revived: true })
    await expect(persistInvoice('setes_setes', 1, returnParams(PLAN) as any)).rejects.toThrow(/Devolução 10 com a nota REVIVIDA/)
    expect(mockIssueInvoice).toHaveBeenCalledTimes(1)
    expect(mockIssueInvoice.mock.calls[0][4].beforeNewLife).toBe(recordEndedLifeSequenceLine)
    expect(mockAssertReturnable).not.toHaveBeenCalled()
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.rollback).toHaveBeenCalled()
  })

  it('devolução de 1º faturamento (revived=false): o cinto deixa passar e o recomputo do saldo roda depois da nota', async () => {
    const conn = openOrderConn()
    mockGetConnection.mockResolvedValue(conn)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 1, revived: false })
    const stop = new Error('parada do teste: o recomputo do saldo devolvível rodou')
    mockAssertReturnable.mockRejectedValue(stop)
    await expect(persistInvoice('setes_setes', 1, returnParams(PLAN) as any)).rejects.toBe(stop)
    expect(mockAssertReturnable).toHaveBeenCalledTimes(1)
    expect(mockIssueInvoice.mock.invocationCallOrder[0]).toBeLessThan(mockAssertReturnable.mock.invocationCallOrder[0])
    expect(conn.commit).not.toHaveBeenCalled()
  })

  it.each([
    ['409 INVOICE_NUMBER_CONFLICT', { statusCode: 409, code: 'INVOICE_NUMBER_CONFLICT' }],
    ['503 FISCAL_VOICE_UNAVAILABLE', { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE' }],
  ])('refaturamento com a porta do revive falhando (%s, gate socrático B5): nada confirmado e o erro sobe como veio', async (_label, shape) => {
    const conn = openOrderConn()
    mockGetConnection.mockResolvedValue(conn)
    const err = Object.assign(new Error('a cópia da vida anterior falhou'), shape)
    mockIssueInvoice.mockRejectedValue(err)
    await expect(persistInvoice('setes_setes', 1, returnParams(null) as any)).rejects.toBe(err)
    expect(mockIssueInvoice).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.rollback).toHaveBeenCalledTimes(1)
  })

  it('conexão MORTA na leitura da voz (gate adversarial, achado 1): o rollback que rejeita não troca o 503 por 500 e a conexão é descartada', async () => {
    const conn = openOrderConn()
    conn.rollback.mockRejectedValue(new Error("Can't add new command when connection is in closed state"))
    mockGetConnection.mockResolvedValue(conn)
    const err = Object.assign(new Error('banco fiscal ilegível'), { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE', ref: 'REFVOZ10' })
    mockIssueInvoice.mockRejectedValue(err)
    await expect(persistInvoice('setes_setes', 1, returnParams(null) as any)).rejects.toBe(err)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.destroy).toHaveBeenCalledTimes(1)
    expect(conn.release).not.toHaveBeenCalled()
  })

  it('venda (sem devolução) com a nota revivida: o cinto não se aplica (o refaturamento comum segue)', async () => {
    const conn = openOrderConn()
    mockGetConnection.mockResolvedValue(conn)
    mockIssueInvoice.mockResolvedValue({ invoiceNumber: null, event: 3, revived: true })
    // depois da nota o fluxo segue (financeiro, comissão, ...): o que importa aqui é não ser o erro do cinto
    const outcome = await persistInvoice('setes_setes', 1, returnParams(null) as any).then(() => null, (e: Error) => e)
    expect(String(outcome?.message ?? '')).not.toMatch(/REVIVIDA/)
    expect(mockAssertReturnable).not.toHaveBeenCalled()
  })
})
