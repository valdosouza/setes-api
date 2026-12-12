/// <reference types="jest" />
// Regra de Tributação (fase Faturamento Fiscal e Financeiro, decisões 1/23):
// o foco é a PARIDADE DO MOTOR com o legado (critério de sucesso 1 — as 6
// sutilezas de tributacao.md §2 + desempate com B9 corrigido) e a cascata
// seletor+peças (presença = incidência).
import pool from '../shared/db/connection'
import { NO_CRITERIA } from '../shared/list'
import {
  findTaxRule, resolveMatchStateId, resolveEffectiveSt, pickRule,
  findInvalidCatalogCodes, savePieces,
  TaxRuleMatchCriteria, TaxRuleSelector,
} from '../shared/tax-rule'
import { taxRuleBodyDto } from '../modules/tax-rules/tax-rules.dto'
import { zodToFields } from '../shared/http/controller-utils'
import { isNcm } from '../shared/validation'
import * as repo from '../modules/tax-rules/tax-rules.repository'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))

const mockQuery = (pool as any).query as jest.Mock

const baseCriteria: TaxRuleMatchCriteria = {
  institutionId: 1, productId: 10, productNcm: '84713012',
  productOrigin: '0', productSt: 'N', purpose: '1', entityId: 55,
  finalConsumer: 'N', simples: 'N', direction: 'S',
  destinationStateId: 41, emitterStateId: 41,
}

const sel = (over: Partial<TaxRuleSelector>): TaxRuleSelector => ({
  id: 1, institutionId: 1, productId: null, entityId: null, ncm: null,
  origin: '0', finalConsumer: 'N', simples: 'N', st: 'N', purpose: '1',
  direction: 'S', cfopId: null, stateId: null, observationId: null,
  taxesIbscbsId: null, ...over,
})

beforeEach(() => jest.clearAllMocks())

// ---------------------------------------------------------------------
// Motor — as 6 sutilezas
// ---------------------------------------------------------------------

