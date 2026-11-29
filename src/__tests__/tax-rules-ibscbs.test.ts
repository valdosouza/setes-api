/// <reference types="jest" />
// IBS.E9.P3 — a regra de tributação de mercadoria traz a classificação de IBS/CBS (`tb_tax_rule_ibscbs`).
// Peça 1:1 (presença = a regra define IBS/CBS), só o cClassTrib; o cadastro confere existência e vigência (D-IB136).
import pool from '../shared/db/connection'
import { loadPieces, savePieces } from '../shared/tax-rule'
import { taxRuleBodyDto } from '../modules/tax-rules/tax-rules.dto'
import { NO_CRITERIA, compileCriteria } from '../shared/list'
import * as repo from '../modules/tax-rules/tax-rules.repository'
import * as service from '../modules/tax-rules/tax-rules.service'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))
jest.mock('../shared/time-zone', () => ({
  __esModule: true,
  todayFor: jest.fn().mockResolvedValue('2026-11-23'),
}))

const mockQuery = (pool as any).query as jest.Mock
const mockGetConnection = (pool as any).getConnection as jest.Mock

/** Linha vigente do catálogo central para o código de exemplo (o SELECT de `findClassificationAt`). */
const LINE_000001 = {
  code: '000001', cst: '000', name: 'Situações tributadas integralmente pelo IBS e CBS',
  validFrom: '2026-01-01', validUntil: null, requiresRegular: 'N', absentSince: null, applicable: 0, requiresGroup: 'S',
}

const selector = { origin: '0', direction: 'S' as const, finalConsumer: 'N' as const, simples: 'N' as const,
  st: 'N' as const, purpose: '0' as const }

const sqlOf = (call: any[]): string => String(call[0]).replace(/\s+/g, ' ')

beforeEach(() => {
  jest.clearAllMocks()
  mockQuery.mockReset()
  mockGetConnection.mockReset()
})

describe('loadPieces / savePieces — a peça ibscbs', () => {
  it('loadPieces devolve a classificação quando a linha está viva (6ª consulta, só deleted = N)', async () => {
    mockQuery
      .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ classificationCode: '000001' }]])
    const pieces = await loadPieces('setes_setes', 1, 7)
    expect(pieces).toEqual({ ibscbs: { classificationCode: '000001' } })
    expect(mockQuery).toHaveBeenCalledTimes(6)
    const last = mockQuery.mock.calls[5]
    expect(sqlOf(last)).toContain("FROM `setes_setes`.tb_tax_rule_ibscbs WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'")
    expect(last[1]).toEqual([7, 1])
  })

  it('loadPieces sem linha viva não devolve a chave (ausência = a regra não define IBS/CBS)', async () => {
    mockQuery.mockResolvedValue([[]])
    const pieces = await loadPieces('setes_setes', 1, 7)
    expect(pieces).toEqual({})
    expect('ibscbs' in pieces).toBe(false)
  })

  const softDeletedOf = (conn: { query: jest.Mock }) =>
    conn.query.mock.calls.map(c => /\.(tb_tax_rule_\w+) SET deleted = 'S'/.exec(sqlOf(c))?.[1]).filter(Boolean)
  const SIBLINGS = ['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins', 'tb_tax_rule_ii']

  it('savePieces com a peça: as irmãs são substituídas e a classificação é gravada por upsert (ressuscita a linha)', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await savePieces(conn, 'setes_setes', 1, 7, { ibscbs: { classificationCode: '000001' } })
    expect(conn.query).toHaveBeenCalledTimes(6)
    expect(softDeletedOf(conn)).toEqual(SIBLINGS)
    const upsert = conn.query.mock.calls[5]
    expect(sqlOf(upsert)).toContain('INSERT INTO `setes_setes`.tb_tax_rule_ibscbs (id, tb_institution_id, classification_code, created_at, updated_at, deleted)')
    expect(sqlOf(upsert)).toContain("ON DUPLICATE KEY UPDATE classification_code = VALUES(classification_code), deleted = 'N'")
    expect(upsert[1]).toEqual([7, 1, '000001'])
  })

  it('D-IB137 — savePieces SEM a chave: a classificação gravada não é tocada (nem apagada, nem regravada)', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await savePieces(conn, 'setes_setes', 1, 7, { ipi: { cst: '50', aliq: 0 } })
    expect(softDeletedOf(conn)).toEqual(SIBLINGS)
    expect(conn.query.mock.calls.some(c => sqlOf(c).includes('tb_tax_rule_ibscbs'))).toBe(false)
  })

  it('D-IB137 — savePieces com `ibscbs: null`: remove a classificação (soft-delete), sem gravar', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await savePieces(conn, 'setes_setes', 1, 7, { ipi: { cst: '50', aliq: 0 }, ibscbs: null })
    expect(softDeletedOf(conn)).toEqual([...SIBLINGS, 'tb_tax_rule_ibscbs'])
    expect(conn.query.mock.calls.some(c => sqlOf(c).includes('INSERT INTO `setes_setes`.tb_tax_rule_ibscbs'))).toBe(false)
  })
})

