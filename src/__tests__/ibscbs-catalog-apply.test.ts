/// <reference types="jest" />
// IB-1 da fase IBS/CBS — gravação do catálogo (applyCatalog) e datas da fonte. Gate socrático
// da IB-1: desativação, revive e ensaio só tinham sido provados AO VIVO; a NBS extinta nunca
// saía; a linha de vigência não confirmada era filtrada pelo CÓDIGO inteiro.
import { aheadHorizon, applyCatalog, isCalendarDate, ItCatalog, regularAcceptedCodes, shrinkLine } from '@shared/ibscbs-catalog'

type Row = Record<string, any>

/** Conexão falsa: responde os SELECTs pelo nome da tabela e grava o resto como chamada. */
function fakeConn(tables: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])>) {
  const writes: Array<{ sql: string; params: unknown[] }> = []
  const conn = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim()
      if (/^SET SESSION/.test(s)) return [[]]
      if (/^SELECT/.test(s) && s.includes('AS applicable')) {
        // o "antes" (D-IB47) é lido DEPOIS de gravar o indicador do CST (A-IB120) — as escritas do CST não viram o retrato
        const catalogUntouched = writes.every(w => /setes_central\.tb_tax_ibscbs /.test(w.sql))
        const v = catalogUntouched && tables.__pieceBefore !== undefined ? tables.__pieceBefore : tables.__piece
        return [typeof v === 'function' ? v(s, params) : v ?? []]
      }
      if (/^SELECT \/\* ibscbs-ahead \*\//.test(s)) {
        const v = tables.__ahead
        return [typeof v === 'function' ? v(s, params) : v ?? []]
      }
      if (/^SELECT/.test(s)) {
        // tabela de cliente `schema`.tabela → chave "schema.tabela" (impacto — D-IB28 (b))
        const client = /FROM `(\w+)`\.(\w+)/.exec(s)
        const central = /FROM setes_central\.`?(\w+)`?/.exec(s)?.[1] ?? ''
        // "o que segue vivo" no estado pós-carga (lostAfterLoad) → chave "__alive.<tabela>"
        const t = client ? `${client[1]}.${client[2]}` : /^SELECT DISTINCT (v.)?code/.test(s) ? `__alive.${central}` : central
        const v = tables[t]
        return [typeof v === 'function' ? v(s, params) : v ?? []]
      }
      writes.push({ sql: s, params })
      return [{ affectedRows: 1 }]
    }),
  }
  return { conn: conn as any, writes, raw: conn }
}

/** Emula as consultas da peça @shared/ibscbs-classification sobre o estado dado (um código ou lote `IN (?)`): na data
 *  (`v.valid_from <= ?` — vigente, sem superada, mais nova primeiro; LIMIT 1 no unitário) ou todas as linhas do código. */
const pieceOf = (rows: Row[]) => (sql: string, params: unknown[]) => {
  const codes = Array.isArray(params[1]) ? params[1] as string[] : [params[1] as string]
  const mine = rows.filter(r => codes.includes(r.code))
    .map((r): Row => ({ cst: '000', name: 'n', requiresRegular: 'N', absentSince: null, applicable: 1, validUntil: null, requiresGroup: 'S', ...r }))
  if (!/v\.valid_from <= \?/.test(sql)) return mine.sort((a, b) => a.code.localeCompare(b.code) || a.validFrom.localeCompare(b.validFrom))
  const d = String(params[2])
  const vig = mine.filter(r => r.absentSince == null && r.validFrom <= d && (r.validUntil == null || r.validUntil >= d))
    .sort((a, b) => a.code.localeCompare(b.code) || b.validFrom.localeCompare(a.validFrom))
  return /LIMIT 1/.test(sql) ? vig.slice(0, 1) : vig
}
/** Antes da carga, os dois códigos do catálogo base são aceitos (linha de 2026-01-01 com presença). */
const bothAccepted = () => pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000006', validFrom: '2026-01-01' }])

const catalog = (): ItCatalog => ({
  csts: [{ id: '000', description: 'Tributação integral', requiresGroup: true }],
  classifications: [
    { code: '000001', cst: '000', name: 'n1', description: 'd1', validFrom: '2026-01-01', validUntil: null,
      requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: ['SE', '55'] },
    { code: '000006', cst: '000', name: 'n6', description: 'd6', validFrom: '2026-01-01', validUntil: null,
      requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: ['SE'] },
  ],
})

const baseTables = () => ({
  tb_tax_ibscbs: [{ id: '000', description: 'Tributação integral', requires_ibscbs_group: 'S' }],
  tb_tax_ibscbs_classification: [{ code: '000001', cst: '000' }, { code: '000006', cst: '000' }],
  tb_tax_ibscbs_classification_validity: [
    { code: '000001', valid_from: '2026-01-01', valid_until: null, name: 'n1', description: 'd1', requires_regular_taxation: 'N', source_updated_at: '2026-01-01' },
    { code: '000006', valid_from: '2026-01-01', valid_until: null, name: 'n6', description: 'd6', requires_regular_taxation: 'N', source_updated_at: '2026-01-01' },
  ] as Row[],
  tb_tax_ibscbs_classification_applicability: [
    { code: '000001', valid_from: '2026-01-01', model: 'SE', deleted: 'N' },
  ] as Row[],
  tb_nbs: [
    { code: '115021000', description: 'Desenvolvimento', deleted: 'N' },
    { code: '199999999', description: 'Extinta', deleted: 'N' },
    { code: '115080000', description: 'Manutenção', deleted: 'S' },
  ],
})

describe('applyCatalog — presença e ensaio', () => {
  it('NBS fora da lista oficial perde presença; a que volta revive; o relatório lista as chaves', async () => {
    const { conn, writes } = fakeConn(baseTables())
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', unconfirmed: [], models: ['SE'], apply: true,
      nbs: [{ code: '115021000', description: 'Desenvolvimento' }, { code: '115080000', description: 'Manutenção' }],
      nbsVersion: 'Calculadora t',
      allowShrink: true,   // conjunto mínimo (1 de 2 vivas sai) — aqui o alvo é a presença, não o limite D-IB28 (c)
    })
    expect(r.nbs).toMatchObject({ unchanged: 1, revived: 1, deactivated: 1, deactivatedKeys: ['199999999'] })
    expect(writes.some(w => /UPDATE setes_central\.tb_nbs SET deleted = 'S'/.test(w.sql) && w.params[0] === '199999999')).toBe(true)
  })

  it('linha NÃO confirmada pela Calculadora fica sem aplicabilidade (pela LINHA de vigência), as demais ganham', async () => {
    const { conn, writes } = fakeConn(baseTables())
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true,
      unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }],
    })
    expect(r.applicability).toMatchObject({ unchanged: 1, inserted: 0 })
    expect(writes.some(w => /INSERT INTO setes_central\.`tb_tax_ibscbs_classification_applicability`/.test(w.sql))).toBe(false)

    const t2 = baseTables()
    const { conn: conn2, writes: w2 } = fakeConn(t2)
    const r2 = await applyCatalog(conn2, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] })
    expect(r2.applicability.inserted).toBe(1)
    expect(w2.find(w => /INSERT INTO setes_central\.`tb_tax_ibscbs_classification_applicability`/.test(w.sql))?.params)
      .toEqual(['000006', '2026-01-01', 'SE'])
  })

  it('código que perde a confirmação numa recarga perde a aplicabilidade (deactivatedKeys mostra no ensaio)', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification_applicability.push({ code: '000006', valid_from: '2026-01-01', model: 'SE', deleted: 'N' })
    const { conn } = fakeConn(t)
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: false,
      unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }],
    })
    expect(r.applicability).toMatchObject({ deactivated: 1, deactivatedKeys: ['000006|2026-01-01|SE'] })
  })

  it('ENSAIO executa tudo e DESFAZ (rollback, nunca commit); --vai faz commit', async () => {
    const ensaio = fakeConn(baseTables())
    const r = await applyCatalog(ensaio.conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.applied).toBe(false)
    expect(ensaio.raw.rollback).toHaveBeenCalledTimes(1)
    expect(ensaio.raw.commit).not.toHaveBeenCalled()

    const vai = fakeConn(baseTables())
    const r2 = await applyCatalog(vai.conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] })
    expect(r2.applied).toBe(true)
    expect(vai.raw.commit).toHaveBeenCalledTimes(1)
  })

  it('identidade não muda: CST diferente para o mesmo código = erro alto e rollback', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification = [{ code: '000001', cst: '200' }, { code: '000006', cst: '000' }]
    const { conn, raw } = fakeConn(t)
    await expect(applyCatalog(conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] }))
      .rejects.toThrow(/identidade não muda/)
    expect(raw.rollback).toHaveBeenCalled()
    expect(raw.commit).not.toHaveBeenCalled()
  })
})