describe('tax-rule match engine (paridade com o legado)', () => {
  it('sutileza 5 (presencial): não contribuinte de outra UF usa a UF do EMITENTE', () => {
    const c = { ...baseCriteria, destinationStateId: 42, emitterStateId: 41,
                presential: true, contributorIndicator: '9' }
    expect(resolveMatchStateId(c)).toBe(41)
    // sem presencial, vale a UF do destinatário
    expect(resolveMatchStateId({ ...c, presential: false })).toBe(42)
    // contribuinte isento (2) NÃO entra na regra presencial
    expect(resolveMatchStateId({ ...c, contributorIndicator: '2' })).toBe(42)
  })

  it('override do cliente (Q18): IgnorarCalculoST vira busca não-ST', () => {
    expect(resolveEffectiveSt({ ...baseCriteria, productSt: 'S',
      customerIgnoreSt: 'S' })).toBe('N')
    expect(resolveEffectiveSt({ ...baseCriteria, productSt: 'S',
      customerIgnoreSt: 'N' })).toBe('S')
    expect(resolveEffectiveSt({ ...baseCriteria, productSt: 'N',
      customerIgnoreSt: 'S' })).toBe('N')
  })

  it('sutileza 3: mesma UF exige estado exato; interestadual aceita coringa', async () => {
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes', baseCriteria)          // mesma UF (41=41)
    expect(mockQuery.mock.calls[0][0]).toContain('AND (r.tb_state_id = ?)')
    expect(mockQuery.mock.calls[0][0]).not.toContain('IS NULL)')

    jest.clearAllMocks()
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes',
      { ...baseCriteria, destinationStateId: 42 })          // interestadual
    expect(mockQuery.mock.calls[0][0])
      .toContain('AND (r.tb_state_id = ? OR r.tb_state_id IS NULL)')
  })

  it('sutileza 4 (ajuste): CFOP filtra e finalidade é forçada a 0', async () => {
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes', { ...baseCriteria, cfopId: '5102' })
    const sql = mockQuery.mock.calls[0][0] as string
    const params = mockQuery.mock.calls[0][1] as any[]
    expect(sql).toContain('AND r.tb_cfop_id = ?')
    expect(params).toContain('0')      // purpose forçada
    expect(params).not.toContain('1')  // a finalidade real do produto não viaja
  })

  it('sutileza 6 (RegraDireta): escolha por item pula a combinação', async () => {
    mockQuery.mockResolvedValue([[{ id: 77, tb_institution_id: 1,
      tb_product_id: null, tb_entity_id: null, ncm: null, origin: '0',
      final_consumer: 'N', simples: 'N', st: 'N', purpose: '1',
      direction: null, tb_cfop_id: null, tb_state_id: null,
      tb_observation_id: null, tb_taxes_ibscbs_id: 3 }]])
    const rule = await findTaxRule('setes_setes',
      { ...baseCriteria, directRuleId: 77 })
    expect(rule?.id).toBe(77)
    expect(rule?.taxesIbscbsId).toBe(3)   // IBS.E10.P2: o seletor lê o elo do registro da reforma
    expect(mockQuery.mock.calls[0][0]).toContain('WHERE id = ?')
    expect(mockQuery.mock.calls[0][0]).not.toContain('origin')
  })

  it('RegraDireta é escopada por institution (gate adversarial Onda 1): ' +
     'regra de outro estabelecimento do schema não tributa a nota', async () => {
    mockQuery.mockResolvedValue([[]])
    const rule = await findTaxRule('setes_setes',
      { ...baseCriteria, directRuleId: 77 })
    expect(rule).toBeNull()
    const sql = mockQuery.mock.calls[0][0] as string
    expect(sql).toContain('tb_institution_id = ?')
    expect(mockQuery.mock.calls[0][1]).toEqual([77, baseCriteria.institutionId])
  })

  it('decisão 35: o sentido SEMPRE filtra (NAT_SENTIDO = :sentido) e não ' +
     'tem coringa', async () => {
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes', baseCriteria)
    const sql = mockQuery.mock.calls[0][0] as string
    expect(sql).toContain('AND r.direction = ?')
    expect(sql).not.toContain('r.direction IS NULL')
    expect(mockQuery.mock.calls[0][1]).toContain('S')

    jest.clearAllMocks()
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes', { ...baseCriteria, direction: 'E' })
    expect(mockQuery.mock.calls[0][1]).toContain('E')
  })

  it('sutilezas 1/2: coringas por NULL e precedência por NCM na ordem', async () => {
    mockQuery.mockResolvedValue([[]])
    await findTaxRule('setes_setes', baseCriteria)
    const sql = mockQuery.mock.calls[0][0] as string
    expect(sql).toContain('(r.tb_product_id IS NULL OR r.tb_product_id = ?)')
    expect(sql).toContain('(r.tb_entity_id IS NULL OR r.tb_entity_id = ?)')
    expect(sql).toContain("(r.ncm IS NULL OR r.ncm = '' OR r.ncm = ?)")
    expect(sql).toContain('ORDER BY r.ncm DESC, r.id')
  })
})

// ---------------------------------------------------------------------
// Desempate (Fc_DefineTributacao com B9 corrigido)
// ---------------------------------------------------------------------

describe('pickRule (desempate)', () => {
  const c = baseCriteria

  it('prioridade: cliente > estado+produto > estado > produto > 1ª da ordem', () => {
    const byEntity = sel({ id: 1, entityId: 55 })
    const byStateProduct = sel({ id: 2, stateId: 41, productId: 10 })
    const byState = sel({ id: 3, stateId: 41 })
    const byProduct = sel({ id: 4, productId: 10 })
    const generic = sel({ id: 5 })

    expect(pickRule([generic, byEntity, byState], c, 41).id).toBe(1)
    expect(pickRule([generic, byState, byStateProduct], c, 41).id).toBe(2)
    expect(pickRule([generic, byState], c, 41).id).toBe(3)
    expect(pickRule([generic, byProduct], c, 41).id).toBe(4)
    expect(pickRule([generic, sel({ id: 6 })], c, 41).id).toBe(5)
  })

  it('B9 corrigido: o fallback por produto usa o PRODUTO, não o código da UF', () => {
    // regra cujo productId coincide com o CÓDIGO DA UF (41=PR) não pode
    // vencer por acidente quando o produto do item é outro
    const trap = sel({ id: 9, productId: 41 })
    const generic = sel({ id: 5 })
    expect(pickRule([generic, trap], { ...c, productId: 10 }, 41).id).toBe(5)
  })
})