// GRUPO.E7.P2 (PM-30, migration 086): a regra e as peças têm a chave (id, institution). O banco é simulado: os casos afirmam o
// SQL e os parâmetros EMITIDOS (o par em cada SELECT, UPDATE e INSERT das peças); o isolamento em banco é provado ao vivo por
// scripts/prove-086-tax-rule-institution-key.ts.
describe('GRUPO.E7.P2 — duas institutions, o mesmo id de regra: as peças vão sempre pelo par', () => {
  const PIECE_TABLES = ['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins',
                        'tb_tax_rule_ii', 'tb_tax_rule_ibscbs']

  it.each([[1], [2]])('loadPieces da institution %p: as 6 leituras filtram id E institution, com o par nos parâmetros', async inst => {
    mockQuery.mockResolvedValue([[]])
    await loadPieces('setes_grupo', inst, 7)
    expect(mockQuery).toHaveBeenCalledTimes(6)
    mockQuery.mock.calls.forEach((call, i) => {
      expect(sqlOf(call)).toContain(`FROM \`setes_grupo\`.${PIECE_TABLES[i]} WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`)
      expect(call[1]).toEqual([7, inst])
    })
  })

  it('savePieces da filial: apaga (soft) só as peças do par e grava cada peça com a institution na chave', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await savePieces(conn, 'setes_grupo', 2, 7, {
      icms: { cstNr: '00', aliq: 18 } as any, icmsSt: { modBcSt: '4' } as any, ipi: { cst: '50', aliq: 5 },
      pisCofins: [{ kind: 'P', cst: '01', aliq: 1.65 }, { kind: 'C', cst: '01', aliq: 7.6 }],
      ii: { iiAliq: 10 } as any, ibscbs: { classificationCode: '000001' },
    })
    const calls = conn.query.mock.calls
    const softDeletes = calls.filter(c => / SET deleted = 'S'/.test(sqlOf(c)))
    expect(softDeletes).toHaveLength(5)
    for (const c of softDeletes) {
      expect(sqlOf(c)).toMatch(/WHERE id = \? AND tb_institution_id = \?$/)
      expect(c[1]).toEqual([7, 2])
    }
    const inserts = calls.filter(c => /^INSERT INTO/.test(sqlOf(c)))
    expect(inserts.map(c => /\.(tb_tax_rule_\w+) \(/.exec(sqlOf(c))?.[1]))
      .toEqual(['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi', 'tb_tax_rule_pis_cofins',
                'tb_tax_rule_pis_cofins', 'tb_tax_rule_ii', 'tb_tax_rule_ibscbs'])
    for (const c of inserts) {
      expect(sqlOf(c)).toMatch(/ \(id, tb_institution_id, /)
      expect(c[1].slice(0, 2)).toEqual([7, 2])
    }
  })

  it('savePieces com `ibscbs: null`: a remoção da classificação também vai pelo par', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await savePieces(conn, 'setes_grupo', 2, 7, { ipi: { cst: '50', aliq: 0 }, ibscbs: null })
    const removal = conn.query.mock.calls.find(c => sqlOf(c).includes('tb_tax_rule_ibscbs SET deleted'))!
    expect(sqlOf(removal)).toContain("tb_tax_rule_ibscbs SET deleted = 'S', updated_at = NOW() WHERE id = ? AND tb_institution_id = ?")
    expect(removal[1]).toEqual([7, 2])
  })
})

