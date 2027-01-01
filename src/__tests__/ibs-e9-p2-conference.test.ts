/// <reference types="jest" />
// setes-api:IBS.E9.P2, mudanças 4 e 5 da ficha `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`.
// Mudança 4: a conferência dos títulos da NFS-e na LEITURA do efeito fiscal (D-IB148, D-IB151 a D-IB154), com driver falso (o banco do
// ERP e a view dos valores do fisco respondem por SQL) e as linhas reais da view (`test-setup/fiscal-voice-rows.ts`, pelo mapa do núcleo).
// Mudança 5: o ATO (ciência ou título complementar), com a nota travada falsa e o mesmo roteador de SQL.
jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/invoice', () => ({
  ...jest.requireActual('../shared/invoice'),
  readInvoiceLives: jest.fn(),
  readInvoiceFiscal: jest.fn(),
  lockInvoice: jest.fn(),
  findCurrentCancelWaiver: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/time-zone', () => ({
  ...jest.requireActual('../shared/time-zone'),
  institutionZoneFor: jest.fn().mockResolvedValue('America/Sao_Paulo'),
}))
jest.mock('../shared/entity-tax/entity-tax.repository', () => ({
  ...jest.requireActual('../shared/entity-tax/entity-tax.repository'),
  getEntityTax: jest.fn(),
}))
jest.mock('../shared/interface-config', () => ({
  ...jest.requireActual('../shared/interface-config'),
  getConfigContent: jest.fn(),
}))
jest.mock('../shared/ibscbs-simples-das', () => ({
  ...jest.requireActual('../shared/ibscbs-simples-das'),
  simplesDasRegimeActive: jest.fn(),
}))

import pool from '../shared/db/connection'
import { readInvoiceLives, readInvoiceFiscal, lockInvoice } from '../shared/invoice'
import { getConfigContent } from '../shared/interface-config'
import { readFileSync } from 'fs'
import { join } from 'path'
import { getEntityTax } from '../shared/entity-tax/entity-tax.repository'
import { simplesDasRegimeActive } from '../shared/ibscbs-simples-das'
import { getOrderFiscalEffect, actOnServiceTitleCheck } from '../modules/billing/billing.service'
import {
  readServiceTitleCheck, ServiceTitleCheckError, ServiceTitleCheckInputs, recordServiceTitleCheckAct,
} from '@shared/service-title-check'
import { ErrorCodes } from '@shared/errors/error-codes'
import { FiscalVoiceUnavailableError } from '@shared/fiscal-voice'
import { serviceView, unrecorded, rawServiceAuthorityRow, RawServiceAuthorityRow } from '../test-setup/fiscal-voice-rows'

const q = (pool as any).query as jest.Mock

interface Db {
  /** A linha do ramo de serviço (`tb_invoice_service`), como o SELECT da peça a devolve; `null` = sem ramo. */
  service: { totalValue: string | null; issValue: string | null; issWithheld: 'S' | 'N' } | null
  /** As linhas da view dos valores do fisco (cruas). */
  authority: RawServiceAuthorityRow[]
  /** A soma dos complementos da vida, como o banco a devolve; por vida quando o teste troca de vida. */
  complements: string | Record<number, string>
  /** Os atos por tentativa. */
  acts: Record<number, { kind: string; userId: number; createdAt: string | null; complementParcel: number | null }>
  emissionDate: string | null
  /** O que o pedido tem de mercadoria — nunca deve ser lido pela conferência (D-IB151). */
  invoiceValue?: string
  /** A última parcela viva do pedido (mudança 5); `null` = nenhuma. */
  lastParcel?: { parcel: number; paymentTypeId: number; kind: string; operation: string } | null
  /** Os títulos das parcelas n e n+1 (padrão: o da última parcela, vivo). */
  bills?: { parcel: number; kind: string; operation: string; deleted: 'S' | 'N' }[]
}

