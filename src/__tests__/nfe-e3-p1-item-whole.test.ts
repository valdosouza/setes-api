/// <reference types="jest" />
// NFE.E3.P1 (PM-69) — o item de R$ 10.000,00 ou mais vai INTEIRO do pedido ao que o faturamento grava para a nfe-api ler (ficha
// projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e3-p1-valor-do-item-inteiro.md, mudança 4). Só teste, com o banco dublado:
//   (a) o corpo passa pelo DTO e chega ao INSERT de `tb_order_item` com o valor unitário inteiro;
//   (b) o faturamento de 1 × 99.000,00 com regra que escreve a base (CSOSN 900) grava `base_value` 99000 e o `value` da alíquota;
//   (c) com regra que não escreve a base (CSOSN 101) grava o crédito (`cred_calc_aliq`, `cred_expl_value`) sobre 99000;
//   (d) o total do item (`calcMerchandiseValue`) é 99.000,00;
//   (e) as colunas que recebem esses valores são as que a migration 093 alarga.
// O que este arquivo prova: o CÓDIGO não corta nem troca o valor no caminho. O defeito era a coluna, e aqui o banco é dublado —
// (a) a (d) passam também sem a 093. Que a coluna guarda e devolve o valor inteiro é a prova no motor
// (`scripts/prove-093-order-item-value-precision.ts`, item ii); o elo entre as duas é o caso (e), lido do SQL.
import fs from 'fs'
import path from 'path'
import pool from '../shared/db/connection'
import { splitStatements } from '../migrations/runner'
import { orderItemDto } from '../modules/orders/orders.dto'
import { addItem } from '../modules/orders/orders.repository'
import { invoiceOrder } from '../modules/billing/billing.service'
import { TAX_CALC_RECORD } from '../modules/billing/billing.repository'
import { calcMerchandiseValue } from '../shared/tax-rule'
import * as taxRule from '../shared/tax-rule'