// Rodada 3 (Valdo 2026-10-10, "siga as recomendações"): D-IB28 (a) linha com atributo divergente
// sai só do modelo · (c) encolhimento > 10 % = recusa sem --aceita-encolher · (b) impacto por schema.
describe('applyCatalog — D-IB28', () => {
  it('(a) linha BLOQUEADA por atributo não ganha a aplicabilidade naquele modelo', async () => {
    const { conn, writes } = fakeConn(baseTables())
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [],
      blocked: [{ code: '000006', validFrom: '2026-01-01', model: 'SE' }],
    })
    expect(r.applicability).toMatchObject({ inserted: 0, unchanged: 1 })
    expect(writes.some(w => /INSERT INTO setes_central\.`tb_tax_ibscbs_classification_applicability`/.test(w.sql))).toBe(false)
  })

  // 10 NBS vivas; a fonte traz só 8 → 2 desativadas = 20 % > 10 %
  const tenNbs = () => {
    const t = baseTables()
    t.tb_nbs = Array.from({ length: 10 }, (_, i) => ({ code: `11502${String(i).padStart(4, '0')}`, description: `n${i}`, deleted: 'N' }))
    return t
  }
  const eightNbs = () => Array.from({ length: 8 }, (_, i) => ({ code: `11502${String(i).padStart(4, '0')}`, description: `n${i}` }))

  it('(c) ENSAIO que encolhe > 10 %: avisa no relatório e desfaz (não lança)', async () => {
    const { conn, raw } = fakeConn(tenNbs())
    const r = await applyCatalog(conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: false, unconfirmed: [], nbs: eightNbs() })
    expect(r.shrink).toEqual([{ list: 'nbs', aliveBefore: 10, deactivated: 2 }])
    expect(raw.rollback).toHaveBeenCalledTimes(1)
    expect(raw.commit).not.toHaveBeenCalled()
  })

  it('(c) ATO que encolhe > 10 % sem --aceita-encolher = recusa (rollback); com o argumento, grava', async () => {
    const recusa = fakeConn(tenNbs())
    await expect(applyCatalog(recusa.conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [], nbs: eightNbs() }))
      .rejects.toThrow(/mais de 10 % das linhas vivas[\s\S]*NBS da lista oficial \[nbs\]: 2 de 10/)
    expect(recusa.raw.commit).not.toHaveBeenCalled()
    expect(recusa.raw.rollback).toHaveBeenCalled()

    const aceita = fakeConn(tenNbs())
    const r = await applyCatalog(aceita.conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [], nbs: eightNbs(), allowShrink: true,
    })
    expect(r.applied).toBe(true)
    expect(aceita.raw.commit).toHaveBeenCalledTimes(1)
  })

  it('(c) encolhimento até 10 % passa sem argumento (1 de 10)', async () => {
    const { conn, raw } = fakeConn(tenNbs())
    const nine = Array.from({ length: 9 }, (_, i) => ({ code: `11502${String(i).padStart(4, '0')}`, description: `n${i}` }))
    const r = await applyCatalog(conn, { it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [], nbs: nine })
    expect(r.shrink).toEqual([])
    expect(raw.commit).toHaveBeenCalledTimes(1)
  })

  it('(b) impacto: serviços vivos por schema que usam cClassTrib/cIndOp/NBS que ficam sem aplicabilidade; schema ilegível vira problema listado', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    ;(t.tb_tax_ibscbs_classification_applicability as Row[]).push({ code: '000006', valid_from: '2026-01-01', model: 'SE', deleted: 'N' })
    t.tb_ibscbs_place_indicator = [{ code: '100301', description: 'x' }, { code: '100302', description: 'y' }]
    t.tb_ibscbs_place_indicator_applicability = [{ code: '100301', model: 'SE', deleted: 'N' }, { code: '100302', model: 'SE', deleted: 'N' }]
    // antes: os dois aceitos; pós-carga: 000001 e 100301 seguem aceitos; 000006 (sem presença) e 100302 deixam de ser
    t.__pieceBefore = bothAccepted()
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000006', validFrom: '2026-01-01', applicable: 0 }])
    t['__alive.tb_ibscbs_place_indicator_applicability'] = [{ code: '100301' }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }, { schema_name: 'setes_b', active: 'S' }, { schema_name: 'Setes-Ruim', active: 'N' }]
    t['setes_a.tb_service_ibscbs'] = (sql: string) => sql.includes('place_indicator_code IN')
      ? [{ code: '100302', n: 2, ids: '7,9' }] : [{ code: '000006', n: 3, ids: '3,4,5' }]
    t['setes_a.tb_service'] = [{ code: '199999999', n: 1, ids: '11' }]
    t['setes_b.tb_service_ibscbs'] = () => { throw Object.assign(new Error('denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' }) }
    const { conn, raw } = fakeConn(t)
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: false, reportImpact: true, allowShrink: true, date: '2026-10-10',
      unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }],
      placeIndicators: [{ code: '100301', description: 'x', models: ['SE'] }, { code: '100302', description: 'y', models: [] }],
      nbs: [{ code: '115021000', description: 'Desenvolvimento' }, { code: '115080000', description: 'Manutenção' }],
    })
    expect(r.impact).toEqual([
      { schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 3, serviceIds: [3, 4, 5],
        registrationStillAccepts: false, reason: 'not-applicable' },
      { schema: 'setes_a', institutionActive: true, kind: 'cIndOp', code: '100302', services: 2, serviceIds: [7, 9] },
      { schema: 'setes_a', institutionActive: true, kind: 'NBS', code: '199999999', services: 1, serviceIds: [11] },
    ])
    expect(r.impactProblems).toEqual([
      expect.stringMatching(/^setes_b: ER_TABLEACCESS_DENIED_ERROR/),
      expect.stringMatching(/^Setes-Ruim: nome de schema fora do padrão/),
    ])
    // a leitura dos clientes acontece DEPOIS do rollback do ensaio (nenhuma trava central segura N schemas)
    const sqls = raw.query.mock.calls.map((c: any[]) => String(c[0]))
    const firstClientRead = sqls.findIndex((x: string) => /FROM `setes_a`/.test(x))
    expect(raw.rollback.mock.invocationCallOrder[0]).toBeLessThan(raw.query.mock.invocationCallOrder[firstClientRead])
  })

  // gate adversarial do delta (MEDIUM 1): dIniVig corrigida para o FUTURO — a linha de hoje perde a
  // aplicabilidade, a futura ganha; com a data da carga, o código conta como PERDIDO hoje (antes: impact [])
  it('(b) com a data da carga, cClassTrib vivo só por linha FUTURA conta como perdido', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    ;(t.tb_tax_ibscbs_classification_applicability as Row[]).push({ code: '000006', valid_from: '2026-01-01', model: 'SE', deleted: 'N' })
    t.__pieceBefore = pieceOf([{ code: '000006', validFrom: '2026-01-01' }, { code: '000006', validFrom: '2026-11-01' }])
    t.__piece = pieceOf([{ code: '000006', validFrom: '2026-01-01', applicable: 0 }, { code: '000006', validFrom: '2026-11-01' }])  // só a FUTURA tem presença
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = [{ code: '000006', n: 1, ids: '65' }]
    const input = { it: catalog(), itVersion: 'IT t', models: ['SE'] as Array<'SE'>, apply: false, reportImpact: true, allowShrink: true,
      unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }] }
    // R7-S6: sem data o ensaio com impacto é recusado (a 2ª definição de "aceito" morreu)
    await expect(applyCatalog(fakeConn(t).conn, input)).rejects.toThrow(/exige a data da carga/)
    const r = await applyCatalog(fakeConn(t).conn, { ...input, date: '2026-10-10' })
    // D-IB47: a data do fato já não aceita; o cadastro ainda aceita pela linha futura (o selo diz "aceita")
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 1, serviceIds: [65],
      registrationStillAccepts: true, reason: 'not-applicable' }])
  })

  it('(b) o ATO não lê os clientes (o plano já bateu com o ensaio)', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_institution = () => { throw new Error('o ato não deveria listar clientes') }
    const { conn } = fakeConn(t)
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: true, reportImpact: true, allowShrink: true,
      unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }],
    })
    expect(r.applied).toBe(true)
    expect(r.impact).toEqual([])
  })
})