const sqls: { sql: string; params: unknown[] }[] = []
function routeDb(db: Db): void {
  sqls.length = 0
  q.mockImplementation(async (sql: string, params: unknown[] = []) => {
    sqls.push({ sql, params })
    if (/^\s*INSERT INTO/.test(sql)) return [{ affectedRows: 1 }, []]
    if (/ORDER BY parcel DESC LIMIT 1 FOR UPDATE/.test(sql)) {
      return [db.lastParcel ? [{ parcel: db.lastParcel.parcel, paymentTypeId: db.lastParcel.paymentTypeId }] : [], []]
    }
    if (/tb_financial_bills[\s\S]*parcel IN \(\?, \?\) FOR UPDATE/.test(sql)) {
      const l = db.lastParcel
      return [db.bills ?? (l ? [{ parcel: l.parcel, kind: l.kind, operation: l.operation, deleted: 'N' }] : []), []]
    }
    if (/DATE_FORMAT\(NOW\(\)/.test(sql)) return [[{ createdAt: '2027-02-10 14:00:00' }], []]
    if (/vw_invoice_service_transmission_ibscbs/.test(sql)) return [db.authority, []]
    if (/FROM `[a-z_0-9]+`\.tb_invoice_service\b/.test(sql)) return [db.service ? [db.service] : [], []]
    if (/SUM\(difference_value\)/.test(sql)) {
      return [[{ total: typeof db.complements === 'string' ? db.complements : (db.complements[Number(params[2])] ?? '0.00') }], []]
    }
    if (/act_kind AS kind/.test(sql)) {
      const act = db.acts[Number(params[2])]
      return [act ? [act] : [], []]
    }
    if (/dt_emission/.test(sql)) return [db.emissionDate ? [{ emissionDate: db.emissionDate }] : [], []]
    throw new Error(`SQL não esperado no teste: ${sql.slice(0, 80)}`)
  })
}

const SERVICE_100 = { totalValue: '100.00', issValue: '5.00', issWithheld: 'N' as const }
const base = (over: Partial<Db> = {}): Db => ({
  service: SERVICE_100, authority: [rawServiceAuthorityRow()], complements: '0.00', acts: {}, emissionDate: '2027-02-10', ...over,
})
const inputs = (over: Partial<ServiceTitleCheckInputs> = {}): ServiceTitleCheckInputs => ({
  schemaName: 'setes_x', institutionId: 1, orderId: 7400, lifeEvent: 1, current: serviceView(),
  simplesDasActive: jest.fn().mockResolvedValue(false), ...over,
})

beforeEach(() => { jest.clearAllMocks() })

describe('IBS.E9.P2 (mudança 4) — a conferência na leitura, um caso por veredito', () => {
  it('confere: o fisco devolve o líquido do ERP; o regime nem é lido', async () => {
    routeDb(base())
    const i = inputs()
    const r = await readServiceTitleCheck(pool as any, i)
    expect(r).toMatchObject({ attempt: 1, verdict: 'confere', difference: '0.00', erpNetValue: '100.00', complementsValue: '0.00',
      authority: { totalInvoiceValue: '100.00', ibsTotalValue: '0.10', cbsValue: '0.90' }, act: null, pending: false })
    expect(i.simplesDasActive).not.toHaveBeenCalled()
  })

  it('confere com R$ 0,01 de diferença; diverge-maior com R$ 0,02', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '100.01' })] }))
    expect((await readServiceTitleCheck(pool as any, inputs()))!.verdict).toBe('confere')
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '100.02' })] }))
    expect((await readServiceTitleCheck(pool as any, inputs()))!).toMatchObject({ verdict: 'diverge-maior', difference: '0.02', pending: true })
  })

  it('diverge-maior: a diferença é o IBS/CBS e o regime é o regular — pendência até o ato', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })] }))
    const i = inputs()
    const r = await readServiceTitleCheck(pool as any, i)
    expect(r).toMatchObject({ verdict: 'diverge-maior', difference: '1.00', act: null, pending: true })
    expect(i.simplesDasActive).toHaveBeenCalledTimes(1)
  })

  it('explicada-das: a mesma diferença com o Simples no DAS na data (rede de segurança, D-IB154) — sem pendência', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })] }))
    const r = await readServiceTitleCheck(pool as any, inputs({ simplesDasActive: jest.fn().mockResolvedValue(true) }))
    expect(r).toMatchObject({ verdict: 'explicada-das', difference: '1.00', pending: false })
  })

  it('diverge-menor: o fisco cobrou menos — sempre pendência, e o regime não é lido', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '99.00' })] }))
    const i = inputs()
    expect(await readServiceTitleCheck(pool as any, i)).toMatchObject({ verdict: 'diverge-menor', difference: '-1.00', pending: true })
    expect(i.simplesDasActive).not.toHaveBeenCalled()
  })

  it('não conferido (D-IB152): sem linha na view, vigente não autorizada ou sem vigente — informação, sem pendência', async () => {
    routeDb(base({ authority: [] }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toMatchObject({ verdict: 'nao-conferido', difference: null, authority: null, pending: false })
    routeDb(base())
    const rejected = await readServiceTitleCheck(pool as any, inputs({ current: unrecorded({ lastKind: 'R', lastCode: 'E0001' }) }))
    expect(rejected).toMatchObject({ verdict: 'nao-conferido', pending: false })
    expect(sqls.some(x => /vw_invoice_service_transmission_ibscbs/.test(x.sql))).toBe(false)   // nem lê a view
    routeDb(base())
    expect(await readServiceTitleCheck(pool as any, inputs({ current: null }))).toMatchObject({ verdict: 'nao-conferido', attempt: null, act: null })
  })

  it('a linha da view de OUTRA tentativa não serve à vigente: não conferido', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ attempt: 1 })] }))
    const r = await readServiceTitleCheck(pool as any, inputs({ current: serviceView({ attempt: 2 }) }))
    expect(r).toMatchObject({ attempt: 2, verdict: 'nao-conferido' })
  })

  it('a nota sem o ramo de serviço não tem conferência (null), e a view nem é lida', async () => {
    routeDb(base({ service: null }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toBeNull()
    expect(sqls.some(x => /vw_invoice_service_transmission_ibscbs/.test(x.sql))).toBe(false)
  })

  it('a view lida pela porta com a nota inteira e a vida pedidas (o terminal do ERP web e a vida da nota)', async () => {
    routeDb(base())
    await readServiceTitleCheck(pool as any, inputs({ lifeEvent: 1 }))
    const view = sqls.find(x => /vw_invoice_service_transmission_ibscbs/.test(x.sql))!
    expect(view.sql).toContain('`fiscal_api`.vw_invoice_service_transmission_ibscbs')
    expect(view.params).toEqual([1, 7400, 0, 1])
  })
})