// As fronteiras do faturamento são as mesmas dubladas em billing.test.ts (cada uma tem teste próprio); aqui só o valor do item.
jest.mock('../shared/ibscbs-assessment', () => ({
  __esModule: true,
  previewIbscbsAssessmentRefusal: jest.fn().mockResolvedValue(null),
  ibscbsAssessmentAt: jest.fn().mockResolvedValue({ assessment: '1', validFrom: null }),
  isIsoDate: (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v),
}))
jest.mock('../shared/ibscbs-simples-rate', () => ({
  ...jest.requireActual('../shared/ibscbs-simples-rate'),
  simplesRateAt: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/ibscbs-rate', () => ({
  __esModule: true,
  loadIbscbsAliqTable: jest.fn(async () => [...jest.requireActual('../shared/ibscbs-calculation').IBSCBS_LEGAL_ALIQS]),
}))
// a data de emissão é FIXA em 2026: o teste não depende do relógio (de 2027 em diante o Simples lê o percentual do mês)
jest.mock('../shared/invoice/emission-date', () => ({
  ...jest.requireActual('../shared/invoice/emission-date'),
  invoiceEmissionDateFor: jest.fn().mockResolvedValue('2026-12-15'),
}))
jest.mock('../shared/service-ibscbs-declaration', () => ({
  __esModule: true,
  declareServiceIbscbs: jest.fn().mockResolvedValue({ group: null, nbs: null, omitted: ['not-classified'] }),
  previewServiceIbscbs: jest.fn().mockResolvedValue(null),
}))
jest.mock('../modules/billing/billing.input-print', () => ({
  ...jest.requireActual('../modules/billing/billing.input-print'),
  assertBillingInputsUnchanged: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../modules/billing/billing.content', () => ({
  ...jest.requireActual('../modules/billing/billing.content'),
  loadInvoiceContent: jest.fn(),
}))
jest.mock('../shared/invoice-sequence-control', () => ({
  ...jest.requireActual('../shared/invoice-sequence-control'),
  syncInvoiceSequence: jest.fn(),
}))
jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/invoice-series', () => ({ __esModule: true, invoiceSerieFor: jest.fn().mockResolvedValue('1') }))
jest.mock('../shared/tax-rule', () => {
  const actual = jest.requireActual('../shared/tax-rule')
  const loadPiecesInner = jest.fn()
  const loadPieces = async (...args: unknown[]) => {
    const pieces = (await loadPiecesInner(...args)) ?? {}
    return 'ibscbs' in pieces ? pieces : { ...pieces, ibscbs: { classificationCode: '000001' } }
  }
  return { ...actual, findTaxRule: jest.fn(), loadPieces, __loadPiecesInner: loadPiecesInner }
})
jest.mock('../shared/ibscbs-classification', () => ({
  ...jest.requireActual('../shared/ibscbs-classification'),
  findClassificationAt: jest.fn().mockResolvedValue({
    code: '000001', cst: '000', applicable: true, requiresRegularTaxation: false, ibsReductionPpm: 0, cbsReductionPpm: 0,
  }),
}))
jest.mock('../modules/state-tax-rates/state-tax-rates.repository', () => ({
  resolveMvaAliq: jest.fn().mockResolvedValue(null),
  resolveFcpAliq: jest.fn().mockResolvedValue(null),
}))
// a alíquota do crédito do Simples é configuração única do estabelecimento (billing/sn_credit_aliq): 2,5%
jest.mock('../shared/interface-config', () => ({
  getConfigContent: jest.fn(async (_inst: unknown, moduleKey: string, name: string) =>
    (moduleKey === 'billing' && name === 'sn_credit_aliq' ? '2.5' : null)),
  getConfigContentFor: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/financial-settlement', () => ({
  tryAutoSettleByContract: jest.fn().mockResolvedValue({ settled: false, reason: 'NO_CONTRACT' }),
}))
jest.mock('../shared/order-return', () => ({
  buildReturnPlan: jest.fn().mockResolvedValue({ issues: [], plan: null }),
  getSaleOrderInfo: jest.fn().mockResolvedValue(null),
  getAnchor: jest.fn().mockResolvedValue(null),
  assertReturnableInTx: jest.fn().mockResolvedValue(undefined),
  persistReturn: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/invoice', () => ({
  __esModule: true,
  issueInvoice: jest.fn(async () => ({ invoiceNumber: '1', event: 1 })),
}))
jest.mock('../shared/service-order', () => ({
  __esModule: true,
  hasServiceOrderCycle: jest.fn().mockResolvedValue(false),
}))
jest.mock('../shared/commission', () => ({
  resolveCommissionAliq: jest.fn().mockResolvedValue(0),
  getPostedItemCommissions: jest.fn().mockResolvedValue([]),
  insertCommissions: jest.fn().mockResolvedValue([]),
}))

const mockQuery = (pool as any).query as jest.Mock
const getConnection = (pool as any).getConnection as jest.Mock
const mockLoadPieces = (taxRule as any).__loadPiecesInner as jest.Mock
const mockIssueInvoice = (jest.requireMock('../shared/invoice') as any).issueInvoice as jest.Mock
const SCHEMA = 'setes_setes'
const inst = { institutionId: 1, userId: 7, role: 'admin', schemaName: SCHEMA }

/**
 * O que um INSERT grava, por COLUNA: casa a lista de colunas com a lista de VALUES do próprio comando e distribui os parâmetros
 * pelos `?`, na ordem — o teste lê "a coluna `base_value` recebeu 99000", não "o décimo parâmetro".
 */