// D-IB36 (Rodada 4, Valdo 2026-10-10): linha de vigência que SOME da fonte ganha o fato "ausente desde a
// versão X" (nunca é apagada); volta na fonte = o fato é limpo.
describe('applyCatalog — fato "ausente da fonte" na história (D-IB36)', () => {
  it('linha que não veio nesta versão é marcada com a versão; a que voltou é limpa', async () => {
    const t = baseTables()
    // 000001 tinha uma linha antiga (dIniVig corrigida pelo IT) e 000006 estava marcada como ausente desde a v1.60
    t.tb_tax_ibscbs_classification_validity = [
      ...t.tb_tax_ibscbs_classification_validity.map(r => (r.code === '000006' ? { ...r, absent_since_version: 'IT v1.60' } : r)),
      { code: '000001', valid_from: '2025-06-01', valid_until: null, name: 'antiga', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-06-01' },
    ]
    const { conn, writes } = fakeConn(t)
    const r = await applyCatalog(conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.validity).toMatchObject({ deactivated: 1, revived: 1, deactivatedKeys: ['000001|2025-06-01'] })
    const marked = writes.find(w => /SET absent_since_version = \?/.test(w.sql))
    expect(marked?.params).toEqual(['IT v1.70', '000001', '2025-06-01'])
    expect(writes.some(w => /absent_since_version = NULL/.test(w.sql) && w.params.includes('000006'))).toBe(true)
    // nada é apagado
    expect(writes.some(w => /^DELETE/.test(w.sql) || /tb_tax_ibscbs_classification_validity\s+SET deleted = 'S'/.test(w.sql))).toBe(false)
  })

  it('linha já marcada que segue ausente não é regravada', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification_validity.push(
      { code: '000001', valid_from: '2025-06-01', valid_until: null, name: 'antiga', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-06-01', absent_since_version: 'IT v1.60' })
    const { conn, writes } = fakeConn(t)
    const r = await applyCatalog(conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.validity.deactivated).toBe(0)
    expect(writes.some(w => /SET absent_since_version = \?/.test(w.sql))).toBe(false)
  })

  // D-IB39 (Rodada 5, Valdo 2026-10-10): as marcações entram no limite de encolhimento (bruto)
  it('marcações > 10 % da história: ensaio avisa, ato recusa sem --aceita-encolher e grava com ele', async () => {
    const withOld = () => {
      const t = baseTables()
      t.tb_tax_ibscbs_classification_validity.push(   // 1 de 3 presentes some = 33 %
        { code: '000001', valid_from: '2025-06-01', valid_until: null, name: 'antiga', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-06-01' })
      return t
    }
    const ensaio = await applyCatalog(fakeConn(withOld()).conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: false, unconfirmed: [] })
    // 000001 segue na fonte com outra vigência = código que segue na fonte (não é código que sumiu)
    expect(ensaio.shrink).toEqual([{ list: 'validity', aliveBefore: 3, deactivated: 1, codeInSource: 1, codeVanished: 0, endedBeforeDate: 0 }])

    const recusa = fakeConn(withOld())
    await expect(applyCatalog(recusa.conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: true, unconfirmed: [] }))
      .rejects.toThrow(/mais de 10 %[\s\S]*história do cClassTrib \(linhas ausentes da fonte ou com a vigência encerrada antes da data da carga\) \[validity\]: 1 de 3 — 1 de código que segue na fonte \(ex\.: vigência corrigida\), 0 de código que sumiu da fonte/)
    expect(recusa.raw.commit).not.toHaveBeenCalled()

    const aceita = fakeConn(withOld())
    const r = await applyCatalog(aceita.conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: true, unconfirmed: [], allowShrink: true })
    expect(r.applied).toBe(true)
  })

  // gate socrático do delta R5: a base do limite é o que estava PRESENTE na fonte — a linha já marcada
  // ausente (carga anterior) não entra na base nem conta de novo; código que sumiu aparece como tal
  it('linha já marcada ausente: fora da base (aliveBefore 2) e sem nova marcação — shrink vazio', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification_validity.push(
      { code: '000001', valid_from: '2025-06-01', valid_until: null, name: 'antiga', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-06-01', absent_since_version: 'IT v1.60' })
    const r = await applyCatalog(fakeConn(t).conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.validity.aliveBefore).toBe(2)
    expect(r.validity.deactivated).toBe(0)
    expect(r.shrink).toEqual([])
  })

  it('código que sumiu da fonte aparece como "sumiu", não como código que segue na fonte', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification_validity.push(
      { code: '999999', valid_from: '2025-06-01', valid_until: null, name: 'sumiu', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-06-01' })
    const r = await applyCatalog(fakeConn(t).conn, { it: catalog(), itVersion: 'IT v1.70', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.shrink).toEqual([{ list: 'validity', aliveBefore: 3, deactivated: 1, codeInSource: 0, codeVanished: 1, endedBeforeDate: 0 }])
    expect(shrinkLine(r.shrink[0])).toMatch(/0 de código que segue na fonte.*1 de código que sumiu da fonte/)
  })

  // gate adversarial do delta R5 (caso não testado): fronteira exata do limite na história, no ATO
  it('fronteira da história: 18 de 180 (10 % exatos) grava; 19 de 180 recusa sem --aceita-encolher', async () => {
    const build = (dropped: number) => {
      const t = baseTables()
      const extras = Array.from({ length: 178 }, (_, i) => String(900000 + i))
      for (const code of extras) {
        t.tb_tax_ibscbs_classification_validity.push({ code, valid_from: '2026-01-01', valid_until: null, name: 'x', description: 'x', requires_regular_taxation: 'N', source_updated_at: '2026-01-01' })
        t.tb_tax_ibscbs_classification.push({ code, cst: '000' })
      }
      const it = catalog()
      it.classifications.push(...extras.slice(dropped).map(code => ({
        code, cst: '000', name: 'x', description: 'x', validFrom: '2026-01-01', validUntil: null,
        requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: [] as any[] })))
      return { conn: fakeConn(t), it }
    }
    const ok = build(18)
    const r = await applyCatalog(ok.conn.conn, { it: ok.it, itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] })
    expect(r.validity).toMatchObject({ aliveBefore: 180, deactivated: 18 })
    expect(r.shrink).toEqual([])
    expect(ok.conn.raw.commit).toHaveBeenCalledTimes(1)

    const no = build(19)
    await expect(applyCatalog(no.conn.conn, { it: no.it, itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] }))
      .rejects.toThrow(/\[validity\]: 19 de 180 — 0 de código que segue na fonte \(ex\.: vigência corrigida\), 19 de código que sumiu da fonte/)
    expect(no.conn.raw.commit).not.toHaveBeenCalled()
  })
})

describe('isCalendarDate — datas da fonte e do --date', () => {
  it('só AAAA-MM-DD que existe no calendário', () => {
    expect(isCalendarDate('2026-10-10')).toBe(true)
    expect(isCalendarDate('2028-02-29')).toBe(true)
    for (const bad of ['2026-02-30', '2026-13-45', '2026-1-1', '2026-01-01 lixo', '']) expect(isCalendarDate(bad)).toBe(false)
  })
})

// D-IB44 (Rodada 6, Valdo 2026-10-11 — gate adversarial do delta R5, LOW 1): encerrar a vigência de linhas
// VIGENTES na data da carga (dFimVig antes dela) conta no limite da história e põe o código no impacto
describe('applyCatalog — D-IB44 vigência encerrada antes da data da carga', () => {
  const endedCatalog = (validUntil: string | null) => {
    const it = catalog()
    it.classifications[1] = { ...it.classifications[1], validUntil }   // 000006 (vigente desde 2026-01-01)
    return it
  }
  const base = { itVersion: 'IT t', models: ['SE'] as Array<'SE'>, unconfirmed: [] }

  it('linha vigente na data com a vigência encerrada antes dela conta no limite (bruto); o ato recusa sem --aceita-encolher', async () => {
    const ensaio = await applyCatalog(fakeConn(baseTables()).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10' })
    expect(ensaio.validityEnded).toEqual(['000006|2026-01-01'])
    expect(ensaio.shrink).toEqual([{ list: 'validity', aliveBefore: 2, deactivated: 1, codeInSource: 0, codeVanished: 0, endedBeforeDate: 1,
      endedWithSuccessor: 0, endedNoSuccessor: 1, beforeDate: '2026-10-10', vigentOnDate: 2 }])
    expect(ensaio.validityVigentOnDate).toBe(2)

    const recusa = fakeConn(baseTables())
    await expect(applyCatalog(recusa.conn, { ...base, it: endedCatalog('2026-10-09'), apply: true, date: '2026-10-10' }))
      .rejects.toThrow(/\[validity\]: 1 de 2 — 0 de código que segue na fonte \(ex\.: vigência corrigida\), 0 de código que sumiu da fonte, 1 com a vigência encerrada antes de 2026-10-10 \(0 de código com outra linha vigente nessa data, 1 de código sem linha vigente nessa data\)/)
    expect(recusa.raw.commit).not.toHaveBeenCalled()

    const aceita = fakeConn(baseTables())
    const r = await applyCatalog(aceita.conn, { ...base, it: endedCatalog('2026-10-09'), apply: true, date: '2026-10-10', allowShrink: true })
    expect(r.applied).toBe(true)
  })

  it('não conta: fim no futuro, fim na própria data, linha que já não valia, linha superada, carga sem data', async () => {
    for (const until of ['2026-12-31', '2026-10-10']) {
      const r = await applyCatalog(fakeConn(baseTables()).conn, { ...base, it: endedCatalog(until), apply: false, date: '2026-10-10' })
      expect(r.validityEnded).toEqual([])
      expect(r.shrink).toEqual([])
    }
    const expired = baseTables()
    expired.tb_tax_ibscbs_classification_validity[1].valid_until = '2026-05-01'   // já não valia na data
    expect((await applyCatalog(fakeConn(expired).conn, { ...base, it: endedCatalog('2026-04-01'), apply: false, date: '2026-10-10' })).validityEnded).toEqual([])
    const superseded = baseTables()
    superseded.tb_tax_ibscbs_classification_validity[1].absent_since_version = 'IT v1.60'   // revive: não é "deixa de valer"
    expect((await applyCatalog(fakeConn(superseded).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10' })).validityEnded).toEqual([])
    expect((await applyCatalog(fakeConn(baseTables()).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false })).validityEnded).toEqual([])
  })

  it('impacto: o código encerrado sem outra linha vigente na data entra; com outra linha vigente, não', async () => {
    const tables = (aliveToday: Row[]) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__pieceBefore = bothAccepted()
      t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, ...aliveToday.map(r => ({ validFrom: '2026-01-01', ...r }))])
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = [{ code: '000006', n: 2, ids: '40,41' }]
      return t
    }
    const input = { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10', reportImpact: true }
    const r = await applyCatalog(fakeConn(tables([])).conn, input)
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 2, serviceIds: [40, 41],
      registrationStillAccepts: false, reason: 'no-line' }])
    expect((await applyCatalog(fakeConn(tables([{ code: '000006' }])).conn, input)).impact).toEqual([])
  })

  // gate socrático do delta R6 (achado 7): fim já marcado no futuro ou na própria data, encurtado para antes dela, conta
  it('fronteiras: vigência que acabava no futuro ou na própria data, encurtada para antes dela, conta', async () => {
    for (const before of ['2026-12-31', '2026-10-10']) {
      const t = baseTables()
      t.tb_tax_ibscbs_classification_validity[1].valid_until = before
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10' })
      expect(r.validityEnded).toEqual(['000006|2026-01-01'])
    }
  })

  // achado 2: o desdobramento separa substituição (código com outra linha vigente na data) de código que deixa de valer
  it('desdobramento: encerrada com sucessora vigente na data × sem', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t['__alive.tb_tax_ibscbs_classification_validity'] = [{ code: '000006' }]
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10' })
    expect(r.shrink[0]).toMatchObject({ endedBeforeDate: 1, endedWithSuccessor: 1, endedNoSuccessor: 0, beforeDate: '2026-10-10' })
  })

  // achado 1: o impacto lê o estado PÓS-carga (antes do rollback) pela linha VIGENTE na data — o fake confere SQL e parâmetros
  it('impacto: a consulta central roda ANTES do rollback, pela linha vigente na data, com a data nos dois lados', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    const seen: Array<{ sql: string; params: unknown[] }> = []
    t.__pieceBefore = bothAccepted()
    t.__piece = (sql: string, params: unknown[]) => { seen.push({ sql, params }); return pieceOf([{ code: '000001', validFrom: '2026-01-01' }])(sql, params) }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = [{ code: '000006', n: 1, ids: '40' }]
    const { conn, raw } = fakeConn(t)
    const r = await applyCatalog(conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10', reportImpact: true })
    expect(r.impact).toHaveLength(1)
    // D-IB47: a pergunta é o veredito da peça em LOTE na data do fato (linha vigente, sem superada), para os códigos tocados
    const atSql = seen.find(x => /IN \(\?\)/.test(x.sql) && /v\.valid_from <= \?/.test(x.sql))
    expect(atSql?.sql).toContain("a.model = ? AND a.deleted = 'N'")
    expect(atSql?.sql).toContain('v.absent_since_version IS NULL AND v.valid_from <= ? AND (v.valid_until IS NULL OR v.valid_until >= ?)')
    expect(atSql?.params).toEqual(['SE', ['000001', '000006'], '2026-10-10', '2026-10-10'])
    // a 1ª pergunta acontece ANTES de qualquer gravação; todas, ANTES do rollback
    const sqls = raw.query.mock.calls.map((c: any[]) => String(c[0]).replace(/\s+/g, ' ').trim())
    const pieceAt = sqls.map((x: string, i: number) => [x, i] as const).filter(([x]) => x.includes('AS applicable')).map(([, i]) => i)
    expect(pieceAt.length).toBeGreaterThanOrEqual(2)
    for (const i of pieceAt) expect(raw.query.mock.invocationCallOrder[i]).toBeLessThan(raw.rollback.mock.invocationCallOrder[0])
    expect(pieceAt[0]).toBeLessThan(sqls.findIndex((x: string) => /^(INSERT|UPDATE)/.test(x)))
  })

  // gate adversarial do delta R6 (casos não testados): as DUAS causas somam no limite, sem dupla contagem
  it('limite: marcadas ausentes + encerradas somam (9 + 9 = 18 de 180 grava; 9 + 10 = 19 recusa); mesmo código conta as 2 linhas', async () => {
    const build = (ended: number) => {
      const t = baseTables()
      const extras = Array.from({ length: 178 }, (_, i) => String(900000 + i))
      for (const code of extras) {
        t.tb_tax_ibscbs_classification_validity.push({ code, valid_from: '2026-01-01', valid_until: null, name: 'x', description: 'x', requires_regular_taxation: 'N', source_updated_at: '2026-01-01' })
        t.tb_tax_ibscbs_classification.push({ code, cst: '000' })
      }
      const it = catalog()
      // 9 primeiros somem da fonte (marcados); os 'ended' seguintes vêm com dFimVig antes da data
      it.classifications.push(...extras.slice(9).map((code, i) => ({
        code, cst: '000', name: 'x', description: 'x', validFrom: '2026-01-01', validUntil: i < ended ? '2026-10-09' : null,
        requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: [] as any[] })))
      return { c: fakeConn(t), it }
    }
    const ok = build(9)
    const r = await applyCatalog(ok.c.conn, { ...base, it: ok.it, apply: true, date: '2026-10-10' })
    expect([r.validity.deactivated, r.validityEnded.length, r.shrink]).toEqual([9, 9, []])
    expect(ok.c.raw.commit).toHaveBeenCalledTimes(1)
    const no = build(10)
    await expect(applyCatalog(no.c.conn, { ...base, it: no.it, apply: true, date: '2026-10-10' }))
      .rejects.toThrow(/\[validity\]: 19 de 180 — 0 de código que segue na fonte \(ex\.: vigência corrigida\), 9 de código que sumiu da fonte, 10 com a vigência encerrada antes de 2026-10-10/)
    expect(no.c.raw.commit).not.toHaveBeenCalled()

    // mesmo código: a linha antiga some da fonte (marcada) e a outra é encerrada — 2 linhas distintas
    const same = baseTables()
    same.tb_tax_ibscbs_classification_validity.push(
      { code: '000006', valid_from: '2025-01-01', valid_until: null, name: 'antiga', description: 'd', requires_regular_taxation: 'N', source_updated_at: '2025-01-01' })
    const r2 = await applyCatalog(fakeConn(same).conn, { ...base, it: endedCatalog('2026-10-09'), apply: false, date: '2026-10-10' })
    expect(r2.validity.deactivatedKeys).toEqual(['000006|2025-01-01'])
    expect(r2.validityEnded).toEqual(['000006|2026-01-01'])
    expect(r2.shrink[0]).toMatchObject({ aliveBefore: 3, deactivated: 2, codeInSource: 1, endedBeforeDate: 1, endedNoSuccessor: 1 })
  })
})