describe('IBS.E9.P2 (mudança 4) — o valor do ERP e os complementos', () => {
  it('pedido com mercadoria e serviço (D-IB151): só o ramo de serviço entra — o total da nota não é lido', async () => {
    routeDb(base({ service: { totalValue: '100.00', issValue: '5.00', issWithheld: 'N' }, invoiceValue: '350.00' }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toMatchObject({ verdict: 'confere', erpNetValue: '100.00' })
    expect(sqls.some(x => /tb_invoice\b(?!_)/.test(x.sql) && !/tb_invoice_service|tb_invoice_title_check_act/.test(x.sql))).toBe(false)
  })

  it('ISS retido de 5% sobre R$ 100,00 (D-IB153): o líquido é 95,00 — confere quando o fisco devolve o líquido', async () => {
    const withheld = { totalValue: '100.00', issValue: '5.00', issWithheld: 'S' as const }
    routeDb(base({ service: withheld, authority: [rawServiceAuthorityRow({ totalInvoiceValue: '95.00' })] }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toMatchObject({ verdict: 'confere', erpNetValue: '95.00', difference: '0.00' })
    // o bruto contra o líquido do fisco seria "diverge-maior" de 5,00: a conferência não usa o bruto
    routeDb(base({ service: withheld, authority: [rawServiceAuthorityRow({ totalInvoiceValue: '100.00' })] }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toMatchObject({ verdict: 'diverge-maior', difference: '5.00' })
  })

  it('o complemento já gerado na vida entra na conta (D-IB150): depois dele, a nota confere', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })], complements: '1.00',
      acts: { 1: { kind: 'complement', userId: 9, createdAt: '2027-02-10 13:00:00', complementParcel: 3 } } }))
    const r = await readServiceTitleCheck(pool as any, inputs())
    expect(r).toMatchObject({ verdict: 'confere', complementsValue: '1.00', pending: false,
      act: { kind: 'complement', userId: 9, complementParcel: 3 } })
    const sum = sqls.find(x => /SUM\(difference_value\)/.test(x.sql))!
    expect(sum.sql).toMatch(/life_event = \?/)
    expect(sum.sql).toMatch(/act_kind = 'complement'/)
    expect(sum.params).toEqual([1, 7400, 1])
  })

  it('a ciência da tentativa fecha a pendência do diverge-maior; o veredito fica', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })],
      acts: { 1: { kind: 'acknowledged', userId: 9, createdAt: '2027-02-10 13:00:00', complementParcel: null } } }))
    expect(await readServiceTitleCheck(pool as any, inputs())).toMatchObject({ verdict: 'diverge-maior', pending: false,
      act: { kind: 'acknowledged', complementParcel: null } })
  })

  it('valor do ramo fora do formato, ISS retido maior que o serviço ou ato de tipo desconhecido falham ALTO', async () => {
    routeDb(base({ service: { totalValue: null, issValue: null, issWithheld: 'N' } }))
    await expect(readServiceTitleCheck(pool as any, inputs())).rejects.toBeInstanceOf(ServiceTitleCheckError)
    routeDb(base({ service: { totalValue: '10.00', issValue: '10.01', issWithheld: 'S' } }))
    await expect(readServiceTitleCheck(pool as any, inputs())).rejects.toBeInstanceOf(ServiceTitleCheckError)
    routeDb(base({ service: { totalValue: '10.00', issValue: null, issWithheld: 'S' } }))
    await expect(readServiceTitleCheck(pool as any, inputs())).rejects.toBeInstanceOf(ServiceTitleCheckError)
    routeDb(base({ acts: { 1: { kind: 'other', userId: 9, createdAt: null, complementParcel: null } } }))
    await expect(readServiceTitleCheck(pool as any, inputs())).rejects.toBeInstanceOf(ServiceTitleCheckError)
  })

  it('a view torta (valor como número) é 503 da porta — nunca "não conferido" calado', async () => {
    routeDb(base({ authority: [{ ...rawServiceAuthorityRow(), totalInvoiceValue: 100 as unknown as string }] }))
    await expect(readServiceTitleCheck(pool as any, inputs())).rejects.toBeInstanceOf(FiscalVoiceUnavailableError)
  })
})

