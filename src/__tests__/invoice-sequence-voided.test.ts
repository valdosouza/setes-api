/// <reference types="jest" />
// setes-api:NFE.E1.P8.T1 (D-NE300, D-NE301, D-NE305, D-NE309; NFE-API#6) — a inutilizada que o fisco ACEITOU vira linha `I` da
// tabela de controle de sequência, ao abrir a consulta, para os números do intervalo consultado. Banco simulado
// (src/test-setup/sequence-fake-db.ts); as faixas aceitas entram pela porta `@shared/fiscal-voice`, simulada. Casos do vetor do Vault
// `fiscal-api/VETORES_TESTE/nfe-controle-sequencia.json` (SEQ-030 a SEQ-040, versão 3), montados aqui.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() } }))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/fiscal-voice', () => ({
  __esModule: true,
  readServiceVoiceOfLife: jest.fn(async () => []),
  readMerchandiseVoiceOfLife: jest.fn(),
  readServiceVoicesOfLives: jest.fn(async () => []),
  readVoidedRangesOfAxis: jest.fn(),
}))

import logger from '../shared/logger/logger'
import { readVoidedRangesOfAxis, readMerchandiseVoiceOfLife } from '../shared/fiscal-voice'
import { syncVoidedNumbers, voidedNoteOf, syncInvoiceSequence, readSequence } from '../shared/invoice-sequence-control'
import { SequenceFakeDb, attempt, accessKeyOf } from '../test-setup/sequence-fake-db'
import { HttpError } from '../shared/errors/http-error'

const S = 'setes_teste'
const INST = 7
const readRanges = readVoidedRangesOfAxis as jest.Mock
const logError = (logger as any).error as jest.Mock
/** As faixas aceitas que a leitura publica, por eixo: `ranges['H:1']`. */
let ranges: Record<string, any[]>
let db: SequenceFakeDb

const PROT = '141260000753839'
/** Uma faixa como a porta a devolve (o `VoidedRange` do núcleo). */
const range = (o: { from: number; to?: number; id?: number; dh?: string | null; protocol?: string | null; environment?: 'H' | 'P'; serie?: number }) => ({
  institutionId: INST, id: o.id ?? 98, model: '55', serie: o.serie ?? 1, numberFrom: o.from, numberTo: o.to ?? o.from,
  environment: o.environment ?? 'H', dhRecbto: o.dh === undefined ? '2026-11-30 14:02:11' : o.dh, protocol: o.protocol === undefined ? PROT : o.protocol,
})
const axis = (environment: 'H' | 'P' = 'H', serie = 1) => ({ institutionId: INST, model: '55', serie, environment })
const sync = (from: number, to: number, ax = axis()) => syncVoidedNumbers(db.connection() as any, S, ax, from, to)
const voidedLine = (number: number, over: Record<string, unknown> = {}) => ({
  institutionId: INST, model: '55', serie: 1, environment: 'H', number, situation: 'I', invoiceId: null, terminal: null,
  lifeEvent: null, accessKey: null, dtRecord: '2026-11-30 14:02:11', note: `Protocolo Inutilização: ${PROT}`, ...over,
})

beforeEach(() => {
  db = new SequenceFakeDb(INST)
  ranges = {}
  readRanges.mockReset()
  readRanges.mockImplementation(async (_q: unknown, ax: any) => ranges[`${ax.environment}:${ax.serie}`] ?? [])
  logError.mockClear()
})