describe('taxRuleBodyDto — ibscbs', () => {
  it('regra só com a classificação é aceita (a peça conta como "a regra define um tributo")', () => {
    const parsed = taxRuleBodyDto.safeParse({ selector, ibscbs: { classificationCode: '000001' } })
    expect(parsed.success).toBe(true)
  })

  it('sem peça nenhuma continua recusada', () => {
    expect(taxRuleBodyDto.safeParse({ selector }).success).toBe(false)
    expect(taxRuleBodyDto.safeParse({ selector, ibscbs: null }).success).toBe(false)
  })

  it.each(['00001', '0000001', '00000A', '', ' 00001'])('classificationCode %p é recusado pelo schema (6 dígitos)', code => {
    const parsed = taxRuleBodyDto.safeParse({ selector, ibscbs: { classificationCode: code } })
    expect(parsed.success).toBe(false)
  })

  it('o corpo não aceita CST, alíquota nem redução na peça (chaves a mais são descartadas)', () => {
    const parsed = taxRuleBodyDto.safeParse(
      { selector, ibscbs: { classificationCode: '000001', cst: '000', aliq: 1, aliqReduction: 60 } })
    expect(parsed.success).toBe(true)
    expect((parsed as any).data.ibscbs).toEqual({ classificationCode: '000001' })
  })
})