// Rodada 7 (Valdo 2026-10-11, "siga as recomendações"): D-IB45 aviso prospectivo · D-IB46 vigentes na data · D-IB47 impacto
// pela peça + flag de tributação regular
describe('applyCatalog — Rodada 7 (D-IB45…D-IB47)', () => {
  const base = { itVersion: 'IT t', models: ['SE'] as Array<'SE'>, unconfirmed: [], apply: false, reportImpact: true }
  const client = (codes: Record<string, string>) => (sql: string, params: unknown[]) =>
    (params[0] as string[]).filter(c => codes[c]).map(c => ({ code: c, n: 1, ids: codes[c] }))

  it('D-IB47: a fonte liga a tributação regular numa linha vigente usada → candidata; a peça recusa; o impacto lista', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    const it = catalog()
    it.classifications[1] = { ...it.classifications[1], requiresRegularTaxation: true }   // 000006 passa a exigir gTribRegular
    t.__pieceBefore = bothAccepted()
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000006', validFrom: '2026-01-01', requiresRegular: 'S' }])
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000006': '50' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it, date: '2026-10-10' })
    expect(r.validityRegularOn).toEqual(['000006|2026-01-01'])
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 1, serviceIds: [50],
      registrationStillAccepts: false, reason: 'requires-regular' }])
  })

  it('D-IB45: código aceito hoje que perde a linha até a obrigação aparece no aviso prospectivo com a data da perda (fora do limite)', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__ahead = [
      { code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' },   // perde em 01/01/2027 (dia da obrigação)
      { code: '000006', valid_from: '2026-01-01', valid_until: '2026-10-10' },   // fim NA data da carga → perde amanhã
      { code: '000009', valid_from: '2026-01-01', valid_until: '2026-11-30' },   // tem sucessora com presença → não perde
      { code: '000009', valid_from: '2026-12-01', valid_until: null },
    ]
    t.__piece = pieceOf([
      { code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' },
      { code: '000006', validFrom: '2026-01-01', validUntil: '2026-10-10' },
      { code: '000009', validFrom: '2026-01-01', validUntil: '2026-11-30' },
      { code: '000009', validFrom: '2026-12-01' },
    ])
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61,62', '000006': '63', '000009': '64' })
    ;(t.tb_tax_ibscbs_classification as Row[]).push({ code: '000009', cst: '000' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
    expect(r.impact).toEqual([])
    expect(r.shrink).toEqual([])
    expect(r.impactAhead).toEqual([
      { schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000001', services: 1, serviceIds: [61, 62], lossDate: '2027-01-01', reason: 'no-line' },
      { schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 1, serviceIds: [63], lossDate: '2026-10-11', reason: 'no-line' },
    ])
  })

  it('D-IB45: linha nova SEM presença que passa a valer dentro da janela também é perda; D-IB49: depois da obrigação, data + 90', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    const ahead = [{ code: '000001', valid_from: '2026-12-01', valid_until: null }]
    t.__ahead = ahead
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: '2026-12-01', applicable: 0 }])
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
    expect(r.impactAhead.map(x => [x.code, x.lossDate, x.reason])).toEqual([['000001', '2026-12-01', 'not-applicable']])

    // D-IB49: depois da obrigação não há janela do cadastro, mas o aviso olha data + 90 (2027-01-05 → 2027-04-05)
    let params: unknown[] = []
    t.__ahead = (_s: string, p: unknown[]) => { params = p; return [
      { code: '000001', valid_from: '2026-01-01', valid_until: '2027-03-31' },    // perde em 01/04 — dentro
      { code: '000006', valid_from: '2026-01-01', valid_until: '2027-04-05' },    // perde em 06/04 — fora
    ] }
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2027-03-31' },
      { code: '000006', validFrom: '2026-01-01', validUntil: '2027-04-05' }])
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61', '000006': '62' })
    const after = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2027-01-05' })
    expect(params).toEqual(['2027-01-05', '2027-04-05', '2027-01-05', '2027-04-05'])
    expect(after.impactAhead.map(x => [x.code, x.lossDate])).toEqual([['000001', '2027-04-01']])
  })

  it('D-IB45: o aviso NÃO roda no ato; sem data o ensaio com impacto é recusado (R7-S6)', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    let asked = 0
    t.__ahead = () => { asked++; return [] }
    t.tb_institution = () => { throw new Error('o ato não deveria listar clientes') }
    await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), apply: true, date: '2026-10-10' })
    await expect(applyCatalog(fakeConn({ ...baseTables(), __ahead: t.__ahead }).conn, { ...base, it: catalog() }))
      .rejects.toThrow(/exige a data da carga/)
    expect(asked).toBe(0)
  })

  // R7-S4: a consulta do aviso pega o fim NA data (>=) e as linhas novas da janela, e roda antes do rollback
  it('D-IB45: SQL e parâmetros da consulta do aviso; roda antes do rollback; clientes lidos depois', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    const seen: Array<{ sql: string; params: unknown[] }> = []
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000006', validFrom: '2026-01-01' }])
    t.__ahead = (sql: string, params: unknown[]) => { seen.push({ sql, params }); return [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }] }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
    const { conn, raw } = fakeConn(t)
    const r = await applyCatalog(conn, { ...base, it: catalog(), date: '2026-10-10' })
    expect(r.impactAhead).toHaveLength(1)
    expect(seen).toHaveLength(1)
    expect(seen[0].sql).toContain("WHERE deleted = 'N' AND absent_since_version IS NULL AND ((valid_until >= ? AND valid_until < ?) OR (valid_from > ? AND valid_from <= ?))")
    // D-IB49: horizonte = o maior entre a obrigação (2027-01-01) e a data + 90 dias (2027-01-08)
    expect(seen[0].params).toEqual(['2026-10-10', '2027-01-08', '2026-10-10', '2027-01-08'])
    expect(r.impactAheadUntil).toBe('2027-01-08')
    const sqls = raw.query.mock.calls.map((c: any[]) => String(c[0]))
    const ahead = sqls.findIndex((x: string) => x.includes('ibscbs-ahead'))
    const client1 = sqls.findIndex((x: string) => /FROM `setes_a`/.test(x))
    expect(raw.query.mock.invocationCallOrder[ahead]).toBeLessThan(raw.rollback.mock.invocationCallOrder[0])
    expect(raw.rollback.mock.invocationCallOrder[0]).toBeLessThan(raw.query.mock.invocationCallOrder[client1])
  })

  // R7-S1 (provado pelo gate socrático): a linha nova SOBREPOSTA que já vale na data, sem presença, tira o código de
  // "aceito" sem ser nenhum "tipo" de mudança — só a diferença do veredito antes × depois pega
  it('R7-S1: linha nova sobreposta que já vale na data, sem presença, entra no impacto (D-IB59: o selo também deixa de aceitar)', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    const it = catalog()
    it.classifications.push({ code: '000001', cst: '000', name: 'nova', description: 'd', validFrom: '2026-10-05', validUntil: null,
      requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-10-05', models: ['SE'] })
    t.__pieceBefore = bothAccepted()
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: '2026-10-05', applicable: 0 },
      { code: '000006', validFrom: '2026-01-01' }])
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '70' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it, unconfirmed: [{ code: '000001', validFrom: '2026-10-05' }], date: '2026-10-10' })
    expect([r.validityEnded, r.validityRegularOn, r.applicability.deactivatedKeys]).toEqual([[], [], []])   // nenhum "tipo" pegaria
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000001', services: 1, serviceIds: [70],
      registrationStillAccepts: false, reason: 'not-applicable' }])
  })

  // gate adversarial do delta R7 (ADV-R7-01, variantes provadas no harness): linha REVIVIDA ou ESTENDIDA que passa a ser a
  // vigente mais nova sem presença — o veredito antes × depois pega as duas
  it('ADV-R7-01: linha revivida (estava ausente) ou estendida (já não valia) que vira a vigente mais nova sem presença entra no impacto', async () => {
    const withLine = (): ItCatalog => {
      const it = catalog()
      it.classifications.push({ code: '000001', cst: '000', name: 'n1', description: 'd1', validFrom: '2026-09-01', validUntil: null,
        requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: ['55'] })   // sem presença na NFS-e
      return it
    }
    for (const extra of [
      { code: '000001', valid_from: '2026-09-01', valid_until: null, name: 'n1', description: 'd1', requires_regular_taxation: 'N',
        source_updated_at: '2026-01-01', absent_since_version: 'IT v1.65' },                       // revivida
      { code: '000001', valid_from: '2026-09-01', valid_until: '2026-09-30', name: 'n1', description: 'd1', requires_regular_taxation: 'N',
        source_updated_at: '2026-01-01' },                                                          // estendida
    ]) {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      ;(t.tb_tax_ibscbs_classification_validity as Row[]).push(extra)
      t.__pieceBefore = bothAccepted()
      t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: '2026-09-01', applicable: 0 },
        { code: '000006', validFrom: '2026-01-01' }])
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it: withLine(), date: '2026-10-11' })
      expect(r.impact.map(x => [x.code, x.reason, x.registrationStillAccepts])).toEqual([['000001', 'not-applicable', false]])   // D-IB59
    }
  })

  // casos não testados do gate adversarial R7: fronteiras do aviso prospectivo
  it('D-IB45/D-IB49 fronteiras: volta para a linha antiga sem presença; fim em 2027-01-01 dentro do horizonte, em 08/01 fora; carga em 31/12', async () => {
    const run = async (date: string, ahead: Row[], piece: Row[]) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__ahead = ahead
      t.__piece = pieceOf(piece)
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
      return (await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date })).impactAhead.map(x => [x.lossDate, x.reason])
    }
    // a linha nova com presença acaba em 30/11 e a antiga (sem presença) volta a ser a vigente mais nova
    expect(await run('2026-10-10', [{ code: '000001', valid_from: '2026-06-01', valid_until: '2026-11-30' }],
      [{ code: '000001', validFrom: '2026-01-01', applicable: 0 }, { code: '000001', validFrom: '2026-06-01', validUntil: '2026-11-30' }]))
      .toEqual([['2026-12-01', 'not-applicable']])
    // D-IB49: fim em 01/01/2027 perde em 02/01 — dentro do horizonte (data + 90 = 08/01); fim em 08/01 perde em 09/01 — fora
    expect(await run('2026-10-10', [{ code: '000001', valid_from: '2026-01-01', valid_until: '2027-01-01' }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2027-01-01' }])).toEqual([['2027-01-02', 'no-line']])
    expect(await run('2026-10-10', [{ code: '000001', valid_from: '2026-01-01', valid_until: '2027-01-08' }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2027-01-08' }])).toEqual([])
    // carga em 31/12 com fim no mesmo dia: perde na obrigação
    expect(await run('2026-12-31', [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }])).toEqual([['2027-01-01', 'no-line']])
  })

  // D-IB50 (Rodada 8): o aviso parte também do código aceito só pelo CADASTRO (linha futura na janela — o que o selo mostra)
  it('D-IB50: código aceito só pelo cadastro cuja linha futura acaba antes do horizonte entra no aviso com acceptedFrom; o que ninguém aceita, não', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__ahead = [
      { code: '000006', valid_from: '2026-11-01', valid_until: '2026-12-15' },   // a futura do cadastro: vale de 01/11 a 15/12
      { code: '000009', valid_from: '2026-11-01', valid_until: '2026-12-15' },   // futura SEM presença: ninguém aceita
    ]
    ;(t.tb_tax_ibscbs_classification as Row[]).push({ code: '000009', cst: '000' })
    t.__piece = pieceOf([
      { code: '000001', validFrom: '2026-01-01' },
      { code: '000006', validFrom: '2026-01-01', applicable: 0 },                     // hoje: sem presença (o faturamento recusa)
      { code: '000006', validFrom: '2026-11-01', validUntil: '2026-12-15' },          // o cadastro aceita por esta (selo "aceita")
      { code: '000009', validFrom: '2026-11-01', validUntil: '2026-12-15', applicable: 0 },
    ])
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000006': '80', '000009': '81' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
    expect(r.impact).toEqual([])   // nada mudou nesta carga
    expect(r.impactAhead).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 1, serviceIds: [80],
      lossDate: '2026-12-16', reason: 'not-applicable', acceptedFrom: '2026-11-01' }])
  })

  // gate socrático do delta R8 (S8-2): o topo do horizonte é INCLUSIVO para a perda e para o início de linha nova
  it('D-IB49: perda NO dia do horizonte entra; linha nova sem presença que começa NO horizonte entra; um dia depois, não', async () => {
    const run = async (ahead: Row[], piece: Row[]) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__ahead = ahead
      t.__piece = pieceOf(piece)
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
      return (await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })).impactAhead.map(x => [x.lossDate, x.reason])
    }
    // horizonte da carga de 10/10/2026 = 2027-01-08
    expect(await run([{ code: '000001', valid_from: '2026-01-01', valid_until: '2027-01-07' }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2027-01-07' }])).toEqual([['2027-01-08', 'no-line']])
    expect(await run([{ code: '000001', valid_from: '2027-01-08', valid_until: null }],
      [{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: '2027-01-08', applicable: 0 }])).toEqual([['2027-01-08', 'not-applicable']])
    expect(await run([{ code: '000001', valid_from: '2027-01-09', valid_until: null }],
      [{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: '2027-01-09', applicable: 0 }])).toEqual([])
  })

  it('aheadHorizon: o maior entre a obrigação e a data + 90 (virada de 02→03→04/10/2026, 29/02/2028, depois da obrigação)', () => {
    expect(aheadHorizon('2026-10-02')).toBe('2027-01-01')   // data + 90 = 2026-12-31 < obrigação
    expect(aheadHorizon('2026-10-03')).toBe('2027-01-01')   // empate
    expect(aheadHorizon('2026-10-04')).toBe('2027-01-02')
    expect(aheadHorizon('2027-01-05')).toBe('2027-04-05')   // sem janela do cadastro
    expect(aheadHorizon('2027-12-01')).toBe('2028-02-29')
    expect(aheadHorizon('2028-02-29')).toBe('2028-05-29')
    // gate adversarial R8 (LOW): perto do fim do calendário não estoura para o ano 10000
    expect(aheadHorizon('9999-12-31')).toBe('9999-12-31')
    expect(aheadHorizon('9999-10-02')).toBe('9999-12-31')
    expect(aheadHorizon('9999-10-01')).toBe('9999-12-30')
  })

  it('D-IB49: o horizonte só existe no ensaio — no ato impactAheadUntil fica null; aviso pela data do fato não traz acceptedFrom', async () => {
    const ato = await applyCatalog(fakeConn(baseTables()).conn, { ...base, it: catalog(), apply: true, date: '2026-10-10' })
    expect(ato.impactAheadUntil).toBeNull()
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000006', validFrom: '2026-01-01' }])
    t.__ahead = [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
    expect(r.impactAhead).toHaveLength(1)
    expect('acceptedFrom' in r.impactAhead[0]).toBe(false)
  })

  // S8-3: casos da D-IB50 sem teste
  it('D-IB50: o mesmo serviço no impacto (recusado hoje) e no aviso (aceito pelo cadastro por uma linha futura que também acaba)', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__pieceBefore = bothAccepted()
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-10-09' },
      { code: '000001', validFrom: '2026-11-01', validUntil: '2026-12-15' }, { code: '000006', validFrom: '2026-01-01' }])
    t.__ahead = [{ code: '000001', valid_from: '2026-11-01', valid_until: '2026-12-15' }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-11' })
    expect(r.impact.map(x => [x.code, x.reason, x.registrationStillAccepts])).toEqual([['000001', 'no-line', true]])
    expect(r.impactAhead.map(x => [x.code, x.acceptedFrom, x.lossDate, x.reason])).toEqual([['000001', '2026-11-01', '2026-12-16', 'no-line']])
  })

  it('D-IB50: a consulta do cadastro NÃO roda quando todo código do aviso já é aceito hoje; aceito pelo cadastro que não perde não entra', async () => {
    let registrationAsked = 0
    const rows = [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000006', validFrom: '2026-01-01', applicable: 0 },
      { code: '000006', validFrom: '2026-11-01' }]   // 000006: só o cadastro aceita (futura aberta — nunca perde)
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__piece = (sql: string, params: unknown[]) => {
      if (!/v\.valid_from <= \?/.test(sql)) registrationAsked++
      return pieceOf(rows)(sql, params)
    }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '61', '000006': '62' })
    // mede só o que o AVISO acrescenta (o impacto da D-IB53 também consulta o cadastro): base = carga sem linhas no aviso
    const asked = async (ahead: Row[]) => {
      registrationAsked = 0
      t.__ahead = ahead
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
      return [registrationAsked, r] as const
    }
    const [baseline] = await asked([])
    const [k1, r] = await asked([{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }])
    expect(k1).toBe(baseline)   // o único código do aviso (000001) é aceito hoje → nenhuma consulta do cadastro a mais
    expect(r.impactAhead.map(x => x.code)).toEqual(['000001'])
    const [k2, r2] = await asked([{ code: '000006', valid_from: '2026-11-01', valid_until: null }])
    expect(k2).toBe(baseline + 1)   // 000006 não é aceito hoje → uma consulta em lote do cadastro
    expect(r2.impactAhead).toEqual([])   // passa a valer em 01/11 e não perde dentro do horizonte
  })

  // D-IB51 (Rodada 9): o aviso diz quando o código VOLTA a ser aceito dentro do horizonte (buraco temporário)
  it('D-IB51: buraco temporário — perda em 01/01/2027 e volta em 05/01 (sucessora já publicada); sem volta, sem o campo', async () => {
    const run = async (ahead: Row[], piece: Row[]) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__ahead = ahead
      t.__piece = pieceOf(piece)
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '61' })
      return (await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })).impactAhead
    }
    const gap = await run(
      [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-05', valid_until: null }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-05' }])
    expect(gap.map(x => [x.lossDate, x.reason, x.acceptedAgainFrom])).toEqual([['2027-01-01', 'no-line', '2027-01-05']])
    const definitive = await run([{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }],
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }])
    expect(definitive).toHaveLength(1)
    expect('acceptedAgainFrom' in definitive[0]).toBe(false)
  })

  // D-IB53 (Rodada 9; caso do gate adversarial R8 — adv8-d1…d3): a data do fato já recusava; a carga tira a aceitação do CADASTRO
  it('D-IB53: linha futura do cadastro some, perde a presença ou passa a exigir tributação regular → impacto com registrationOnly', async () => {
    const beforeRows = [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-10-09' },
      { code: '000001', validFrom: '2026-11-01', validUntil: '2026-12-31' }, { code: '000006', validFrom: '2026-01-01' }]
    for (const [future, reason] of [
      [{ absentSince: 'IT v1.80' }, 'no-line'],
      [{ applicable: 0 }, 'not-applicable'],
      [{ requiresRegular: 'S' }, 'requires-regular'],
    ] as const) {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__pieceBefore = pieceOf(beforeRows)
      t.__piece = pieceOf([beforeRows[0], { ...beforeRows[1], ...future }, beforeRows[2]])
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })
      expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000001', services: 1, serviceIds: [67],
        registrationStillAccepts: false, reason, registrationOnly: true }])
      expect(r.shrink).toEqual([])   // fora do limite
    }
    // controle: a linha futura do cadastro segue de pé → nada no impacto (e o aviso a acompanha — D-IB50)
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__pieceBefore = pieceOf(beforeRows)
    t.__piece = pieceOf(beforeRows)
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
    expect((await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })).impact).toEqual([])
  })

  // gate socrático do delta R9 (S9-4): lacunas de teste da D-IB51/D-IB53
  const runR9 = async (date: string, before: Row[] | null, after: Row[], ahead: Row[] = []) => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    if (before) t.__pieceBefore = pieceOf(before)
    t.__piece = pieceOf(after)
    t.__ahead = ahead
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
    return applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date })
  }

  it('D-IB53: registrationOnly não entra no aviso mesmo com linhas do código na consulta do aviso', async () => {
    const before = [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-10-09' },
      { code: '000001', validFrom: '2026-11-01', validUntil: '2026-12-31' }, { code: '000006', validFrom: '2026-01-01' }]
    const r = await runR9('2026-10-10', before, [before[0], { ...before[1], applicable: 0 }, before[2]],
      [{ code: '000001', valid_from: '2026-11-01', valid_until: '2026-12-31' }])
    expect(r.impact.map(x => [x.code, x.registrationOnly])).toEqual([['000001', true]])
    expect(r.impactAhead).toEqual([])
  })

  it('D-IB59: SOBREPOSIÇÃO de vigentes — o cadastro nunca aceitou pela antiga, então tirar a presença dela não é perda (antes e depois da obrigação)', async () => {
    for (const [date, from] of [['2026-10-10', '2026-10-01'], ['2027-01-05', '2027-01-02']] as const) {
      const before = [{ code: '000001', validFrom: '2026-01-01' }, { code: '000001', validFrom: from, applicable: 0 },
        { code: '000006', validFrom: '2026-01-01' }]   // fato e cadastro (D-IB59): a mais nova (sem presença) recusa — a antiga não conta
      const r = await runR9(date, before, [{ ...before[0], applicable: 0 }, before[1], before[2]])
      expect(r.impact).toEqual([])   // antes da D-IB59 saía registrationOnly — o selo dizia "aceita" pela antiga
    }
  })

  it('D-IB51: volta junto com acceptedFrom (aviso que parte do cadastro); volta NO horizonte entra, um dia depois não', async () => {
    const reg = await runR9('2026-10-10', null, [
      { code: '000001', validFrom: '2026-01-01', applicable: 0 },
      { code: '000001', validFrom: '2026-11-01', validUntil: '2026-12-15' },
      { code: '000001', validFrom: '2026-12-20' },
      { code: '000006', validFrom: '2026-01-01' },
    ], [{ code: '000001', valid_from: '2026-11-01', valid_until: '2026-12-15' }, { code: '000001', valid_from: '2026-12-20', valid_until: null }])
    expect(reg.impactAhead.map(x => [x.acceptedFrom, x.lossDate, x.reason, x.acceptedAgainFrom]))
      .toEqual([['2026-11-01', '2026-12-16', 'not-applicable', '2026-12-20']])
    for (const [again, expected] of [['2027-01-08', '2027-01-08'], ['2027-01-09', undefined]] as const) {
      const r = await runR9('2026-10-10', null, [
        { code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: again }, { code: '000006', validFrom: '2026-01-01' },
      ], [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: again, valid_until: null }])
      expect(r.impactAhead.map(x => [x.lossDate, x.acceptedAgainFrom])).toEqual([['2027-01-01', expected]])
    }
  })

  // gate adversarial do delta R9 (LOWs + casos não testados): fixa a semântica ATUAL até a Rodada 10 decidir (Q-IB54/Q-IB56)
  it('D-IB54: volta e perde de novo no horizonte → lostAgainFrom; linha não conferida não é volta (sem a conferência pendente na fonte, nada a mais)', async () => {
    const again = await runR9('2026-10-10', null, [
      { code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-05', validUntil: '2027-01-06' },
      { code: '000006', validFrom: '2026-01-01' },
    ], [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-05', valid_until: '2027-01-06' }])
    expect(again.impactAhead.map(x => [x.lossDate, x.acceptedAgainFrom, x.lostAgainFrom])).toEqual([['2027-01-01', '2027-01-05', '2027-01-07']])
    const unconfirmed = await runR9('2026-10-10', null, [
      { code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-05', applicable: 0 },
      { code: '000006', validFrom: '2026-01-01' },
    ], [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-05', valid_until: null }])
    expect(unconfirmed.impactAhead.map(x => [x.lossDate, x.reason, 'acceptedAgainFrom' in x, 'pendingReturnFrom' in x])).toEqual([['2027-01-01', 'no-line', false, false]])
  })

  it('D-IB53: o ATO não compara o cadastro (nenhuma pergunta à peça)', async () => {
    let asked = 0
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__piece = (sql: string, params: unknown[]) => { asked++; return pieceOf([])(sql, params) }
    await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), apply: true, date: '2026-10-10' })
    expect(asked).toBe(0)
  })

  // D-IB56 (Rodada 10): a sucessora está na FONTE mas a Calculadora ainda não conferiu (A-IB1) → pendingReturnFrom
  it('D-IB56: sucessora na fonte sem conferência da Calculadora → pendingReturnFrom; sem presença no SE ou exigindo tributação regular, não', async () => {
    const run = async (successor: Partial<{ models: any[]; requiresRegularTaxation: boolean }>) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' },
        { code: '000001', validFrom: '2027-01-05', applicable: 0 }, { code: '000006', validFrom: '2026-01-01' }])
      t.__ahead = [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-05', valid_until: null }]
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
      const it = catalog()
      it.classifications.push({ code: '000001', cst: '000', name: 'suc', description: 'd', validFrom: '2027-01-05', validUntil: null,
        requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-10-01', models: ['SE'], ...successor })
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it, unconfirmed: [{ code: '000001', validFrom: '2027-01-05' }], date: '2026-10-10' })
      return r.impactAhead.map(x => [x.lossDate, x.pendingReturnFrom])
    }
    expect(await run({})).toEqual([['2027-01-01', '2027-01-05']])
    expect(await run({ models: ['55'] })).toEqual([['2027-01-01', undefined]])
    expect(await run({ requiresRegularTaxation: true })).toEqual([['2027-01-01', undefined]])
  })

  // gate socrático do delta R10 (S10-3/S10-7): pendente no próprio dia da perda (o caso mais comum da A-IB1); com volta aceita, sem pendente
  it('D-IB56: sucessora não conferida que começa NO dia da perda → pendingReturnFrom = lossDate; com volta aceita, nenhum pendente', async () => {
    const run = async (piece: Row[], ahead: Row[], pendingFrom: string, extra: ItCatalog['classifications'] = []) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__piece = pieceOf(piece)
      t.__ahead = ahead
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
      const it = catalog()
      it.classifications.push({ code: '000001', cst: '000', name: 'suc', description: 'd', validFrom: pendingFrom, validUntil: null,
        requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-10-01', models: ['SE'] }, ...extra)
      const r = await applyCatalog(fakeConn(t).conn, { ...base, it, unconfirmed: [{ code: '000001', validFrom: pendingFrom }], date: '2026-10-10' })
      return r.impactAhead.map(x => [x.lossDate, x.reason, x.acceptedAgainFrom, x.pendingReturnFrom])
    }
    expect(await run(
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-01', applicable: 0 },
        { code: '000006', validFrom: '2026-01-01' }],
      [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-01', valid_until: null }],
      '2027-01-01')).toEqual([['2027-01-01', 'not-applicable', undefined, '2027-01-01']])
    // perda 01/01, pendente 03/01, volta ACEITA 06/01 → só a volta (D-IB56 é "sem volta aceita")
    expect(await run(
      [{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-03', validUntil: '2027-01-05', applicable: 0 },
        { code: '000001', validFrom: '2027-01-06' }, { code: '000006', validFrom: '2026-01-01' }],
      [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-03', valid_until: '2027-01-05' },
        { code: '000001', valid_from: '2027-01-06', valid_until: null }],
      '2027-01-03')).toEqual([['2027-01-01', 'no-line', '2027-01-06', undefined]])
  })

  // gate adversarial do delta R10 (casos não testados): bordas da D-IB54 e da D-IB56
  it('D-IB54: 2ª perda NO último dia do horizonte entra, um dia depois não; a 3ª perda não aparece', async () => {
    const run = async (lines: Array<[string, string | null]>) => {
      const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
      t.__piece = pieceOf([...lines.map(([f, u]) => ({ code: '000001', validFrom: f, validUntil: u })), { code: '000006', validFrom: '2026-01-01' }])
      t.__ahead = lines.map(([f, u]) => ({ code: '000001', valid_from: f, valid_until: u }))
      t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
      t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
      return (await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), date: '2026-10-10' })).impactAhead
        .map(x => [x.lossDate, x.acceptedAgainFrom, x.lostAgainFrom])
    }
    // horizonte 2027-01-08: a volta vai até 07/01 → perde de novo em 08/01 (dentro); até 08/01 → perderia em 09/01 (fora)
    expect(await run([['2026-01-01', '2026-12-31'], ['2027-01-05', '2027-01-07']])).toEqual([['2027-01-01', '2027-01-05', '2027-01-08']])
    expect(await run([['2026-01-01', '2026-12-31'], ['2027-01-05', '2027-01-08']])).toEqual([['2027-01-01', '2027-01-05', undefined]])
    // volta, perde, volta de novo: a 3ª transição não aparece
    expect(await run([['2026-01-01', '2026-12-31'], ['2027-01-02', '2027-01-03'], ['2027-01-06', null]]))
      .toEqual([['2027-01-01', '2027-01-02', '2027-01-04']])
  })

  it('D-IB56: sucessora BLOQUEADA pela Calculadora (D-IB28 (a)) não vira pendente — só a não conferida', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01', validUntil: '2026-12-31' }, { code: '000001', validFrom: '2027-01-05', applicable: 0 },
      { code: '000006', validFrom: '2026-01-01' }])
    t.__ahead = [{ code: '000001', valid_from: '2026-01-01', valid_until: '2026-12-31' }, { code: '000001', valid_from: '2027-01-05', valid_until: null }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '67' })
    const it = catalog()
    it.classifications.push({ code: '000001', cst: '000', name: 'suc', description: 'd', validFrom: '2027-01-05', validUntil: null,
      requiresRegularTaxation: false, ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-10-01', models: ['SE'] })
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it, blocked: [{ code: '000001', validFrom: '2027-01-05', model: 'SE' }], date: '2026-10-10' })
    expect(r.impactAhead.map(x => [x.lossDate, 'pendingReturnFrom' in x])).toEqual([['2027-01-01', false]])
  })
})