// ---------------------------------------------------------------------
// DTO — presença = incidência
// ---------------------------------------------------------------------

describe('isNcm (peça @shared/validation — espelho em setes_validators)', () => {
  it('só 8 dígitos; nada de canonizar aqui (cerca D-CJ12)', () => {
    expect(isNcm('84713012')).toBe(true)
    expect(isNcm('00000000')).toBe(true)
    for (const v of ['', '8471301', '847130120', '8471.30.12', ' 84713012', '84713012 ', '8471301A', '８４７１３０１２']) {
      expect(isNcm(v)).toBe(false)
    }
  })
})

describe('taxRuleBodyDto', () => {
  const selector = {
    origin: '0', finalConsumer: 'N', simples: 'N', st: 'N', purpose: '1',
    direction: 'S',
  }

  it('regra sem NENHUMA peça é rejeitada', () => {
    const r = taxRuleBodyDto.safeParse({ selector })
    expect(r.success).toBe(false)
  })

  it('decisão 35: direction é obrigatória — sem "Ambos"', () => {
    const { direction: _omit, ...noDirection } = selector
    const r = taxRuleBodyDto.safeParse({ selector: noDirection,
      icms: { cstNr: '00' } })
    expect(r.success).toBe(false)
    const rNull = taxRuleBodyDto.safeParse({
      selector: { ...selector, direction: null }, icms: { cstNr: '00' } })
    expect(rNull.success).toBe(false)
  })

  it('peça ICMS exige CST ou CSOSN', () => {
    const r = taxRuleBodyDto.safeParse({ selector, icms: { aliq: 18 } })
    expect(r.success).toBe(false)
  })

  it('pisCofins não aceita kind repetido', () => {
    const r = taxRuleBodyDto.safeParse({ selector, pisCofins: [
      { kind: 'P', cst: '01' }, { kind: 'P', cst: '02' }] })
    expect(r.success).toBe(false)
  })

  it('D-PR13: NCM só PLENO (8 dígitos) — parcial nunca casaria no motor (D36, igualdade exata)', () => {
    const body = (ncm: unknown) => ({ selector: { ...selector, ncm }, icms: { cstNr: '00' } })
    for (const ncm of ['84713012', null, undefined]) {
      expect(taxRuleBodyDto.safeParse(body(ncm)).success).toBe(true)
    }
    // 2–7 dígitos (o prefixo aceito antes), 9 dígitos, máscara e letra: todos recusados
    for (const ncm of ['84', '847130', '8471301', '847130120', '8471.30.12', '8471301A', '']) {
      const r = taxRuleBodyDto.safeParse(body(ncm))
      expect(r.success).toBe(false)
      if (!r.success) {
        // o 400 do parseBody ancora no campo do payload (decisão 20 / R3 do app)
        expect(zodToFields(r.error)).toEqual(
          [{ field: 'selector.ncm', message: 'O NCM deve ter 8 dígitos' }])
      }
    }
  })

  it('regra válida: ICMS por CST + PIS/COFINS gêmeos', () => {
    const r = taxRuleBodyDto.safeParse({ selector,
      icms: { cstNr: '00', aliq: 18 },
      pisCofins: [{ kind: 'P', cst: '01', aliq: 1.65 },
                  { kind: 'C', cst: '01', aliq: 7.6 }] })
    expect(r.success).toBe(true)
  })
})

// ---------------------------------------------------------------------
// Peças — validação de catálogo (decisão 33) e invariantes de gravação
// ---------------------------------------------------------------------