describe('NFE.E1.P8.T1 — a inutilizada aceita vira linha I (vetor nfe-controle-sequencia.json, versão 3)', () => {
  it('SEQ-030 — faixa 70 a 70, resposta 102: 1 linha I sem nota, sem chave e sem terminal; data e protocolo da resposta', async () => {
    ranges['H:1'] = [range({ from: 70 })]
    expect(await sync(1, 100)).toEqual({ written: [70], conflicts: [] })
    expect(db.lines).toEqual([voidedLine(70)])
  })

  it('SEQ-031 — 563 com protocolo e data nula (NFE-API#6): linha I sem data, com o protocolo do pedido anterior', async () => {
    ranges['H:1'] = [range({ from: 71, dh: null })]
    await sync(1, 100)
    expect(db.lines).toEqual([voidedLine(71, { dtRecord: null })])
  })

  it('SEQ-032 — 563 sem protocolo e sem data: linha I sem data, observação com o pedido de inutilização (S3)', async () => {
    ranges['H:1'] = [range({ from: 72, id: 120, dh: null, protocol: null })]
    await sync(1, 100)
    expect(db.lines).toEqual([voidedLine(72, { dtRecord: null, note: 'Inutilização sem protocolo — pedido 120' })])
    expect(voidedNoteOf({ id: 120, protocol: null })).toBe('Inutilização sem protocolo — pedido 120')
    expect(voidedNoteOf({ id: 98, protocol: '12345678901234567' })).toBe('Protocolo Inutilização: 12345678901234567')
  })

  it('SEQ-033 e SEQ-034 — pedida sem resposta ou rejeitada (não chega na leitura): nenhuma linha, nenhuma escrita; a consulta mostra faltando', async () => {
    ranges['H:1'] = []
    expect(await sync(1, 100)).toEqual({ written: [], conflicts: [] })
    expect(db.writes()).toEqual([])
    expect((await readSequence(db.pool() as any, S, axis(), 33, 33))[0]).toEqual({ number: 33, line: null })
  })

  it('SEQ-035 — faixa 80 a 84: 5 linhas I, mesma data', async () => {
    ranges['H:1'] = [range({ from: 80, to: 84 })]
    expect((await sync(1, 100)).written).toEqual([80, 81, 82, 83, 84])
    expect(db.lines.map(l => [l.number, l.situation, l.dtRecord])).toEqual([80, 81, 82, 83, 84].map(n => [n, 'I', '2026-11-30 14:02:11']))
  })

  it('só os números do intervalo consultado ganham linha (D-NE309): faixa 80 a 84, consulta de 82 a 90', async () => {
    ranges['H:1'] = [range({ from: 80, to: 84 })]
    expect((await sync(82, 90)).written).toEqual([82, 83, 84])
    expect(db.lines.map(l => l.number)).toEqual([82, 83, 84])
  })

  it('SEQ-036 — a faixa aceita só em H: linhas em H, nenhuma em P (o eixo vai inteiro à porta)', async () => {
    ranges['H:1'] = [range({ from: 50 })]
    await sync(1, 100, axis('P'))
    expect(db.lines).toEqual([])
    await sync(1, 100, axis('H'))
    expect(db.lines.map(l => [l.environment, l.number])).toEqual([['H', 50]])
    expect(readRanges.mock.calls.map(c => c[1])).toEqual([axis('P'), axis('H')])
  })

  it('SEQ-037 — a mesma leitura copiada duas vezes: uma linha por número; a segunda cópia só lê', async () => {
    ranges['H:1'] = [range({ from: 80, to: 82 })]
    await sync(1, 100)
    const writes = db.writes().length
    expect(await sync(1, 100)).toEqual({ written: [], conflicts: [] })
    expect(db.writes()).toHaveLength(writes)
    expect(db.lines).toHaveLength(3)
  })

  it('SEQ-038 — faixa 90 a 92 com o 91 já autorizado: 90 e 92 viram I, o 91 segue A e volta como conflito alarmado uma vez (S4)', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 1 })
    ;(readMerchandiseVoiceOfLife as jest.Mock).mockResolvedValue([attempt({ invoiceId: 10, lifeEvent: 1, number: 91, lastKind: 'A', recorded: true })])
    await syncInvoiceSequence(db.connection() as any, S, INST, 10)
    ranges['H:1'] = [range({ from: 90, to: 92, id: 99 })]
    const out = await sync(1, 100)
    expect(out).toEqual({ written: [90, 92], conflicts: [{ number: 91, situation: 'A', voidRequestId: 99 }] })
    expect(db.lines.map(l => [l.number, l.situation, l.invoiceId])).toEqual([[91, 'A', 10], [90, 'I', null], [92, 'I', null]])
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith(expect.stringMatching(/já tem linha de nota/), expect.objectContaining({ number: 91, situation: 'A', voidRequestId: 99, schema: S }))
  })

  it('S4 — linha C ou D também fica como está e vira conflito; nada é sobrescrito', async () => {
    db.lines.push(
      { ...voidedLine(60), situation: 'C', invoiceId: 11, terminal: 0, lifeEvent: 1, accessKey: accessKeyOf(1, 60), note: null },
      { ...voidedLine(61), situation: 'D', invoiceId: 12, terminal: 0, lifeEvent: 1, accessKey: accessKeyOf(1, 61), note: null },
    )
    ranges['H:1'] = [range({ from: 60, to: 61 })]
    const out = await sync(1, 100)
    expect(out.conflicts.map(c => [c.number, c.situation])).toEqual([[60, 'C'], [61, 'D']])
    expect(db.writes()).toEqual([])
    expect(db.lines.map(l => l.situation)).toEqual(['C', 'D'])
  })

  it('S9 — nota autorizada sobre número com linha I: a cópia por nota segue respondendo 409 INVOICE_NUMBER_CONFLICT', async () => {
    ranges['H:1'] = [range({ from: 95 })]
    await sync(1, 100)
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 1 })
    ;(readMerchandiseVoiceOfLife as jest.Mock).mockResolvedValue([attempt({ invoiceId: 10, lifeEvent: 1, number: 95, lastKind: 'A', recorded: true })])
    const err = await syncInvoiceSequence(db.connection() as any, S, INST, 10).catch(e => e)
    expect(err).toBeInstanceOf(HttpError)
    expect(err.code).toBe('INVOICE_NUMBER_CONFLICT')
    expect(db.lines.find(l => l.number === 95)!.situation).toBe('I')
  })

  it('SEQ-039 — séries 1 e 2, faixa aceita só na série 1: linhas só na série 1', async () => {
    ranges['H:1'] = [range({ from: 40 })]
    await sync(1, 100, axis('H', 2))
    await sync(1, 100, axis('H', 1))
    expect(db.lines.map(l => [l.serie, l.number])).toEqual([[1, 40]])
  })

  it('SEQ-040 — linha I gravada e a faixa some da leitura: a linha não sai nem muda', async () => {
    ranges['H:1'] = [range({ from: 70 })]
    await sync(1, 100)
    ranges['H:1'] = []
    const writes = db.writes().length
    await sync(1, 100)
    expect(db.writes()).toHaveLength(writes)
    expect(db.lines).toEqual([voidedLine(70)])
  })

  it('a corrida: o escritor devolve linha de nota (gravada entre a leitura e o INSERT) — vira conflito, não lança', async () => {
    ranges['H:1'] = [range({ from: 77 })]
    const conn = db.connection() as any
    const query = conn.query
    let raced = false
    conn.query = async (sql: string, params?: any[]) => {
      if (!raced && /^INSERT INTO/.test(sql.trim())) {
        raced = true
        db.lines.push({ ...voidedLine(77), situation: 'A', invoiceId: 10, terminal: 0, lifeEvent: 1, accessKey: accessKeyOf(1, 77), note: null })
      }
      return query(sql, params)
    }
    const out = await syncVoidedNumbers(conn, S, axis(), 1, 100)
    expect(out).toEqual({ written: [], conflicts: [{ number: 77, situation: 'A', voidRequestId: 98 }] })
    expect(db.lines.map(l => l.situation)).toEqual(['A'])
  })

  it('intervalo inválido falha antes da leitura; a porta ilegível (503) sobe crua, antes de qualquer escrita', async () => {
    await expect(sync(0, 10)).rejects.toThrow(/intervalo inválido/)
    await expect(sync(10, 9)).rejects.toThrow(/intervalo inválido/)
    expect(readRanges).not.toHaveBeenCalled()
    const unavailable = Object.assign(new HttpError(503, 'indisponível'), { code: 'FISCAL_VOICE_UNAVAILABLE' })
    readRanges.mockRejectedValueOnce(unavailable)
    await expect(sync(1, 10)).rejects.toBe(unavailable)
    expect(db.writes()).toEqual([])
  })
})