// D-IB113 (prompt_fase_ibs_cbs.md §13.8, fim): o indicador do grupo IBS/CBS (ind_gIBSCBS) é atributo do CST — a carga grava, conta a
// mudança e o impacto lista os serviços que passam a ser recusados (inclusive o NULL → 'N' da 1ª carga depois do script 73)
describe('applyCatalog — D-IB113 (indicador do grupo IBS/CBS do CST)', () => {
  const base = { itVersion: 'IT t', models: ['SE'] as Array<'SE'>, unconfirmed: [], apply: false, reportImpact: true }
  const client = (codes: Record<string, string>) => (sql: string, params: unknown[]) =>
    (params[0] as string[]).filter(c => codes[c]).map(c => ({ code: c, n: 1, ids: codes[c] }))
  const withCst = (group: boolean): ItCatalog => ({ ...catalog(), csts: [{ id: '000', description: 'Tributação integral', requiresGroup: group }] })
  const cstWrites = (writes: Array<{ sql: string; params: unknown[] }>) => writes.filter(w => /setes_central\.tb_tax_ibscbs /.test(w.sql))
  const tables = (stored: 'S' | 'N' | null) => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_tax_ibscbs = [{ id: '000', description: 'Tributação integral', requires_ibscbs_group: stored }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000001': '40' })
    return t
  }
  const groupPiece = (g: 'S' | 'N' | null) =>
    pieceOf([{ code: '000001', validFrom: '2026-01-01', requiresGroup: g }, { code: '000006', validFrom: '2026-01-01', requiresGroup: g }])

  it('indicador igual ao gravado = CST inalterado, nada escrito, nada a avisar', async () => {
    const { conn, writes } = fakeConn(tables('S'))
    const r = await applyCatalog(conn, { ...base, it: withCst(true), apply: true, reportImpact: false })
    expect(r.cst).toMatchObject({ unchanged: 1, updated: 0, inserted: 0 })
    expect(r.cstGroupOff).toEqual([])
    expect(cstWrites(writes)).toEqual([])
  })

  it("'S' → 'N': grava o indicador, avisa o CST e o impacto lista o serviço pela DIFERENÇA do veredito (motivo cst-without-group)", async () => {
    const t = tables('S')
    t.__pieceBefore = groupPiece('S')
    t.__piece = groupPiece('N')
    const { conn, writes } = fakeConn(t)
    const r = await applyCatalog(conn, { ...base, it: withCst(false), date: '2026-11-01' })
    expect(cstWrites(writes).map(w => w.params)).toEqual([['Tributação integral', 'N', 'IT t', '000']])
    expect(r.cst).toMatchObject({ updated: 1 })
    expect(r.cstGroupOff).toEqual(['000'])
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000001', services: 1, serviceIds: [40],
      registrationStillAccepts: false, reason: 'cst-without-group' }])
  })

  it("NULL → 'N' (1ª carga depois do script 73): o \"antes\" já recusava pela falha fechada — o impacto lista mesmo assim", async () => {
    const t = tables(null)
    t.__pieceBefore = groupPiece(null)
    t.__piece = groupPiece('N')
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: withCst(false), date: '2026-11-01' })
    expect(r.cstGroupOff).toEqual(['000'])
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000001', services: 1, serviceIds: [40],
      registrationStillAccepts: false, reason: 'cst-without-group' }])
  })

  it("NULL → 'S': grava, ninguém perde (antes recusado, depois aceito) — sem aviso nem impacto", async () => {
    const t = tables(null)
    t.__pieceBefore = groupPiece(null)
    t.__piece = groupPiece('S')
    const { conn, writes } = fakeConn(t)
    const r = await applyCatalog(conn, { ...base, it: withCst(true), date: '2026-11-01' })
    expect(cstWrites(writes).map(w => w.params[1])).toEqual(['S'])
    expect(r.cstGroupOff).toEqual([])
    expect(r.impact).toEqual([])
  })

  it('CST novo que não leva o grupo nasce com N e entra no aviso', async () => {
    const it = withCst(true)
    it.csts.push({ id: '410', description: 'Imunidade', requiresGroup: false })
    const { conn, writes } = fakeConn(tables('S'))
    const r = await applyCatalog(conn, { ...base, it, apply: true, reportImpact: false })
    expect(cstWrites(writes).map(w => w.params)).toEqual([['410', 'Imunidade', 'N', 'IT t']])
    expect(r.cstGroupOff).toEqual(['410'])
  })
})

