/// <reference types="jest" />
// setes-api:NFE.E1.P8 (D-NE300, D-NE301, D-NE304, D-NE309; NFE-API#6, NFE-API#9) — a porta `@shared/fiscal-voice` lê as faixas
// inutilizadas que o fisco ACEITOU (view `vw_invoice_number_voided` da nfe-api) pelo leitor do núcleo 6.1.0 (`readVoidedRanges`), e o
// boot confere a view (sonda `assertVoidedRangesReadable`). Leitor do núcleo REAL; banco simulado na fronteira com LINHAS CRUAS da view.
import * as fs from 'fs'
import * as path from 'path'
import { readVoidedRangesOfAxis, assertVoidedRangesReadable } from '../shared/fiscal-voice'

// D-F130: a porta grava o ALARME (tb_crashlytics) quando a leitura falha — aqui na fronteira, sem banco
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFP8'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))

const ENV0 = { ...process.env }
afterEach(() => { process.env = { ...ENV0 } })
const qOf = (...results: any[][]) => {
  const query = jest.fn()
  for (const r of results) query.mockResolvedValueOnce([r, []])
  return { query }
}
const AXIS = { institutionId: 1, model: '55', serie: 1, environment: 'H' as const }
/** Uma linha crua da view, como o SELECT do núcleo a devolve (aliases em camelCase). */
const raw = (over: Record<string, unknown> = {}) => ({
  institutionId: 1, id: 98, model: '55', serie: 1, numberFrom: 4, numberTo: 4, environment: 'H',
  dhRecbto: '2026-11-30 14:02:11', protocol: '141260000753839', ...over,
})
const unavailable = (cause: RegExp) =>
  expect.objectContaining({ statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE', ref: 'REFP8', causeMessage: expect.stringMatching(cause) })

describe('NFE.E1.P8 — a porta lê as faixas inutilizadas ACEITAS de um eixo (NFE-API#9)', () => {
  it('SELECT publicado da view das aceitas no banco fiscal, com os quatro eixos por parâmetro; mapa REAL do núcleo', async () => {
    const q = qOf([raw(), raw({ id: 99, numberFrom: 80, numberTo: 84, dhRecbto: null, protocol: null })])
    const rows = await readVoidedRangesOfAxis(q, AXIS)
    const [sql, params] = q.query.mock.calls[0]
    expect(sql).toMatch(/FROM `fiscal_api`\.vw_invoice_number_voided v/)
    expect(sql).toMatch(/v\.tb_institution_id = \? AND v\.model = \? AND v\.serie = \? AND v\.environment = \?/)
    expect(sql).not.toMatch(/vw_invoice_number_void v|FOR UPDATE/)          // nunca a view das RETIRADAS (pendente junto), nunca trava
    expect(params).toEqual([1, '55', 1, 'H'])
    expect(rows).toEqual([
      expect.objectContaining({ id: 98, numberFrom: 4, numberTo: 4, dhRecbto: '2026-11-30 14:02:11', protocol: '141260000753839' }),
      expect.objectContaining({ id: 99, numberFrom: 80, numberTo: 84, dhRecbto: null, protocol: null }),   // 563 sem data e sem protocolo
    ])
  })
  it('FISCAL_DB_NAME vale para a leitura das faixas', async () => {
    process.env.FISCAL_DB_NAME = 'fiscal_api_teste'
    const q = qOf([])
    expect(await readVoidedRangesOfAxis(q, AXIS)).toEqual([])
    expect(q.query.mock.calls[0][0]).toMatch(/FROM `fiscal_api_teste`\.vw_invoice_number_voided/)
  })
  it('erro do driver (fonte) → 503 FISCAL_VOICE_UNAVAILABLE com o ref do alarme gravado (D-F130)', async () => {
    const q = { query: jest.fn().mockRejectedValue(Object.assign(new Error('SELECT command denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' })) }
    await expect(readVoidedRangesOfAxis(q, AXIS)).rejects.toEqual(unavailable(/SELECT command denied/))
    const crash = (jest.requireMock('../shared/errors/crash.repository') as any).recordCrash as jest.Mock
    expect(crash).toHaveBeenCalledWith(expect.objectContaining({ ref: 'REFP8', code: 'FISCAL_VOICE_UNAVAILABLE', statusCode: 503, institutionId: 1 }))
  })
  it('linha torta (protocolo fora do TProt, faixa invertida, outro eixo) → 503 pelo mapa estrito do núcleo (contrato)', async () => {
    await expect(readVoidedRangesOfAxis(qOf([raw({ protocol: '123' })]), AXIS)).rejects.toEqual(unavailable(/TProt/))
    await expect(readVoidedRangesOfAxis(qOf([raw({ numberFrom: 9, numberTo: 4 })]), AXIS)).rejects.toEqual(unavailable(/faixa torta/))
    await expect(readVoidedRangesOfAxis(qOf([raw({ serie: 2 })]), AXIS)).rejects.toEqual(unavailable(/fora do eixo/))
  })
  it('eixo inválido (modelo fora da numeração nossa) → 503 antes do banco', async () => {
    const q = qOf()
    await expect(readVoidedRangesOfAxis(q, { ...AXIS, model: '57' })).rejects.toEqual(unavailable(/modelo/))
    expect(q.query).not.toHaveBeenCalled()
  })
})

describe('NFE.E1.P8 — a sonda do boot da view das faixas aceitas (NFE-API#9, S8 da ficha)', () => {
  it('com a view: devolve o que conferiu (SELECT publicado com WHERE 1 = 0)', async () => {
    const q = qOf([])
    expect(await assertVoidedRangesReadable(q)).toBe('fiscal_api.vw_invoice_number_voided — conferida')
    expect(q.query.mock.calls[0][0]).toMatch(/FROM `fiscal_api`\.vw_invoice_number_voided v WHERE 1 = 0/)
  })
  it('sem a view (migration 003 da nfe-api) ou sem o GRANT: falha ALTO — o setes-api não sobe', async () => {
    const noView = { query: jest.fn().mockRejectedValue(Object.assign(new Error("Table 'fiscal_api.vw_invoice_number_voided' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' })) }
    await expect(assertVoidedRangesReadable(noView)).rejects.toThrow(/ER_NO_SUCH_TABLE[\s\S]*NFE-API#9/)
    const denied = { query: jest.fn().mockRejectedValue(Object.assign(new Error('SELECT command denied'), { code: 'ER_TABLEACCESS_DENIED_ERROR' })) }
    await expect(assertVoidedRangesReadable(denied)).rejects.toThrow(/ER_TABLEACCESS_DENIED_ERROR/)
  })
  it('o server.ts chama a sonda no try do boot, depois da voz do fisco e antes do app.listen', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const at = (s: string) => { const i = server.indexOf(s); expect(i).toBeGreaterThan(-1); return i }
    const tryAt = at('  try {')
    const voice = at('${await assertFiscalVoiceReadable(pool)}')
    const voided = at('${await assertVoidedRangesReadable(pool)}')
    const listen = at('app.listen(')
    const catchAt = server.indexOf('} catch', voided)
    expect(server.match(/assertVoidedRangesReadable\(/g)).toHaveLength(1)
    expect(tryAt).toBeLessThan(voice)
    expect(voice).toBeLessThan(voided)
    expect(voided).toBeLessThan(listen)
    expect(listen).toBeLessThan(catchAt)
  })
})