describe('cadastro — conferência da classificação (D-IB136: existência e vigência)', () => {
  const body = (code: string) => taxRuleBodyDto.parse({ selector, ibscbs: { classificationCode: code } })

  /** Conexão simulada da cascata: MAX+1 e gravações. */
  function connOk() {
    const conn = {
      beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
      query: jest.fn().mockImplementation(async (sql: string) =>
        /MAX\(/i.test(sql) ? [[{ nextId: 12, next: 12, id: 12 }]] : [{ affectedRows: 1 }]),
    }
    mockGetConnection.mockResolvedValue(conn)
    return conn
  }

  it('código sem linha vigente hoje → 422 IBSCBS_CLASSIFICATION_NOT_FOUND, sem abrir transação', async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes('tb_tax_ibscbs_classification_validity') ? [[]] : [[]])
    await expect(service.createTaxRule('setes_setes', 1, body('999999'))).rejects.toMatchObject({
      statusCode: 422, code: 'IBSCBS_CLASSIFICATION_NOT_FOUND',
      fields: [expect.objectContaining({ field: 'ibscbs.classificationCode' })],
    })
    expect(mockGetConnection).not.toHaveBeenCalled()
    const probe = mockQuery.mock.calls.find(c => String(c[0]).includes('tb_tax_ibscbs_classification_validity'))!
    expect(probe[1]).toEqual(['55', '999999', '2026-11-23', '2026-11-23'])
  })

  it('a edição passa pela mesma conferência', async () => {
    mockQuery.mockResolvedValue([[]])
    await expect(service.editTaxRule('setes_setes', 1, 12, body('999999'))).rejects.toMatchObject({
      statusCode: 422, code: 'IBSCBS_CLASSIFICATION_NOT_FOUND',
    })
    expect(mockGetConnection).not.toHaveBeenCalled()
  })

  it('código vigente grava a peça — mesmo sem a marca do modelo 55 (applicable = 0 é ignorado)', async () => {
    mockQuery.mockImplementation(async (sql: string) =>
      sql.includes('tb_tax_ibscbs_classification_validity') ? [[LINE_000001]] : [[]])
    const conn = connOk()
    await service.createTaxRule('setes_setes', 1, body('000001'))
    const upsert = conn.query.mock.calls.find(c => sqlOf(c).includes('INSERT INTO `setes_setes`.tb_tax_rule_ibscbs'))
    expect(upsert).toBeDefined()
    expect(upsert![1][1]).toBe(1)            // GRUPO.E7.P2: a institution da sessão na chave da peça
    expect(upsert![1][2]).toBe('000001')
    expect(conn.commit).toHaveBeenCalled()
  })

  it('D-IB137 — edição pela tela que não conhece o campo (corpo sem `ibscbs`): a classificação gravada fica; com null, sai', async () => {
    mockQuery.mockResolvedValue([[{ id: '50' }]])
    const conn = connOk()
    const withoutKey = taxRuleBodyDto.parse({ selector, ipi: { cst: '50', aliq: 0 } })
    expect('ibscbs' in withoutKey && withoutKey.ibscbs !== undefined).toBe(false)
    await service.editTaxRule('setes_setes', 1, 12, withoutKey)
    expect(conn.query.mock.calls.some(c => sqlOf(c).includes('tb_tax_rule_ibscbs'))).toBe(false)

    const conn2 = connOk()
    await service.editTaxRule('setes_setes', 1, 12, taxRuleBodyDto.parse({ selector, ipi: { cst: '50', aliq: 0 }, ibscbs: null }))
    expect(conn2.query.mock.calls.some(c => /tb_tax_rule_ibscbs SET deleted = 'S'/.test(sqlOf(c)))).toBe(true)
  })

  it('regra sem a peça não consulta o catálogo de IBS/CBS', async () => {
    mockQuery.mockResolvedValue([[{ id: '00' }]])
    connOk()
    await service.createTaxRule('setes_setes', 1,
      taxRuleBodyDto.parse({ selector, ipi: { cst: '50', aliq: 0 } }))
    expect(mockQuery.mock.calls.some(c => String(c[0]).includes('tb_tax_ibscbs_classification_validity'))).toBe(false)
  })

  // GRUPO.E7.P2 (PM-30, migration 086): o cadastro com a chave (id, institution). Banco simulado: o caso afirma o SQL emitido.
  it('GRUPO.E7.P2 — o id novo nasce por institution: o MAX(id) leva WHERE tb_institution_id = ? (cada uma tem o seu id)', async () => {
    for (const inst of [1, 2]) {
      const conn = connOk()
      await repo.insertTaxRuleCascade('setes_setes', inst, taxRuleBodyDto.parse({ selector, ipi: { cst: '50', aliq: 0 } }))
      const max = conn.query.mock.calls.find(c => /MAX\(id\)/.test(sqlOf(c)))!
      expect(sqlOf(max)).toContain(
        'SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM `setes_setes`.tb_tax_rule WHERE tb_institution_id = ? FOR UPDATE')
      expect(max[1]).toEqual([inst])
      const rule = conn.query.mock.calls.find(c => sqlOf(c).startsWith('INSERT INTO `setes_setes`.tb_tax_rule ('))!
      expect(rule[1].slice(0, 2)).toEqual([12, inst])
      const ipi = conn.query.mock.calls.find(c => sqlOf(c).startsWith('INSERT INTO `setes_setes`.tb_tax_rule_ipi ('))!
      expect(ipi[1].slice(0, 2)).toEqual([12, inst])
    }
  })

  it('GRUPO.E7.P2 — detalhe e edição passam (regra, institution) na ordem certa a cada peça (institution 7, regra 42)', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: 42, tb_institution_id: 7, origin: '0', direction: 'S', final_consumer: 'N', simples: 'N',
        st: 'N', purpose: '0' }]])                                  // a regra
      .mockResolvedValue([[]])                                      // as 6 peças
    await repo.getTaxRule('setes_setes', 7, 42)
    const pieceReads = mockQuery.mock.calls.slice(1)
    expect(pieceReads).toHaveLength(6)
    for (const c of pieceReads) {
      expect(sqlOf(c)).toContain('WHERE id = ? AND tb_institution_id = ?')
      expect(c[1]).toEqual([42, 7])
    }

    const conn = connOk()
    await repo.updateTaxRuleCascade('setes_setes', 7, 42,
      taxRuleBodyDto.parse({ selector, ipi: { cst: '50', aliq: 0 }, ibscbs: { classificationCode: '000001' } }))
    const pieceWrites = conn.query.mock.calls.filter(c => /\.tb_tax_rule_\w+/.test(sqlOf(c)))
    expect(pieceWrites.length).toBe(7)                              // 5 apagamentos lógicos + IPI + IBS/CBS
    for (const c of pieceWrites) expect(c[1].slice(0, 2)).toEqual([42, 7])
  })
})