function writtenColumns(call: unknown[]): Record<string, unknown> {
  const m = /\(([^)]+)\)\s*VALUES\s*\(([^)]+)/.exec(String(call[0]))
  if (!m) throw new Error('o comando não é um INSERT … VALUES')
  const columns = m[1].split(',').map(c => c.trim().replace(/`/g, ''))
  const values = m[2].split(',').map(v => v.trim())
  const params = [...(call[1] as unknown[])]
  const out: Record<string, unknown> = {}
  values.forEach((v, i) => { if (v === '?') out[columns[i]] = params.shift() })
  if (params.length > 0 && values.filter(v => v === '?').length !== (call[1] as unknown[]).length) {
    throw new Error('parâmetros e `?` do INSERT não casam')
  }
  return out
}

beforeEach(() => {
  jest.clearAllMocks()
  mockQuery.mockResolvedValue([[{ 1: 1 }]])
})

// ---------------------------------------------------------------------------------------------------------------------------
// (a) do corpo ao INSERT do item
// ---------------------------------------------------------------------------------------------------------------------------
describe('(a) o corpo passa pelo DTO e chega INTEIRO ao INSERT de tb_order_item', () => {
  it.each([
    [10000],
    [99000],
    [10000.5],
    [9999999.99],
  ])('valor unitário %p', async (unitValue) => {
    const parsed = orderItemDto.parse({ productId: 3, quantity: 1, unitValue })
    expect(parsed.unitValue).toBe(unitValue)

    const conn = {
      beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
      query: jest.fn()
        .mockResolvedValueOnce([[{ status: 'A' }]])          // lockOpenOrder
        .mockResolvedValueOnce([[{ kind: 'P' }]])            // produto ativo
        .mockResolvedValueOnce([[{ nextId: 1 }]])            // MAX+1 do item
        .mockResolvedValueOnce([{ affectedRows: 1 }])        // INSERT do item
        .mockResolvedValueOnce([[{ itemsQtde: 1, productQtde: 1, productValue: unitValue, discountValue: 0 }]])
        .mockResolvedValueOnce([{}]),                        // totalizador
    }
    getConnection.mockResolvedValue(conn)

    await expect(addItem(10, parsed, SCHEMA, 1)).resolves.toBe(1)

    const insert = conn.query.mock.calls.find(c => /INSERT INTO `setes_setes`\.tb_order_item\b/.test(String(c[0])))!
    expect(writtenColumns(insert)).toMatchObject({ tb_order_id: 10, tb_product_id: 3, quantity: 1, unit_value: unitValue, discount_value: 0 })
    const totalizer = conn.query.mock.calls.find(c => /INSERT INTO[\s\S]*tb_order_totalizer/.test(String(c[0])))!
    expect(totalizer[1]).toEqual(expect.arrayContaining([unitValue]))
    expect(conn.commit).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// (b), (c) e (d) do item ao que o faturamento grava
// ---------------------------------------------------------------------------------------------------------------------------
describe('o faturamento de 1 × R$ 99.000,00 grava o cálculo sobre o valor inteiro', () => {
  const SIMPLES = '1 - Simples Nacional'
  const item = (over: Record<string, unknown> = {}) => ({
    id: 1, kind: 'Sale', productId: 100, quantity: 1, unitValue: 99000, discountValue: 0, productKind: 'P',
    ncm: '84713012', origin: '0', cest: '', kind_tributary: '1', purpose: '1', simplesActivity: null, ...over,
  })
  const icmsPiece = (over: Record<string, unknown> = {}) => ({
    cstNr: null, csosn: '900', modBc: '3', dischargeId: null, aliq: 18, aliqReduction: 0, baseReduction: 0,
    deferred: 'N', deferredAliq: null, highlight: 'N', ...over,
  })
  const entityTax = (taxRegime: string) => ({
    consumer: 'N', taxRegime, byPassSt: 'N', indIeDest: '1', issRetido: 'N', simplesActivity: null, simplesRegime: null,
  })

  /** Fatura os itens dados (emitente no regime dado) com as peças da regra; a conexão responde `[{}]` a toda gravação. */
  async function invoice(pieces: Record<string, unknown>, items = [item()], emitterRegime = SIMPLES) {
    mockQuery
      .mockResolvedValueOnce([[{ status: 'A' }]])                              // getOrderStatus
      .mockResolvedValueOnce([[{ entityId: 55 }]])                             // tb_order_sale
      .mockResolvedValueOnce([[entityTax(emitterRegime)]])                     // tributação do emitente
      .mockResolvedValueOnce([[{ stateId: 41, cityId: 1, cityIssAliq: 5 }]])
      .mockResolvedValueOnce([[entityTax('3 - Regime Normal')]])               // tributação do destinatário
      .mockResolvedValueOnce([[{ stateId: 41, cityId: 2, cityIssAliq: 3 }]])
      .mockResolvedValueOnce([items])                                          // itens do pedido
      .mockResolvedValueOnce([items.map(i => ({
        orderItemId: i.id, kind: i.kind, taxRuleId: 42, cfopId: '5102', setFinancial: 'S', origin: 'A',
      }))])
      .mockResolvedValueOnce([[{ id: 42 }]])                                   // findDeadRuleIds
      .mockResolvedValueOnce([[{ freight: 0 }]])
      .mockResolvedValueOnce([[{ expenses: 0 }]])
    mockLoadPieces.mockResolvedValueOnce(pieces)
    mockQuery.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]])   // observações da regra, gerais e IBPT
    const conn = {
      beginTransaction: jest.fn(), query: jest.fn().mockResolvedValue([{}]),
      commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    }
    getConnection.mockResolvedValue(conn)
    conn.query
      .mockResolvedValueOnce([[{ status: 'A' }]])                                              // FOR UPDATE
      .mockResolvedValueOnce([[{ paymentTypeId: 5, plots: null, deadline: null }]])            // negociação (na transação)
      .mockResolvedValueOnce([[]])                                                             // parcelas
      .mockResolvedValueOnce([[{ id: 5, description: 'BOLETO', kind: 'O', maxParcels: 6 }]])
      .mockResolvedValueOnce([[]])                                                             // tipos da forma
    const result = await invoiceOrder(inst as any, { orderId: 10, useMvaOriginal: false })
    const icmsCall = conn.query.mock.calls.find(c => /INSERT INTO `setes_setes`\.tb_order_item_icms\b/.test(String(c[0])))!
    return { result, conn, icms: writtenColumns(icmsCall) }
  }

  it('(b) regra que ESCREVE a base (CSOSN 900): base_value 99000 e o value da alíquota (18% = 17.820,00)', async () => {
    const { result, conn, icms } = await invoice({ icms: icmsPiece() })
    expect(icms).toMatchObject({
      tb_order_id: 10, tb_order_item_id: 1, cst: '900',
      [TAX_CALC_RECORD.icms.base]: 99000, [TAX_CALC_RECORD.icms.aliq]: 18, [TAX_CALC_RECORD.icms.value]: 17820,
      [TAX_CALC_RECORD.icms.operationValue]: 17820,
    })
    expect(result.totalValue).toBe(99000)
    expect(conn.commit).toHaveBeenCalledTimes(1)
    // o que a peça da nota recebe (o rascunho, 5º argumento): o total do documento e a base do ICMS inteiros
    expect(mockIssueInvoice).toHaveBeenCalledTimes(1)
    expect(mockIssueInvoice.mock.calls[0][4]).toMatchObject({
      orderId: 10, totalValue: 99000,
      merchandise: { baseIcms: 99000, icms: 17820, totalValue: 99000, quantity: 1 },
    })
  })

  it('(c) regra que NÃO escreve a base (CSOSN 101): base e valor zero, e o crédito do Simples sobre 99000 (2,5% = 2.475,00)', async () => {
    const { icms } = await invoice({ icms: icmsPiece({ csosn: '101' }) })
    expect(icms).toMatchObject({
      cst: '101',
      [TAX_CALC_RECORD.icms.base]: 0, [TAX_CALC_RECORD.icms.value]: 0,
      [TAX_CALC_RECORD.icms.creditAliq]: 2.5, [TAX_CALC_RECORD.icms.creditValue]: 2475,
    })
  })

  it('regime normal (CST 00) com 2 × R$ 10.000,00: base_value 20000 e value 3.600,00', async () => {
    const { result, icms } = await invoice(
      { icms: icmsPiece({ cstNr: '00', csosn: null }) }, [item({ quantity: 2, unitValue: 10000 })], '3 - Regime Normal')
    expect(icms).toMatchObject({ cst: '00', base_value: 20000, aliq: 18, value: 3600 })
    expect(result.totalValue).toBe(20000)
  })

  it('(d) o total do item é o valor inteiro, em 2 casas', () => {
    expect(calcMerchandiseValue(99000, 1, 0)).toBe(99000)
    expect(calcMerchandiseValue(10000, 1, 0)).toBe(10000)
    expect(calcMerchandiseValue(10000, 2, 0)).toBe(20000)
    expect(calcMerchandiseValue(9999999.99, 1, 0)).toBe(9999999.99)
    expect(calcMerchandiseValue(99000, 1, 1000.5)).toBe(97999.5)
    // o corte antigo, para comparar: o que a nota levava quando a coluna devolvia 9999.999999
    expect(calcMerchandiseValue(9999.999999, 1, 0)).toBe(10000)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------
// (e) o elo com a coluna: o que os casos acima gravam com 10.000,00 ou mais cai em coluna que a 093 alargou
// ---------------------------------------------------------------------------------------------------------------------------
describe('(e) as colunas que recebem o valor inteiro são as que a migration 093 alarga', () => {
  const SQL = path.join(__dirname, '..', 'migrations', 'sql')
  const read = (f: string) => fs.readFileSync(path.join(SQL, f), 'utf8').replace(/\r\n/g, '\n')
  /** A definição mais recente da coluna entre o baseline e os `MODIFY COLUMN` das migrations, na ordem dos arquivos. */
  function currentDefinition(table: string, column: string): string {
    const files = fs.readdirSync(SQL).filter(f => f.endsWith('.sql')).sort()
    let definition = ''
    for (const file of files) {
      const text = read(file)
      if (file.startsWith('001_')) {
        const start = text.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)
        const create = text.slice(start, text.indexOf('\n)', start))
        const m = new RegExp('\\n\\s+`' + column + '` ([^\\n]+)').exec(create)
        if (start >= 0 && m) definition = m[1].trim().replace(/,$/, '')
        continue
      }
      for (const s of splitStatements(text)) {
        if (!s.startsWith(`ALTER TABLE \`${table}\``)) continue
        const m = new RegExp('(?:MODIFY|CHANGE)(?: COLUMN)? `' + column + '`\\s+([^\\n]+)').exec(s)
        if (m) definition = m[1].trim().replace(/,$/, '')
      }
    }
    return definition
  }

  it.each([
    ['tb_order_item', 'unit_value'],
    ['tb_order_item', 'discount_value'],
    ['tb_order_item_icms', TAX_CALC_RECORD.icms.base],
    ['tb_order_item_icms', TAX_CALC_RECORD.icms.value],
    ['tb_order_item_icms', TAX_CALC_RECORD.icms.baseSt],
    ['tb_order_item_icms', TAX_CALC_RECORD.icms.valueSt],
    ['tb_order_item_icms', TAX_CALC_RECORD.icms.creditValue],
  ])('%s.%s é DECIMAL(19,6) depois das migrations (no baseline era decimal(10,6))', (table, column) => {
    expect(currentDefinition(table, column).toLowerCase()).toBe('decimal(19,6) default null')
  })

  it('o que a 082 criou para o ICMS da operação e do diferimento já nasceu largo o bastante para R$ 99.000,00', () => {
    for (const column of [TAX_CALC_RECORD.icms.operationValue, TAX_CALC_RECORD.icms.deferredValue]) {
      const added = splitStatements(read(fs.readdirSync(SQL).find(f => f.startsWith('082_'))!))
        .map(s => new RegExp('ADD COLUMN (?:IF NOT EXISTS )?`' + column + '`\\s+decimal\\((\\d+),(\\d+)\\)', 'i').exec(s)).find(Boolean)
      expect(added).toBeTruthy()
      expect(Number(added![1]) - Number(added![2])).toBeGreaterThanOrEqual(7)   // 7 inteiros ou mais: cabe R$ 9.999.999,99
    }
  })
})
