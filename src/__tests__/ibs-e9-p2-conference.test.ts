/// <reference types="jest" />
// setes-api:IBS.E9.P2, mudanças 4 e 5 da ficha `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`.
// Mudança 4: a conferência dos títulos da NFS-e na LEITURA do efeito fiscal (D-IB148, D-IB151 a D-IB154), com driver falso (o banco do
// ERP e a view dos valores do fisco respondem por SQL) e as linhas reais da view (`test-setup/fiscal-voice-rows.ts`, pelo mapa do núcleo).
jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/invoice', () => ({
  ...jest.requireActual('../shared/invoice'),
  readInvoiceLives: jest.fn(),
  readInvoiceFiscal: jest.fn(),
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
jest.mock('../shared/ibscbs-simples-das', () => ({
  ...jest.requireActual('../shared/ibscbs-simples-das'),
  simplesDasRegimeActive: jest.fn(),
}))

import pool from '../shared/db/connection'
import { readInvoiceLives, readInvoiceFiscal } from '../shared/invoice'
import { getEntityTax } from '../shared/entity-tax/entity-tax.repository'
import { simplesDasRegimeActive } from '../shared/ibscbs-simples-das'
import { getOrderFiscalEffect } from '../modules/billing/billing.service'
import { readServiceTitleCheck, ServiceTitleCheckError, ServiceTitleCheckInputs } from '@shared/service-title-check'
import { FiscalVoiceUnavailableError } from '@shared/fiscal-voice'
import { serviceView, unrecorded, rawServiceAuthorityRow, RawServiceAuthorityRow } from '../test-setup/fiscal-voice-rows'

const q = (pool as any).query as jest.Mock

interface Db {
  /** A linha do ramo de serviço (`tb_invoice_service`), como o SELECT da peça a devolve; `null` = sem ramo. */
  service: { totalValue: string | null; issValue: string | null; issWithheld: 'S' | 'N' } | null
  /** As linhas da view dos valores do fisco (cruas). */
  authority: RawServiceAuthorityRow[]
  /** A soma dos complementos da vida, como o banco a devolve. */
  complements: string
  /** Os atos por tentativa. */
  acts: Record<number, { kind: string; userId: number; createdAt: string | null; complementParcel: number | null }>
  emissionDate: string | null
  /** O que o pedido tem de mercadoria — nunca deve ser lido pela conferência (D-IB151). */
  invoiceValue?: string
}

const sqls: { sql: string; params: unknown[] }[] = []
function routeDb(db: Db): void {
  sqls.length = 0
  q.mockImplementation(async (sql: string, params: unknown[] = []) => {
    sqls.push({ sql, params })
    if (/vw_invoice_service_transmission_ibscbs/.test(sql)) return [db.authority, []]
    if (/FROM `[a-z_0-9]+`\.tb_invoice_service\b/.test(sql)) return [db.service ? [db.service] : [], []]
    if (/SUM\(difference_value\)/.test(sql)) return [[{ total: db.complements }], []]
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

  it('nota soft-deletada: sem conferência; nota sem ramo de serviço: null', async () => {
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, { ...life, invoiceDeleted: true }]]))
    routeDb(base())
    expect((await getOrderFiscalEffect(institution, 7400)).serviceTitleCheck).toBeNull()
    ;(readInvoiceLives as jest.Mock).mockResolvedValue(new Map([[7400, life]]))
    routeDb(base({ service: null }))
    expect((await getOrderFiscalEffect(institution, 7400)).serviceTitleCheck).toBeNull()
  })
})