describe('repositório — lista e exclusão', () => {
  it('a lista traz hasIbscbs pela presença da peça viva', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ id: 1, origin: '0', purpose: '0', st: 'N', finalConsumer: 'N', simples: 'N',
        hasIcms: 1, hasIcmsSt: 0, hasIpi: 0, hasPisCofins: 0, hasIi: 0, hasIbscbs: 1 }]])
      .mockResolvedValueOnce([[{ total: 1 }]])
    const page = await repo.listTaxRules('setes_setes', 1,
      { filter: '', pageSize: 20, offset: 0, criteria: NO_CRITERIA } as any)
    expect(page.rows[0].hasIbscbs).toBe(true)
    const sql = sqlOf(mockQuery.mock.calls[0])
    expect(sql).toContain('LEFT JOIN `setes_setes`.tb_tax_rule_ibscbs ibscbs '
      + "ON ibscbs.id = r.id AND ibscbs.tb_institution_id = r.tb_institution_id AND ibscbs.deleted = 'N'")
    // GRUPO.E7.P2: TODO filho da listagem junta pela chave inteira (id, institution)
    for (const alias of ['icms', 'icmsst', 'ipi', 'ii', 'ibscbs', 'pc']) {
      expect(sql).toContain(`ON ${alias}.id = r.id AND ${alias}.tb_institution_id = r.tb_institution_id`)
    }
    expect(sql).toContain('(ibscbs.id IS NOT NULL) AS hasIbscbs')
  })

  it('o critério hasIbscbs da pesquisa avançada usa a MESMA expressão da coluna', () => {
    const criteria = compileCriteria(JSON.stringify({ hasIbscbs: true }), repo.TAX_RULE_SEARCH_CRITERIA)
    expect(criteria.sql).toContain('ibscbs.id IS NOT NULL')
  })

  it('excluir a regra faz o soft-delete da peça na mesma transação', async () => {
    const conn = {
      beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
      query: jest.fn().mockResolvedValue([{ affectedRows: 1 }]),
    }
    mockGetConnection.mockResolvedValue(conn)
    await repo.deleteTaxRuleCascade('setes_setes', 1, 12)
    const tables = conn.query.mock.calls.map(c => /\.(tb_tax_rule\w*) SET deleted = 'S'/.exec(sqlOf(c))?.[1])
    expect(tables).toEqual(['tb_tax_rule', 'tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi',
      'tb_tax_rule_pis_cofins', 'tb_tax_rule_ii', 'tb_tax_rule_ibscbs'])
    // GRUPO.E7.P2: a regra E cada peça apagadas pelo par (id, institution) — a regra 12 da outra institution fica
    for (const c of conn.query.mock.calls) {
      expect(sqlOf(c)).toMatch(/WHERE id = \? AND tb_institution_id = \?/)
      expect(c[1]).toEqual([12, 1])
    }
    expect(conn.commit).toHaveBeenCalled()
  })
})