describe('IBS.E9.P2 (mudança 4) — o GET /:orderId/fiscal-effect leva a conferência', () => {
  const institution = { institutionId: 1, schemaName: 'setes_x', userId: 9, role: 'user' } as any
  const life = { lifeEvent: 1, lastKind: 'E', invoiceDeleted: false }

  beforeEach(() => {
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, life]]))
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [serviceView()], current: serviceView() })
    ;(getEntityTax as jest.Mock).mockResolvedValue({ taxRegime: '1', simplesRegime: '3' })
  })

  it('a resposta traz serviceTitleCheck; o regime é lido pela data de emissão da nota e pelo CRT do emitente', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })] }))
    ;(simplesDasRegimeActive as jest.Mock).mockResolvedValue(true)
    const r = await getOrderFiscalEffect(institution, 7400)
    expect(r.serviceTitleCheck).toMatchObject({ verdict: 'explicada-das', pending: false })
    expect(simplesDasRegimeActive).toHaveBeenCalledWith({ institution, crt: '1', simplesRegime: '3', emissionDate: '2027-02-10' })
  })

  it('o ato vem com a hora do estabelecimento (Q-TZ1)', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })],
      acts: { 1: { kind: 'acknowledged', userId: 9, createdAt: '2027-02-10 13:00:00', complementParcel: null } } }))
    ;(simplesDasRegimeActive as jest.Mock).mockResolvedValue(false)
    const r = await getOrderFiscalEffect(institution, 7400)
    expect(r.serviceTitleCheck!.act!.createdAt).not.toBe('2027-02-10 13:00:00')
    expect(r.serviceTitleCheck!.act!.createdAt).toMatch(/^2027-02-10/)
  })

  it('gate socrático (L1): nota cancelada com registro fiscal não mostra conferência — os títulos já saíram', async () => {
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, { ...life, lastKind: 'C' }]]))
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })] }))
    const r = await getOrderFiscalEffect(institution, 7400)
    expect(r.serviceTitleCheck).toBeNull()
    expect(sqls.some(x => /vw_invoice_service_transmission_ibscbs/.test(x.sql))).toBe(false)
  })

  it('nota soft-deletada: sem conferência; nota sem ramo de serviço: null', async () => {
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, { ...life, invoiceDeleted: true }]]))
    routeDb(base())
    expect((await getOrderFiscalEffect(institution, 7400)).serviceTitleCheck).toBeNull()
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, life]]))
    routeDb(base({ service: null }))
    expect((await getOrderFiscalEffect(institution, 7400)).serviceTitleCheck).toBeNull()
  })
})