describe('findInvalidCatalogCodes (decisão 33 — integridade na peça)', () => {
  it('CFOP inexistente no catálogo central é apontado como selector.cfopId', async () => {
    mockQuery.mockResolvedValue([[]])   // nenhum código encontrado
    const invalid = await findInvalidCatalogCodes(
      { icms: { cstNr: '00' } as any }, { cfopId: '9999' })
    const fields = invalid.map(i => i.field)
    expect(fields).toContain('selector.cfopId')
    expect(fields).toContain('icms.cstNr')
    // consulta do CFOP vai ao catálogo central com deleted='N'
    const cfopCall = mockQuery.mock.calls.find(
      call => (call[0] as string).includes('tb_cfop'))
    expect(cfopCall).toBeDefined()
    expect(cfopCall![0]).toContain("deleted = 'N'")
    expect(cfopCall![1]).toEqual(['9999'])
  })

  it('códigos existentes passam sem achado', async () => {
    mockQuery.mockResolvedValue([[{ id: '5102', way: 'S' }]])
    const invalid = await findInvalidCatalogCodes(
      { ipi: { cst: '50' } as any }, { cfopId: '5102', direction: 'S' })
    expect(invalid).toEqual([])
  })

  it('decisão 38: produto/cliente da especialização precisam existir', async () => {
    const { findInvalidSelectorRefs } = await import('../shared/tax-rule')
    mockQuery.mockResolvedValue([[]])   // nada encontrado
    const invalid = await findInvalidSelectorRefs('setes_setes', 1,
      { productId: 999, entityId: 888 })
    expect(invalid.map(i => i.field))
      .toEqual(['selector.productId', 'selector.entityId'])
    // produto escopado pela institution (PK composta do tb_product)
    const productCall = mockQuery.mock.calls.find(
      call => (call[0] as string).includes('tb_product'))
    expect(productCall![0]).toContain('tb_institution_id = ?')
    expect(productCall![1]).toEqual([999, 1])
    // PROD.E11.P1: o produto da regra de mercadoria é P, M ou C (predicado da peça @shared/product-kind)
    expect(productCall![0]).toContain("AND kind IN ('P', 'M', 'C')")

    jest.clearAllMocks()
    mockQuery.mockResolvedValue([[{ id: 10 }]])
    expect(await findInvalidSelectorRefs('setes_setes', 1,
      { productId: 10, entityId: null })).toEqual([])
  })

  it('decisão 35: CFOP de sentido oposto ou sem way contradiz a regra', async () => {
    mockQuery.mockResolvedValue([[{ id: '5102', way: 'S' }]])
    const opposite = await findInvalidCatalogCodes(
      {}, { cfopId: '5102', direction: 'E' })
    expect(opposite.map(i => i.field)).toContain('selector.cfopId')

    jest.clearAllMocks()
    mockQuery.mockResolvedValue([[{ id: '0000', way: null }]])
    const noWay = await findInvalidCatalogCodes(
      {}, { cfopId: '0000', direction: 'S' })
    expect(noWay.map(i => i.field)).toContain('selector.cfopId')
  })
})