// A-IB120 (gates da D-IB113): na 1ª carga depois do script 73 o indicador gravado é NULL — se o "antes" fosse lido com ele, todo
// código sairia recusado e as perdas por OUTRO motivo sumiriam do impacto. O "antes" é lido DEPOIS de gravar o indicador da fonte.
describe('applyCatalog — A-IB120 (linha de base do impacto com o indicador da fonte)', () => {
  const base = { itVersion: 'IT t', models: ['SE'] as Array<'SE'>, unconfirmed: [], apply: false, reportImpact: true }
  const client = (codes: Record<string, string>) => (sql: string, params: unknown[]) =>
    (params[0] as string[]).filter(c => codes[c]).map(c => ({ code: c, n: 1, ids: codes[c] }))
  const firstLoad = () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_tax_ibscbs = [{ id: '000', description: 'Tributação integral', requires_ibscbs_group: null }]
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    t['setes_a.tb_service_ibscbs'] = client({ '000006': '60' })
    return t
  }

  it('o "antes" é lido DEPOIS de gravar o indicador do CST (ordem dos comandos)', async () => {
    const t = firstLoad()
    t.__piece = bothAccepted()
    const { conn, raw } = fakeConn(t)
    await applyCatalog(conn, { ...base, it: catalog(), date: '2026-11-01' })
    const sqls = raw.query.mock.calls.map((c: any[]) => String(c[0]).replace(/\s+/g, ' '))
    const cstWrite = sqls.findIndex((q: string) => /^ ?UPDATE setes_central\.tb_tax_ibscbs SET/.test(q.trim()))
    const firstVerdict = sqls.findIndex((q: string) => q.includes('AS applicable'))
    expect(cstWrite).toBeGreaterThanOrEqual(0)
    expect(firstVerdict).toBeGreaterThan(cstWrite)
  })

  it("1ª carga (NULL → 'S') que TAMBÉM tira a presença de um código usado: o impacto mostra a perda (o NULL não esconde mais)", async () => {
    const t = firstLoad()
    t.__pieceBefore = bothAccepted()   // o retrato com o indicador da fonte: os dois aceitos antes da carga
    t.__piece = pieceOf([{ code: '000001', validFrom: '2026-01-01' }, { code: '000006', validFrom: '2026-01-01', applicable: 0 }])
    t.tb_tax_ibscbs_classification_applicability = [   // 000006 tinha presença viva na NFS-e — a carga a retira (não confirmado)
      { code: '000001', valid_from: '2026-01-01', model: 'SE', deleted: 'N' }, { code: '000006', valid_from: '2026-01-01', model: 'SE', deleted: 'N' }]
    const r = await applyCatalog(fakeConn(t).conn, { ...base, it: catalog(), unconfirmed: [{ code: '000006', validFrom: '2026-01-01' }], date: '2026-11-01' })
    expect(r.cstGroupOff).toEqual([])
    expect(r.impact).toEqual([{ schema: 'setes_a', institutionActive: true, kind: 'cClassTrib', code: '000006', services: 1, serviceIds: [60],
      registrationStillAccepts: false, reason: 'not-applicable' }])
  })
})