describe('IBS.E9.P2 (mudança 5) — o ato sobre o diverge-maior', () => {
  const DIVERGE = rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })
  const LAST = { parcel: 2, paymentTypeId: 4, kind: 'PA', operation: 'C' }
  const locked = (over: Record<string, unknown> = {}) => ({
    id: 7400, number: '55', serie: '1', model: '99', value: 100, status: 'E', lifeEvent: 1, lastEvent: 1, lastKind: 'E', ...over,
  })
  const act = (over: Record<string, unknown> = {}) => ({ orderId: 7400, attempt: 1, kind: 'acknowledged' as const, ...over })
  const B = { option: 'B', simplesDasActive: false }
  const record = (input = act(), ctx = B) => recordServiceTitleCheckAct(pool as any, 'setes_x', 1, 9, input as any, ctx)
  const inserts = () => sqls.filter(x => /^\s*INSERT INTO/.test(x.sql))

  beforeEach(() => {
    ;(lockInvoice as jest.Mock).mockResolvedValue(locked())
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [serviceView()], current: serviceView() })
  })

  it('a ciência grava só o ato, com os valores da conferência e a tentativa; nenhum título muda', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
    const r = await record()
    expect(r).toEqual({ orderId: 7400, attempt: 1, kind: 'acknowledged', difference: '1.00', complementParcel: null,
      createdAt: '2027-02-10 14:00:00' })
    const ins = inserts()
    expect(ins).toHaveLength(1)
    expect(ins[0].sql).toContain('`setes_x`.tb_invoice_title_check_act')
    expect(ins[0].params).toEqual([1, 7400, 1, 1, 'acknowledged', '101.00', '0.10', '0.90', '100.00', '0.00', '1.00', null, 9])
    expect((lockInvoice as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(q.mock.invocationCallOrder[0])  // a trava é o 1º
  })

  it('o complemento (opção B) cria a parcela n+1 com a diferença, o vencimento do ato e a forma e o kind da última parcela', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
    const r = await record(act({ kind: 'complement', dueDate: '2027-03-10' }))
    expect(r).toMatchObject({ kind: 'complement', difference: '1.00', complementParcel: 3 })
    const [fin, bill, row] = inserts()
    expect(fin.sql).toMatch(/INSERT INTO `setes_x`\.tb_financial\s/)
    expect(fin.sql).toMatch(/ON DUPLICATE KEY UPDATE[\s\S]*deleted = 'N'/)      // a linha morta de uma vida anterior revive
    expect(fin.params).toEqual([1, 7400, 3, '2027-03-10', 4, '1.00'])
    expect(bill.sql).toMatch(/INSERT INTO `setes_x`\.tb_financial_bills/)
    expect(bill.sql).toMatch(/'N', \?, 'N', NOW\(\)/)                          // em aberto (situation 'N'), sem baixa nem boleto
    expect(bill.params).toEqual([1, 7400, 3, '7400/55-3', 'PA', 'C'])
    expect(row.params).toEqual([1, 7400, 1, 1, 'complement', '101.00', '0.10', '0.90', '100.00', '0.00', '1.00', 3, 9])
  })

  it('o complemento com a opção A (ou sem opção) é 422 e nem trava a nota; sem vencimento é 400', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
    for (const option of ['A', null]) {
      await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' }), { option, simplesDasActive: false } as any))
        .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_COMPLEMENT_DISABLED })
    }
    await expect(record(act({ kind: 'complement' }))).rejects.toMatchObject({ statusCode: 400, code: ErrorCodes.VALIDATION_FAILED })
    expect(lockInvoice).not.toHaveBeenCalled()
    expect(sqls).toHaveLength(0)
  })

  it('fora do diverge-maior não há ato: confere, diverge-menor e explicada-das dão 422 sem gravar', async () => {
    for (const [row, das] of [[rawServiceAuthorityRow(), false], [rawServiceAuthorityRow({ totalInvoiceValue: '99.00' }), false], [DIVERGE, true]] as const) {
      routeDb(base({ authority: [row], lastParcel: LAST }))
      await expect(record(act(), { option: 'B', simplesDasActive: das }))
        .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_ACT_NOT_ALLOWED })
      expect(inserts()).toHaveLength(0)
    }
    routeDb(base({ authority: [] }))
    await expect(record()).rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_ACT_NOT_ALLOWED })  // não conferido
  })

  it('a tentativa que o usuário viu mudou: 409; a tentativa já com ato: 409 — nada gravado', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ attempt: 2, totalInvoiceValue: '101.00' })] }))
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [serviceView({ attempt: 2 })], current: serviceView({ attempt: 2 }) })
    await expect(record(act({ attempt: 1 }))).rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.SERVICE_TITLE_CHECK_CHANGED })
    routeDb(base({ authority: [DIVERGE],
      acts: { 1: { kind: 'acknowledged', userId: 9, createdAt: '2027-02-10 13:00:00', complementParcel: null } } }))
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [serviceView()], current: serviceView() })
    await expect(record()).rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.SERVICE_TITLE_ACT_EXISTS })
    expect(inserts()).toHaveLength(0)
  })

  it('o complemento sem parcela viva no pedido é 422 e não grava nem o ato', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: null }))
    await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' })))
      .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_COMPLEMENT_NO_PARCEL })
    expect(inserts()).toHaveLength(0)
  })

  // SETES-API#11 (CANC.E6.P1): a homologação se comporta como a produção — revê o HIGH do gate do IBS.E9.P2, que se apoiava na Q-CA5
  describe.each(['H', 'P'] as const)('a conferência e o ato no ambiente %s (o mesmo resultado nos dois)', environment => {
    const view = (over: Record<string, unknown> = {}) => serviceView({ environment, ...over } as any)
    const current = (v: ReturnType<typeof view>) => (readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [v], current: v })
    beforeEach(() => current(view()))

    it('o veredito sai dos valores do fisco: confere, diverge-maior e diverge-menor', async () => {
      for (const [total, verdict, pending] of [['100.00', 'confere', false], ['101.00', 'diverge-maior', true], ['99.00', 'diverge-menor', true]] as const) {
        routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: total })] }))
        expect(await readServiceTitleCheck(pool as any, inputs({ current: view() }))).toMatchObject({ verdict, pending })
      }
    })

    it('o complemento (opção B, com vencimento) grava a parcela n+1, o título e o ato', async () => {
      routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
      expect(await record(act({ kind: 'complement', dueDate: '2027-03-10' }))).toMatchObject({ kind: 'complement', difference: '1.00', complementParcel: 3 })
      expect(inserts()).toHaveLength(3)
    })

    it('o complemento exige a opção da empresa (422) e o vencimento (400); nada gravado', async () => {
      routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
      await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' }), { option: 'A', simplesDasActive: false }))
        .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_COMPLEMENT_DISABLED })
      await expect(record(act({ kind: 'complement' }))).rejects.toMatchObject({ statusCode: 400, code: ErrorCodes.VALIDATION_FAILED })
      expect(inserts()).toHaveLength(0)
    })

    it('a nota que o fisco não autorizou (cancelada, rejeitada, cancelamento em voo) segue não conferida e sem ato', async () => {
      const notAuthorized = [view({ lastKind: 'C', lastCode: '101101' }), view({ lastKind: 'K' }),
        view({ lastKind: 'R', authorityRecorded: 'N', accessKey: null, nfseNumber: null, dhProc: null })]
      for (const v of notAuthorized) {
        routeDb(base({ authority: [DIVERGE], lastParcel: LAST }))
        expect(await readServiceTitleCheck(pool as any, inputs({ current: v }))).toMatchObject({ verdict: 'nao-conferido', pending: false })
        current(v)
        await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' })))
          .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_ACT_NOT_ALLOWED })
        expect(inserts()).toHaveLength(0)
      }
    })
  })

  it('gate adversarial (MEDIUM): parcela viva sem título não some — o complemento recusa em vez de cair em cima dela', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: { parcel: 3, paymentTypeId: 4, kind: 'PA', operation: 'C' },
      bills: [{ parcel: 3, kind: 'PA', operation: 'C', deleted: 'S' }] }))
    await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' })))
      .rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_COMPLEMENT_NO_PARCEL })
    const fin = sqls.find(x => /ORDER BY parcel DESC LIMIT 1 FOR UPDATE/.test(x.sql))!
    expect(fin.sql).not.toMatch(/JOIN/)                                    // o financeiro sozinho, travado
    expect(inserts()).toHaveLength(0)
  })

  it('gate adversarial (MEDIUM): o n+1 com título vivo nunca é sobrescrito — 409 e nada gravado', async () => {
    routeDb(base({ authority: [DIVERGE], lastParcel: LAST,
      bills: [{ parcel: 2, kind: 'PA', operation: 'C', deleted: 'N' }, { parcel: 3, kind: 'PA', operation: 'C', deleted: 'N' }] }))
    await expect(record(act({ kind: 'complement', dueDate: '2027-03-10' })))
      .rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.SERVICE_TITLE_COMPLEMENT_PARCEL_TAKEN })
    expect(inserts()).toHaveLength(0)
    // o n+1 MORTO (de uma vida anterior) revive normalmente
    routeDb(base({ authority: [DIVERGE], lastParcel: LAST,
      bills: [{ parcel: 2, kind: 'PA', operation: 'C', deleted: 'N' }, { parcel: 3, kind: 'X', operation: 'D', deleted: 'S' }] }))
    expect(await record(act({ kind: 'complement', dueDate: '2027-03-10' }))).toMatchObject({ complementParcel: 3 })
    expect(inserts()[1].params).toEqual([1, 7400, 3, '7400/55-3', 'PA', 'C'])
  })

  it('sem tentativa vigente o ato é 422 NOT_APPLICABLE, não o 409 de "outra tentativa"', async () => {
    routeDb(base({ authority: [DIVERGE] }))
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [], current: null })
    await expect(record()).rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_CHECK_NOT_APPLICABLE })
  })

  it('nota sem ramo de serviço, sem vida ou cancelada: 422 NOT_APPLICABLE', async () => {
    routeDb(base({ service: null }))
    await expect(record()).rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_CHECK_NOT_APPLICABLE })
    for (const over of [{ lifeEvent: null }, { lastKind: 'C' }]) {
      ;(lockInvoice as jest.Mock).mockResolvedValue(locked(over))
      routeDb(base({ authority: [DIVERGE] }))
      await expect(record()).rejects.toMatchObject({ statusCode: 422, code: ErrorCodes.SERVICE_TITLE_CHECK_NOT_APPLICABLE })
    }
  })

  it('uma tentativa nova da NFS-e reabre a conferência: o ato da tentativa anterior não fecha a nova', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ attempt: 2, totalInvoiceValue: '101.00' })],
      acts: { 1: { kind: 'acknowledged', userId: 9, createdAt: '2027-02-10 13:00:00', complementParcel: null } } }))
    const r = await readServiceTitleCheck(pool as any, inputs({ current: serviceView({ attempt: 2 }) }))
    expect(r).toMatchObject({ attempt: 2, verdict: 'diverge-maior', act: null, pending: true })
  })

  it('refaturar (vida nova): o complemento da vida anterior não entra na conta da nova', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ lifeEvent: 2, totalInvoiceValue: '101.00' } as any)], complements: { 1: '1.00', 2: '0.00' } }))
    const r = await readServiceTitleCheck(pool as any, inputs({ lifeEvent: 2, current: serviceView({ lifeEvent: 2 } as any) }))
    expect(r).toMatchObject({ verdict: 'diverge-maior', complementsValue: '0.00', difference: '1.00', pending: true })
    expect(sqls.find(x => /SUM\(difference_value\)/.test(x.sql))!.params).toEqual([1, 7400, 2])
  })

  it('o cancelamento da nota leva o título complementar junto: o soft-delete do financeiro não filtra parcela', () => {
    const src = readFileSync(join(__dirname, '../shared/invoice/invoice-cancel.ts'), 'utf8')
    for (const table of ['tb_financial', 'tb_financial_bills']) {
      const m = src.match(new RegExp('UPDATE \\\\`\\$\\{s\\}\\\\`\\.' + table + " SET deleted = 'S'[^`]*"))
      expect(m).not.toBeNull()
      expect(m![0]).not.toMatch(/parcel/)
    }
  })
})