describe('savePieces (invariantes do domínio)', () => {
  it('ICMS-ST sem ICMS próprio é 422 dentro da transação (P3.3)', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await expect(savePieces(conn, 'setes_setes', 1, 1,
      { icmsSt: { modBcSt: '4' } as any }))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

// ---------------------------------------------------------------------
// Repositório — lista paginada (D2/D8)
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// /catalogs — cache TTL (ponto aberto dos gates da Onda 1)
// ---------------------------------------------------------------------

describe('fetchCatalogs (cache TTL)', () => {
  it('segunda chamada dentro do TTL não volta ao banco; invalidate reabre', async () => {
    const { fetchCatalogs, invalidateCatalogCache } =
      await import('../modules/tax-rules/tax-rules.service')
    invalidateCatalogCache()
    mockQuery.mockResolvedValue([[{ id: '00', description: 'x' }]])

    await fetchCatalogs()
    const firstRound = mockQuery.mock.calls.length
    expect(firstRound).toBe(8)          // 8 catálogos em paralelo

    const again = await fetchCatalogs()
    expect(mockQuery.mock.calls.length).toBe(firstRound)  // servido do cache
    expect(again.icmsNr).toEqual([{ id: '00', description: 'x' }])

    invalidateCatalogCache()
    await fetchCatalogs()
    expect(mockQuery.mock.calls.length).toBe(firstRound * 2)
  })
})

describe('fetchEmitterCrt (D39.3 — form adapta CST × CSOSN ao regime)', () => {
  it('deriva o CRT do tax_regime do PRÓPRIO emitente; sem regime = null (fallback: form mostra os dois)', async () => {
    const { fetchEmitterCrt } =
      await import('../modules/tax-rules/tax-rules.service')

    mockQuery.mockResolvedValueOnce([[{ taxRegime: '1 - Simples Nacional' }]])
    expect(await fetchEmitterCrt('setes_setes', 1)).toBe('1')
    // entity = institution (convenção R4 do faturamento)
    expect(mockQuery.mock.calls[0][1]).toEqual(['setes_setes.tb_entity_tax', 1, 1])

    mockQuery.mockResolvedValueOnce([[]])
    expect(await fetchEmitterCrt('setes_setes', 1)).toBeNull()

    mockQuery.mockResolvedValueOnce([[{ taxRegime: null }]])
    expect(await fetchEmitterCrt('setes_setes', 1)).toBeNull()
  })
})

describe('fetchCfopOptions — alçada por sentido + UF (rodada 2026-09-01)', () => {
  const svc = () => import('../modules/tax-rules/tax-rules.service')

  it('UF do seletor = UF do emitente -> só dígito 5 (saída) / 1 (entrada)', async () => {
    const { fetchCfopOptions } = await svc()
    mockQuery
      .mockResolvedValueOnce([[{ abbreviation: 'PR' }]])   // getStateAbbreviation
      .mockResolvedValueOnce([[{ stateId: 41 }]])          // getEmitterStateId
      .mockResolvedValueOnce([[{ id: '5102', description: 'Venda' }]])
    const rows = await fetchCfopOptions(1, 'S', 41, null)
    expect(rows).toEqual([{ id: '5102', description: 'Venda' }])
    const sql = mockQuery.mock.calls[2][0] as string
    expect(sql).toContain('LEFT(id, 1) IN (?)')
    expect(mockQuery.mock.calls[2][1]).toEqual(['5', null, null, null])

    mockQuery
      .mockResolvedValueOnce([[{ abbreviation: 'PR' }]])
      .mockResolvedValueOnce([[{ stateId: 41 }]])
      .mockResolvedValueOnce([[]])
    await fetchCfopOptions(1, 'E', 41, null)
    expect(mockQuery.mock.calls[5][1]).toEqual(['1', null, null, null])
  })

  it('UF diferente do emitente -> dígito 6/2; EX -> 7/3 (sem consultar o emitente)', async () => {
    const { fetchCfopOptions } = await svc()
    mockQuery
      .mockResolvedValueOnce([[{ abbreviation: 'SP' }]])
      .mockResolvedValueOnce([[{ stateId: 41 }]])
      .mockResolvedValueOnce([[]])
    await fetchCfopOptions(1, 'S', 35, null)
    expect(mockQuery.mock.calls[2][1]).toEqual(['6', null, null, null])

    mockQuery
      .mockResolvedValueOnce([[{ abbreviation: 'EX' }]])
      .mockResolvedValueOnce([[]])
    await fetchCfopOptions(1, 'E', 54, null)
    // EX não precisa da UF do emitente — 2 queries só
    expect(mockQuery.mock.calls[4][1]).toEqual(['3', null, null, null])
  })

  it('UF vazia (coringa) -> os 3 dígitos do sentido; emitente sem UF -> mesmo+outro', async () => {
    const { fetchCfopOptions } = await svc()
    mockQuery.mockResolvedValueOnce([[]])
    await fetchCfopOptions(1, 'S', null, 'venda')
    expect(mockQuery.mock.calls[0][0] as string).toContain('LEFT(id, 1) IN (?, ?, ?)')
    expect(mockQuery.mock.calls[0][1])
      .toEqual(['5', '6', '7', '%venda%', '%venda%', '%venda%'])

    mockQuery
      .mockResolvedValueOnce([[{ abbreviation: 'SP' }]])
      .mockResolvedValueOnce([[]])   // emitente sem endereço/UF
      .mockResolvedValueOnce([[]])
    await fetchCfopOptions(1, 'S', 35, null)
    expect(mockQuery.mock.calls[3][1]).toEqual(['5', '6', null, null, null])
  })

  it('stateId inexistente -> 422 com fields[]', async () => {
    const { fetchCfopOptions } = await svc()
    mockQuery.mockResolvedValueOnce([[]]) // abbreviation não achada
    await expect(fetchCfopOptions(1, 'S', 999, null))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('D42 — coerência do código ICMS com o regime do emitente', () => {
  const { crtGroup, icmsMissingCodeForCrt, clearIcmsCodesForRegime } =
    require('../shared/tax-rule')

  it('crtGroup: 1/2 = simples, 3 = normal, resto = null', () => {
    expect(crtGroup('1')).toBe('simples')
    expect(crtGroup('2')).toBe('simples')
    expect(crtGroup('3')).toBe('normal')
    expect(crtGroup(null)).toBeNull()
    expect(crtGroup('9')).toBeNull()
  })

  it('icmsMissingCodeForCrt: Simples exige CSOSN, Normal exige CST; sem peça/CRT nada exige', () => {
    expect(icmsMissingCodeForCrt({ icms: { cstNr: '00', csosn: null } }, '1')).toBe('csosn')
    expect(icmsMissingCodeForCrt({ icms: { cstNr: null, csosn: '102' } }, '3')).toBe('cst')
    expect(icmsMissingCodeForCrt({ icms: { cstNr: null, csosn: '102' } }, '2')).toBeNull()
    expect(icmsMissingCodeForCrt({ icms: { cstNr: '00', csosn: null } }, '3')).toBeNull()
    expect(icmsMissingCodeForCrt({}, '1')).toBeNull()
    expect(icmsMissingCodeForCrt({ icms: { cstNr: null, csosn: null } }, null)).toBeNull()
  })

  it('clearIcmsCodesForRegime: indo p/ Simples zera CST; p/ Normal zera CSOSN — só regras vivas da institution', async () => {
    mockQuery.mockResolvedValueOnce([{ affectedRows: 4 }])
    expect(await clearIcmsCodesForRegime('setes_setes', 1, '1')).toBe(4)
    const sqlSimples = mockQuery.mock.calls[0][0] as string
    expect(sqlSimples).toContain('SET i.tb_tax_icms_nr_id = NULL')
    expect(sqlSimples).toContain("r.tb_institution_id = ? AND r.deleted = 'N'")
    // GRUPO.E7.P2 (migration 086): a peça junta com a regra pela chave inteira — só pelo id, o mesmo id da outra institution casaria
    expect(sqlSimples).toContain('ON r.id = i.id AND r.tb_institution_id = i.tb_institution_id')
    expect(sqlSimples).toContain("i.deleted = 'N' AND i.tb_tax_icms_nr_id IS NOT NULL")
    expect(mockQuery.mock.calls[0][1]).toEqual([1])

    mockQuery.mockResolvedValueOnce([{ affectedRows: 2 }])
    expect(await clearIcmsCodesForRegime('setes_setes', 1, '3')).toBe(2)
    expect(mockQuery.mock.calls[1][0] as string)
      .toContain('SET i.tb_tax_icms_sn_id = NULL')
  })
})

describe('tax-rules repository', () => {
  it('listTaxRules: página e COUNT usam a MESMA where; ordem NCM DESC + id', async () => {
    mockQuery
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ total: 3 }]])
    const result = await repo.listTaxRules('setes_setes', 1,
      { filter: '8471', page: 1, pageSize: 25, offset: 0, criteria: NO_CRITERIA } as any)
    expect(result.total).toBe(3)
    const pageSql = mockQuery.mock.calls[0][0] as string
    const countSql = mockQuery.mock.calls[1][0] as string
    expect(pageSql).toContain('ORDER BY r.ncm DESC, r.id')
    // colunas reais dos catálogos centrais (500 do smoke 2026-08-16:
    // tb_state não tem description — o JOIN usa st.name)
    expect(pageSql).toContain('st.name AS stateName')
    expect(countSql).toContain("r.deleted = 'N' AND r.tb_institution_id = ?")
    expect(mockQuery.mock.calls[1][1]).toEqual(
      [1, '%8471%', '%8471%', '%8471%'])
  })
})

// ---------------------------------------------------------------------
// IBS.E10.P2 — o elo da regra com o registro da reforma tributária (tb_taxes_ibscbs, migration 090): só para registro VIVO do
// MESMO estabelecimento (A-CLS2), lido com trava ANTES de gravar; na edição, a chave ausente não mexe (A-CLS1). Banco simulado: o
// caso afirma o SQL emitido.
// ---------------------------------------------------------------------

describe('IBS.E10.P2 — o elo com o registro da reforma tributária', () => {
  const mockGetConnection = (pool as any).getConnection as jest.Mock
  const selector = { origin: '0', direction: 'S', finalConsumer: 'N', simples: 'N', st: 'N', purpose: '0' }
  const sqlOf = (call: any[]): string => String(call[0]).replace(/\s+/g, ' ')
  const LOCK = "SELECT id, classification_code FROM `setes_setes`.tb_taxes_ibscbs WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' LOCK IN SHARE MODE"

  /** Conexão da cascata: MAX+1, a leitura travante do registro (vivo ou não) e as gravações. */
  function conn(registerAlive: boolean) {
    const c = {
      beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
      query: jest.fn().mockImplementation(async (sql: string) => {
        if (/MAX\(/i.test(sql)) return [[{ nextId: 12 }]]
        if (/FROM `setes_setes`\.tb_taxes_ibscbs/.test(sql)) return [registerAlive ? [{ id: 4, classification_code: '000001' }] : []]
        return [{ affectedRows: 1 }]
      }),
    }
    mockGetConnection.mockResolvedValue(c)
    return c
  }
  const body = (sel: object) => taxRuleBodyDto.parse({ selector: { ...selector, ...sel }, ipi: { cst: '50', aliq: 0 } })
  const ruleInsert = (c: any) => c.query.mock.calls.find((x: any[]) => sqlOf(x).startsWith('INSERT INTO `setes_setes`.tb_tax_rule ('))
  const ruleUpdate = (c: any) => c.query.mock.calls.find((x: any[]) => sqlOf(x).startsWith('UPDATE `setes_setes`.tb_tax_rule SET'))
  const lockAt = (c: any) => c.query.mock.calls.findIndex((x: any[]) => sqlOf(x) === LOCK)

  it('criar com registro vivo: a leitura travante (registro, institution) vem ANTES do INSERT, que grava tb_taxes_ibscbs_id', async () => {
    const c = conn(true)
    await repo.insertTaxRuleCascade('setes_setes', 98, body({ taxesIbscbsId: 4 }))
    const lock = lockAt(c)
    expect(lock).toBeGreaterThan(-1)
    expect(c.query.mock.calls[lock][1]).toEqual([4, 98])
    const insert = ruleInsert(c)
    expect(c.query.mock.calls.indexOf(insert)).toBeGreaterThan(lock)
    expect(sqlOf(insert)).toContain('tb_state_id, tb_observation_id, tb_taxes_ibscbs_id, created_at')
    expect(sqlOf(insert)).not.toContain('tb_taxes_id')
    expect(insert[1][14]).toBe(4)
    expect(c.commit).toHaveBeenCalled()
  })

  it('criar com registro inexistente, excluído ou de outro estabelecimento (a leitura filtra pela institution do token): '
    + '422 TAXES_IBSCBS_NOT_FOUND no campo do elo, nada gravado', async () => {
    const c = conn(false)
    await expect(repo.insertTaxRuleCascade('setes_setes', 98, body({ taxesIbscbsId: 4 }))).rejects.toMatchObject({
      statusCode: 422, code: 'TAXES_IBSCBS_NOT_FOUND',
      fields: [{ field: 'selector.taxesIbscbsId', message: 'Registro da reforma 4 não existe neste estabelecimento ou foi excluído' }],
    })
    expect(ruleInsert(c)).toBeUndefined()
    expect(c.query.mock.calls.some((x: any[]) => /INSERT INTO `setes_setes`\.tb_tax_rule_/.test(sqlOf(x)))).toBe(false)
    expect(c.rollback).toHaveBeenCalled()
    expect(c.commit).not.toHaveBeenCalled()
  })

  it('criar sem o elo (ou com null): não lê o registro e grava NULL', async () => {
    for (const sel of [{}, { taxesIbscbsId: null }]) {
      const c = conn(true)
      await repo.insertTaxRuleCascade('setes_setes', 98, body(sel))
      expect(lockAt(c)).toBe(-1)
      expect(ruleInsert(c)[1][14]).toBeNull()
    }
  })

  it('editar com registro vivo: trava antes do UPDATE, que grava o elo', async () => {
    const c = conn(true)
    await repo.updateTaxRuleCascade('setes_setes', 98, 42, body({ taxesIbscbsId: 4 }))
    const update = ruleUpdate(c)
    expect(lockAt(c)).toBeGreaterThan(-1)
    expect(c.query.mock.calls.indexOf(update)).toBeGreaterThan(lockAt(c))
    expect(sqlOf(update)).toContain('tb_observation_id = ?, tb_taxes_ibscbs_id = ?, updated_at = NOW()')
    expect(update[1].slice(-3)).toEqual([4, 42, 98])
  })

  it('editar com registro morto ou de outro estabelecimento: 422 e nenhum UPDATE', async () => {
    const c = conn(false)
    await expect(repo.updateTaxRuleCascade('setes_setes', 98, 42, body({ taxesIbscbsId: 4 }))).rejects.toMatchObject({
      statusCode: 422, code: 'TAXES_IBSCBS_NOT_FOUND',
    })
    expect(ruleUpdate(c)).toBeUndefined()
    expect(c.rollback).toHaveBeenCalled()
  })

  it('A-CLS1 — editar SEM a chave: o UPDATE não cita a coluna e não lê o registro (o elo gravado fica)', async () => {
    const c = conn(true)
    const withoutKey = body({})
    expect('taxesIbscbsId' in withoutKey.selector).toBe(false)
    await repo.updateTaxRuleCascade('setes_setes', 98, 42, withoutKey)
    expect(sqlOf(ruleUpdate(c))).not.toContain('tb_taxes_ibscbs_id')
    expect(sqlOf(ruleUpdate(c))).toContain('tb_observation_id = ?, updated_at = NOW()')
    expect(ruleUpdate(c)[1].slice(-2)).toEqual([42, 98])
    expect(lockAt(c)).toBe(-1)
  })

  it('A-CLS1 — editar com null: grava NULL (desliga) sem ler o registro', async () => {
    const c = conn(true)
    await repo.updateTaxRuleCascade('setes_setes', 98, 42, body({ taxesIbscbsId: null }))
    expect(sqlOf(ruleUpdate(c))).toContain('tb_taxes_ibscbs_id = ?')
    expect(ruleUpdate(c)[1].slice(-3)).toEqual([null, 42, 98])
    expect(lockAt(c)).toBe(-1)
  })

  it('o taxesId antigo que o app ainda manda é descartado pelo DTO e vale como ausente (não mexe no elo)', async () => {
    const parsed = body({ taxesId: 7 })
    expect('taxesId' in parsed.selector).toBe(false)
    expect((parsed.selector as any).taxesIbscbsId).toBeUndefined()
    const c = conn(true)
    await repo.updateTaxRuleCascade('setes_setes', 98, 42, parsed)
    expect(sqlOf(ruleUpdate(c))).not.toContain('tb_taxes')
  })

  it('o DTO recusa elo que não é id positivo', () => {
    for (const bad of [0, -1, 1.5, '4']) {
      expect(taxRuleBodyDto.safeParse({ selector: { ...selector, taxesIbscbsId: bad }, ipi: { cst: '50', aliq: 0 } }).success)
        .toBe(false)
    }
  })

  it('o detalhe devolve o elo em selector.taxesIbscbsId', async () => {
    mockQuery.mockReset()
    mockQuery
      .mockResolvedValueOnce([[{ id: 42, tb_institution_id: 98, origin: '0', direction: 'S', final_consumer: 'N', simples: 'N',
        st: 'N', purpose: '0', tb_taxes_ibscbs_id: 4 }]])
      .mockResolvedValue([[]])
    const detail = await repo.getTaxRule('setes_setes', 98, 42)
    expect(detail!.selector.taxesIbscbsId).toBe(4)
    expect('taxesId' in detail!.selector).toBe(false)
  })
})