// IBS.E9.P4 (RF-CLS-09, A-IB143h, achado do P3): a redução vai para a história, o modelo 55 é carregado e o ensaio mede as regras de tributação.
describe('applyCatalog — redução, modelo 55 e impacto nas regras de tributação (IBS.E9.P4)', () => {
  const withReduction = (): ItCatalog => {
    const c = catalog()
    c.classifications[0] = { ...c.classifications[0], ibsReductionPct: 60, cbsReductionPct: 100 }
    return c
  }

  it('a linha nova grava a redução do IBS e da CBS (INSERT) e a lida do banco como NULL é regravada (UPDATE)', async () => {
    const t = baseTables()
    t.tb_tax_ibscbs_classification_validity = []
    const novo = fakeConn(t)
    const r = await applyCatalog(novo.conn, { it: withReduction(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] })
    expect(r.validity.inserted).toBe(2)
    const ins = novo.writes.find(w => /INSERT INTO setes_central\.tb_tax_ibscbs_classification_validity/.test(w.sql) && w.params[0] === '000001')!
    expect(ins.sql).toContain('ibs_reduction_rate, cbs_reduction_rate')
    expect(ins.params).toEqual(['000001', '2026-01-01', null, 'n1', 'd1', 'N', 'IT t', '2026-01-01', 60, 100])

    // carga anterior ao script 81: a coluna é NULL → vira UPDATE com a redução
    const antigo = fakeConn(baseTables())
    const r2 = await applyCatalog(antigo.conn, { it: withReduction(), itVersion: 'IT t', models: ['SE'], apply: true, unconfirmed: [] })
    expect(r2.validity.updated).toBe(2)
    const upd = antigo.writes.find(w => /UPDATE setes_central\.tb_tax_ibscbs_classification_validity/.test(w.sql) && w.params.includes('000001'))!
    expect(upd.sql).toContain('ibs_reduction_rate = ?, cbs_reduction_rate = ?')
    expect(upd.params.slice(6, 8)).toEqual([60, 100])
  })

  it('redução igual à gravada (texto do banco, dateStrings) não regrava a linha', async () => {
    const t = baseTables()
    for (const r of t.tb_tax_ibscbs_classification_validity as Row[]) { r.ibs_reduction_rate = '60.0000'; r.cbs_reduction_rate = '100.0000' }
    const c = catalog()
    c.classifications = c.classifications.map(x => ({ ...x, ibsReductionPct: 60, cbsReductionPct: 100 }))
    const { conn } = fakeConn(t)
    const r = await applyCatalog(conn, { it: c, itVersion: 'IT t', models: ['SE'], apply: false, unconfirmed: [] })
    expect(r.validity).toMatchObject({ unchanged: 2, updated: 0, inserted: 0 })
  })

  it("models ['SE','55'] grava a presença do 55 da linha confirmada e NÃO a da linha não confirmada", async () => {
    const naoConfirmada = fakeConn(baseTables())
    await applyCatalog(naoConfirmada.conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE', '55'], apply: true, allowShrink: true,
      unconfirmed: [{ code: '000001', validFrom: '2026-01-01' }],
    })
    const inserts = naoConfirmada.writes.filter(w => /INSERT INTO setes_central\.`tb_tax_ibscbs_classification_applicability`/.test(w.sql))
    expect(inserts.some(w => w.params[0] === '000001')).toBe(false)

    const confirmada = fakeConn(baseTables())
    await applyCatalog(confirmada.conn, { it: catalog(), itVersion: 'IT t', models: ['SE', '55'], apply: true, unconfirmed: [] })
    const ins = confirmada.writes.filter(w => /INSERT INTO setes_central\.`tb_tax_ibscbs_classification_applicability`/.test(w.sql)).map(w => w.params)
    expect(ins).toContainEqual(['000001', '2026-01-01', '55'])
    expect(ins).toContainEqual(['000006', '2026-01-01', 'SE'])
    expect(ins.some(p => p[2] === '65')).toBe(false)
  })

  it('o ENSAIO com o modelo 55 conta as regras de tributação cujo código o regular recusaria; o ato não lê os clientes', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }, { schema_name: 'setes_b', active: 'N' }]
    let params: unknown[] = []
    let ruleSql = ''
    t['setes_a.tb_tax_rule_ibscbs'] = (sql, p) => { params = p; ruleSql = sql; return [{ code: '000006', n: 2, ids: '4,5' }] }
    t['setes_b.tb_tax_rule_ibscbs'] = () => { throw Object.assign(new Error('denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' }) }
    const { conn } = fakeConn(t)
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE', '55'], apply: false, reportImpact: true, allowShrink: true, date: '2026-10-10',
      unconfirmed: [],
    })
    // aceitos no regular no 55: só o 000001 (000006 não tem presença no 55)
    expect(params).toEqual([['000001']])
    // GRUPO.E7.P2 (migration 086): a peça junta com a regra pela chave inteira — o mesmo id na matriz e na filial não conta dobrado
    expect(ruleSql.replace(/\s+/g, ' ')).toContain('ON r.id = x.id AND r.tb_institution_id = x.tb_institution_id')
    expect(r.ruleImpact).toEqual([{ schema: 'setes_a', institutionActive: true, code: '000006', rules: 2, ruleIds: [4, 5] }])
    expect(r.impactProblems).toEqual(expect.arrayContaining([expect.stringMatching(/^setes_b \(regras\): ER_TABLEACCESS_DENIED_ERROR/)]))

    const ato = { ...t, tb_institution: () => { throw new Error('o ato não deveria listar clientes') } } as typeof t
    const r2 = await applyCatalog(fakeConn(ato).conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE', '55'], apply: true, reportImpact: true, allowShrink: true, date: '2026-10-10', unconfirmed: [],
    })
    expect(r2.ruleImpact).toEqual([])
  })

  it('sem o 55 em models o relatório não mede as regras', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    const { conn } = fakeConn(t)
    const r = await applyCatalog(conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE'], apply: false, reportImpact: true, allowShrink: true, date: '2026-10-10', unconfirmed: [],
    })
    expect(r.ruleImpact).toEqual([])
  })
})