describe('IBS.E9.P2 (mudança 5) — o POST /:orderId/title-check-act (serviço)', () => {
  const institution = { institutionId: 1, schemaName: 'setes_x', userId: 9, role: 'user' } as any
  const conn = { query: q, beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), destroy: jest.fn() }

  beforeEach(() => {
    ;(pool as any).getConnection.mockResolvedValue(conn)
    ;(lockInvoice as jest.Mock).mockResolvedValue({ id: 7400, number: '55', lifeEvent: 1, lastEvent: 1, lastKind: 'E' })
    ;(readInvoiceFiscal as jest.Mock).mockResolvedValue({ service: [serviceView()], current: serviceView() })
    ;(getEntityTax as jest.Mock).mockResolvedValue({ taxRegime: '1', simplesRegime: '3' })
    ;(simplesDasRegimeActive as jest.Mock).mockResolvedValue(false)
    ;(getConfigContent as jest.Mock).mockResolvedValue('B')
  })

  it('lê a opção e o regime ANTES da transação, grava, faz commit e devolve a hora do estabelecimento', async () => {
    routeDb(base({ authority: [rawServiceAuthorityRow({ totalInvoiceValue: '101.00' })], lastParcel: { parcel: 1, paymentTypeId: 4, kind: 'R', operation: 'C' } }))
    const r = await actOnServiceTitleCheck(institution, 7400, { attempt: 1, kind: 'complement', dueDate: '2027-03-10' })
    expect(getConfigContent).toHaveBeenCalledWith(institution, 'billing', 'service_total_divergence')
    expect((getConfigContent as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(conn.beginTransaction.mock.invocationCallOrder[0])
    expect((simplesDasRegimeActive as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(conn.beginTransaction.mock.invocationCallOrder[0])
    expect(conn.commit).toHaveBeenCalledTimes(1)
    expect(conn.release).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ kind: 'complement', complementParcel: 2, difference: '1.00' })
    expect(r.createdAt).not.toBe('2027-02-10 14:00:00')
    expect(r.createdAt).toMatch(/^2027-02-10/)
  })

  it('o erro desfaz a transação e solta a conexão', async () => {
    routeDb(base())                                                      // confere: ato não permitido
    await expect(actOnServiceTitleCheck(institution, 7400, { attempt: 1, kind: 'acknowledged' }))
      .rejects.toMatchObject({ statusCode: 422 })
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).not.toHaveBeenCalled()
    expect(conn.release).toHaveBeenCalledTimes(1)
  })
})