describe('regularAcceptedCodes — o que o regular aceitaria no 55, pela fonte (IBS.E9.P4)', () => {
  const rec = (over: Partial<ItCatalog['classifications'][number]>): ItCatalog['classifications'][number] => ({
    code: '000001', cst: '000', name: 'n', description: 'd', validFrom: '2026-01-01', validUntil: null, requiresRegularTaxation: false,
    ibsReductionPct: 0, cbsReductionPct: 0, updatedAt: '2026-01-01', models: ['SE', '55'], ...over,
  })

  it('só CST 000 e 200 sem gTribRegular, com presença no 55 e vigentes na data (a linha mais nova)', () => {
    const accepted = regularAcceptedCodes([
      rec({ code: '000001' }),
      rec({ code: '200001', cst: '200' }),
      rec({ code: '200002', cst: '200', requiresRegularTaxation: true }),
      rec({ code: '410001', cst: '410' }),
      rec({ code: '000002', models: ['SE'] }),
      rec({ code: '000003', validFrom: '2027-01-01' }),
      rec({ code: '000004', validUntil: '2026-06-30' }),
      rec({ code: '000005', validFrom: '2026-01-01' }),
      rec({ code: '000005', validFrom: '2026-09-01', models: ['SE'] }),   // a mais nova não tem o 55: o código não é aceito
    ], '2026-10-10')
    expect([...accepted].sort()).toEqual(['000001', '200001'])
    // paridade com a gravação da presença: linha não confirmada ou bloqueada no 55 não ganha o modelo 55
    const lacks = (c: { code: string }) => c.code === '200001'
    expect([...regularAcceptedCodes([rec({ code: '000001' }), rec({ code: '200001', cst: '200' })], '2026-10-10', lacks)]).toEqual(['000001'])
  })

  it('o ensaio do relatório usa a mesma paridade: código não confirmado ou bloqueado no 55 aparece no impacto das regras', async () => {
    const t: Record<string, Row[] | ((sql: string, params: unknown[]) => Row[])> = { ...baseTables() }
    t.tb_institution = [{ schema_name: 'setes_a', active: 'S' }]
    let params: unknown[] = []
    t['setes_a.tb_tax_rule_ibscbs'] = (_sql, p) => { params = p; return [] }
    await applyCatalog(fakeConn(t).conn, {
      it: catalog(), itVersion: 'IT t', models: ['SE', '55'], apply: false, reportImpact: true, allowShrink: true, date: '2026-10-10',
      unconfirmed: [{ code: '000001', validFrom: '2026-01-01' }],
    })
    expect(params).toEqual([['']])   // nenhum código aceito: o 000001 estava não confirmado
  })
})
