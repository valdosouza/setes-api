/// <reference types="jest" />
// NFE.E1.P6.T3 (D-NE258, D-NE301, D-NE302; S6, S7, S8, S12 da ficha; NFE.E1.P9.T3 — D-NE308 — no fim) — `GET /api/invoice-sequence-control` em HTTP real (app +
// guarda por roteador). A peça `@shared/invoice-sequence-control` é a real, sobre o banco simulado dela; a porta da voz é simulada.
import request from 'supertest'
import { testToken } from '../test-setup/test-token'
import { accessAnswer, AccessModel } from '../test-setup/access-model'
import { SequenceFakeDb, attempt, accessKeyOf } from '../test-setup/sequence-fake-db'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFP6'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../feature-flags/flag.service', () => ({ __esModule: true, isModuleEnabled: jest.fn().mockResolvedValue(true), invalidateCache: jest.fn() }))
jest.mock('../shared/fiscal-voice', () => ({
  __esModule: true, ...jest.requireActual('../shared/fiscal-voice'),
  readMerchandiseVoiceOfLife: jest.fn(), readServiceVoiceOfLife: jest.fn(async () => []),
  // NFE.E1.P8: as faixas inutilizadas aceitas (padrão: nenhuma) — sem a simulação o leitor real cairia no banco simulado
  readVoidedRangesOfAxis: jest.fn(async () => []),
}))
jest.mock('../shared/time-zone', () => ({
  __esModule: true, ...jest.requireActual('../shared/time-zone'), institutionZoneFor: jest.fn(async () => 'America/Sao_Paulo'),
}))

import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import * as voicePort from '../shared/fiscal-voice'
import { FiscalVoiceUnavailableError } from '../shared/fiscal-voice'
import { SEQUENCE_SYNC_LIMIT } from '../modules/invoice-sequence-control/invoice-sequence-control.service'
import { SEQUENCE_RANGE_MAX } from '../modules/invoice-sequence-control/invoice-sequence-control.dto'
import app from '../app'

const KEY = 'invoice-sequence-control'
const q = (pool as any).query as jest.Mock
const voice = voicePort.readMerchandiseVoiceOfLife as jest.Mock
const USER = `Bearer ${testToken({ institutionId: 1, userId: 7, role: 'user', schemaName: 'setes_setes' })}`
let model: AccessModel
let db: SequenceFakeDb
let voices: Record<string, any[]>

beforeEach(() => {
  jest.clearAllMocks()
  model = { profile: 'user', contracted: [KEY], granted: { [KEY]: ['VISUALIZAR'] } }
  db = new SequenceFakeDb(1)
  voices = {}
  ;((pool as any).getConnection as jest.Mock).mockImplementation(async () => db.connection())
  q.mockImplementation(async (sql: string, params: any[]) => {
    const a = accessAnswer(sql, params, () => model)
    if (a) return [a, []]
    return db.query(sql, params)
  })
  voice.mockImplementation(async (_q: unknown, _inst: number, invoiceId: number, lifeEvent: number) => voices[`${invoiceId}:${lifeEvent}`] ?? [])
})

const invoice55 = (id: number, number: string | null = null) => db.invoices.set(id, { id, number, serie: '1', model: '55', lifeEvent: 1 })
const tx = (o: { invoiceId: number; number: number; lastKind: string | null; recorded: boolean; environment?: 'H' | 'P'; serie?: number; cnf?: string; lastDh?: string }) =>
  attempt({ institutionId: 1, lifeEvent: 1, ...o })
const get = (query: Record<string, string | number> = {}) => request(app).get('/api/invoice-sequence-control')
  .query({ model: '55', serie: 1, environment: 'H', from: 1, to: 5, ...query }).set('Authorization', USER)
const missing = (number: number, pendingOrderId: number | null = null) =>
  ({ number, situation: 'missing', orderId: null, accessKey: null, dtRecord: null, note: null, pendingOrderId })

describe('GET /api/invoice-sequence-control — a sequência', () => {
  it('um item por número, em ordem: linha gravada com a situação pelo nome, e buraco = "missing" (nada gravado para ele)', async () => {
    invoice55(10); invoice55(11); invoice55(12)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    voices['11:1'] = [tx({ invoiceId: 11, number: 3, lastKind: 'C', recorded: true, cnf: '10000001', lastDh: '2026-12-04 02:30:00' })]
    voices['12:1'] = [tx({ invoiceId: 12, number: 5, lastKind: 'D', recorded: true, cnf: '10000002' })]
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: [
      missing(1),
      // `dtRecord` sai na hora do ESTABELECIMENTO (12:00:05 UTC = 09:00:05 em São Paulo)
      { number: 2, situation: 'authorized', orderId: 10, accessKey: accessKeyOf(1, 2), dtRecord: '2026-12-03 09:00:05', note: null, pendingOrderId: null },
      { number: 3, situation: 'cancelled', orderId: 11, accessKey: accessKeyOf(1, 3, '10000001'), dtRecord: '2026-12-03 23:30:00', note: null, pendingOrderId: null },
      missing(4),
      { number: 5, situation: 'denied', orderId: 12, accessKey: accessKeyOf(1, 5, '10000002'), dtRecord: '2026-12-03 09:00:05', note: null, pendingOrderId: null },
    ] })
    // "faltando" não é gravado: só as 3 linhas que o fisco registrou
    expect(db.lines.map(l => [l.number, l.situation]).sort()).toEqual([[2, 'A'], [3, 'C'], [5, 'D']])
  })

  it('abrir a consulta COPIA as notas ainda sem número: a linha nasce, a nota ganha o número e o título troca', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [tx({ invoiceId: 10, number: 4, lastKind: 'A', recorded: true })]
    const res = await get()
    expect(res.body.data[3]).toMatchObject({ number: 4, situation: 'authorized', orderId: 10 })
    expect(db.invoices.get(10)!.number).toBe('4')
    expect(db.bills[0].number).toBe('10/4-1')
  })

  it('a linha autorizada cuja nota foi CANCELADA no fisco depois da cópia volta como cancelada (releitura ao abrir)', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    expect((await get()).body.data[1].situation).toBe('authorized')
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'C', recorded: true, lastDh: '2026-12-05 15:00:00' })]
    const res = await get()
    expect(res.body.data[1]).toMatchObject({ number: 2, situation: 'cancelled', orderId: 10, dtRecord: '2026-12-05 12:00:00' })
    expect(db.invoices.get(10)!.number).toBe('2')
  })

  it('a conferência vem ANTES da leitura: releitura das autorizadas → lista das notas sem número → cópia → leitura da sequência', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    await get()
    const at = (re: RegExp) => db.log.findIndex(t => re.test(t))
    const recheck = at(/^SELECT number, tb_invoice_id AS invoiceId, life_event AS lifeEvent FROM `setes_setes`\.tb_invoice_sequence_control .* situation = 'A'/)
    const list = at(/^SELECT id FROM `setes_setes`\.tb_invoice .* number IS NULL/)
    const copy = at(/^INSERT INTO `setes_setes`\.tb_invoice_sequence_control/)
    const read = at(/tb_invoice_sequence_control WHERE .* number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/)
    expect(recheck).toBeGreaterThanOrEqual(0)
    expect([recheck < list, list < copy, copy < read]).toEqual([true, true, true])
    expect(read).toBe(db.log.length - 1)                       // a leitura é o ÚLTIMO comando
    // a transação da nota e a da cópia das inutilizadas (NFE.E1.P8; a releitura sem cancelamento não abre nenhuma)
    expect([db.opened, db.released]).toEqual([2, 2])
  })

  it('as notas sem número: só as vivas do modelo numerado na transmissão, das mais novas para as mais velhas, no máximo 200', async () => {
    expect(SEQUENCE_SYNC_LIMIT).toBe(200)
    invoice55(10); invoice55(12); invoice55(11, '77')
    db.invoices.set(13, { id: 13, number: null, serie: '1', model: 'SE', lifeEvent: 1 })
    db.invoices.set(14, { id: 14, number: null, serie: '1', model: '55', lifeEvent: 1, deleted: true })
    await get()
    const call = q.mock.calls.find(c => /number IS NULL/.test(String(c[0])))!
    expect(String(call[0]).replace(/\s+/g, ' ')).toMatch(/terminal = 0 AND deleted = 'N' AND number IS NULL AND model IN \(\?\) ORDER BY id DESC LIMIT \?$/)
    expect(call[1]).toEqual([1, '55', 200])
    expect(voice.mock.calls.map(c => c[2])).toEqual([12, 10])
  })

  it('S8: o número que FALTA e tem nota usando (rejeitada, sem resposta) sai "missing" com o pedido ao lado — e nada é gravado', async () => {
    invoice55(10); invoice55(11); invoice55(12); invoice55(13)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'R', recorded: false })]
    voices['11:1'] = [tx({ invoiceId: 11, number: 4, lastKind: 'F', recorded: false, cnf: '10000003' })]
    voices['12:1'] = [tx({ invoiceId: 12, number: 3, lastKind: 'R', recorded: false, environment: 'P', cnf: '10000004' })]   // outro ambiente
    voices['13:1'] = [tx({ invoiceId: 13, number: 5, lastKind: 'R', recorded: false, serie: 2, cnf: '10000005' })]           // outra série
    const res = await get()
    expect(res.body.data).toEqual([missing(1), missing(2, 10), missing(3), missing(4, 11), missing(5)])
    expect(db.writes()).toEqual([])
    expect(db.lines).toEqual([])
  })

  it('dois pedidos usando o mesmo número sem registro: fica o da nota mais nova', async () => {
    invoice55(10); invoice55(20)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'R', recorded: false })]
    voices['20:1'] = [tx({ invoiceId: 20, number: 2, lastKind: 'R', recorded: false, cnf: '10000006' })]
    expect((await get()).body.data[1]).toEqual(missing(2, 20))
  })

  it('homologação e produção não se misturam: o mesmo número em outro ambiente não aparece', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true, environment: 'P' })]
    expect((await get()).body.data[1]).toEqual(missing(2))
    expect((await get({ environment: 'P' })).body.data[1]).toMatchObject({ number: 2, situation: 'authorized', orderId: 10 })
  })
})

describe('GET /api/invoice-sequence-control — inutilizada (NFE.E1.P8)', () => {
  it('a linha I sai "voided", sem pedido e sem chave, e a releitura das autorizadas não a toca', async () => {
    db.lines.push({
      institutionId: 1, model: '55', serie: 1, environment: 'H', number: 3, situation: 'I', invoiceId: null, terminal: null,
      lifeEvent: null, accessKey: null, dtRecord: '2026-12-03 12:00:05', note: 'falha de numeração',
    })
    const res = await get()
    expect(res.body.data[2]).toEqual({
      number: 3, situation: 'voided', orderId: null, accessKey: null, dtRecord: '2026-12-03 09:00:05', note: 'falha de numeração', pendingOrderId: null,
    })
    expect(voice).not.toHaveBeenCalled()
    expect(db.writes()).toEqual([])
  })

  const voidedRanges = voicePort.readVoidedRangesOfAxis as jest.Mock
  const accepted = (from: number, to = from, over: Record<string, unknown> = {}) => ({
    institutionId: 1, id: 98, model: '55', serie: 1, numberFrom: from, numberTo: to, environment: 'H',
    dhRecbto: '2026-11-30 14:02:11', protocol: '141260000753839', ...over,
  })

  it('D-NE309: abrir a consulta COPIA a faixa aceita do intervalo — o número sai "voided" com o protocolo, sem pedido ao lado', async () => {
    voidedRanges.mockResolvedValueOnce([accepted(4)])
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data[3]).toEqual({
      number: 4, situation: 'voided', orderId: null, accessKey: null, dtRecord: '2026-11-30 11:02:11',
      note: 'Protocolo Inutilização: 141260000753839', pendingOrderId: null,
    })
    expect(voidedRanges).toHaveBeenCalledWith(expect.anything(), { institutionId: 1, model: '55', serie: 1, environment: 'H' })
    expect(db.lines.map(l => [l.number, l.situation, l.invoiceId])).toEqual([[4, 'I', null]])
  })

  it('S10: a cópia das inutilizadas roda DEPOIS das notas e ANTES da leitura, numa transação própria; a nota ganha a disputa e a faixa vira alarme', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 4, lastKind: 'A', recorded: true })]
    voidedRanges.mockResolvedValueOnce([accepted(3, 4)])
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data.slice(2, 4).map((i: any) => [i.number, i.situation, i.orderId])).toEqual([[3, 'voided', null], [4, 'authorized', 10]])
    const order = db.log.filter(t => /^(BEGIN|COMMIT)$/.test(t) || /^INSERT INTO/.test(t) || /number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/.test(t))
      .map(t => /^INSERT/.test(t) ? 'INSERT' : /BETWEEN/.test(t) ? 'READ' : t)
    // nota (BEGIN, INSERT, COMMIT), depois a das inutilizadas (BEGIN, READ do intervalo, INSERT do 3, COMMIT), e só então a leitura da tela
    expect(order).toEqual(['BEGIN', 'INSERT', 'COMMIT', 'BEGIN', 'READ', 'INSERT', 'COMMIT', 'READ'])
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/faixa inutilizada aceita já tem linha de nota/), expect.objectContaining({ number: 4, situation: 'A' }))
  })

  it('banco fiscal ILEGÍVEL na leitura das faixas → 503 FISCAL_VOICE_UNAVAILABLE; a lista não sai e nada da faixa é gravado', async () => {
    voidedRanges.mockRejectedValueOnce(new FiscalVoiceUnavailableError('SELECT command denied', 'REFVOZ10'))
    const res = await get()
    expect([res.status, res.body.code, res.body.ref]).toEqual([503, 'FISCAL_VOICE_UNAVAILABLE', 'REFVOZ10'])
    expect(db.writes()).toEqual([])
  })
})

describe('GET /api/invoice-sequence-control — falha fechada e exceções por nota', () => {
  /** A conexão cuja trava da nota falha `times` vezes com o erro dado (contenção do banco). */
  const failingLock = (err: object, times: number) => {
    let left = times
    ;((pool as any).getConnection as jest.Mock).mockImplementation(async () => {
      const conn = db.connection()
      const query = conn.query
      conn.query = (async (sql: string, params?: any[]) => {
        if (left > 0 && /tb_invoice[^_][^]*FOR UPDATE/.test(sql)) { left--; throw Object.assign(new Error('contenção'), err) }
        return query(sql, params)
      }) as any
      return conn
    })
  }

  it('nota da conferência TRAVADA além da espera (1205) → 409 RESOURCE_BUSY; a lista não sai sem conferir', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    failingLock({ code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 }, 99)
    const res = await get()
    expect([res.status, res.body.code]).toEqual([409, 'RESOURCE_BUSY'])
    expect(res.body.data).toBeUndefined()
    expect(db.opened).toBe(db.released)
  })

  it('deadlock na cópia de uma nota reexecuta do zero e a consulta responde', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    failingLock({ code: 'ER_LOCK_DEADLOCK', errno: 1213 }, 1)
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data[1]).toMatchObject({ number: 2, situation: 'authorized', orderId: 10 })
    expect(db.log.filter(t => t === 'ROLLBACK')).toHaveLength(1)
    expect(db.opened).toBe(db.released)
  })

  it('S12: banco fiscal ILEGÍVEL → 503 FISCAL_VOICE_UNAVAILABLE com o ref; a lista NÃO sai sem conferir', async () => {
    invoice55(10)
    voice.mockRejectedValue(new FiscalVoiceUnavailableError("SELECT command denied to user 'setes'", 'REFVOZ07'))
    const res = await get()
    expect([res.status, res.body.code, res.body.ref]).toEqual([503, 'FISCAL_VOICE_UNAVAILABLE', 'REFVOZ07'])
    expect(res.body.data).toBeUndefined()
    expect(res.body.error).not.toMatch(/SELECT command denied/)
    expect(db.log.some(t => /number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/.test(t))).toBe(false)
    expect([db.opened, db.released]).toEqual([1, 1])
  })

  it('503 também quando a voz falha na RELEITURA de uma linha autorizada', async () => {
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    await get()
    voice.mockRejectedValue(new FiscalVoiceUnavailableError('fora', 'REFVOZ08'))
    const res = await get()
    expect([res.status, res.body.code]).toEqual([503, 'FISCAL_VOICE_UNAVAILABLE'])
  })

  it('a nota que sumiu entre a lista e a trava (404) é pulada; a consulta responde', async () => {
    db.ghostIds = [99]
    invoice55(10)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true })]
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data[1]).toMatchObject({ situation: 'authorized', orderId: 10 })
  })

  it('a nota cujo número já é de OUTRO documento (409) é pulada com erro no log; a tela mostra o documento que a linha guarda', async () => {
    invoice55(10); invoice55(11)
    voices['10:1'] = [tx({ invoiceId: 10, number: 2, lastKind: 'A', recorded: true, cnf: '10000018' })]
    await get()
    voices['11:1'] = [tx({ invoiceId: 11, number: 2, lastKind: 'A', recorded: true, cnf: '10000019' })]
    const res = await get()
    expect(res.status).toBe(200)
    expect(res.body.data[1]).toMatchObject({ number: 2, situation: 'authorized', orderId: 10, accessKey: accessKeyOf(1, 2, '10000018') })
    expect(db.invoices.get(11)!.number).toBeNull()
    expect((logger.error as jest.Mock).mock.calls.map(c => [c[0], c[1].orderId])).toEqual([
      ['Controle de sequência de notas: número em conflito na conferência da consulta', 11],
    ])
  })

  it('erro técnico numa nota (não é 404 nem conflito) sobe: 500 com ref, nunca lista parcial', async () => {
    invoice55(10)
    voice.mockRejectedValue(new Error('falha técnica inesperada'))
    const res = await get()
    expect([res.status, res.body.code, res.body.ref]).toEqual([500, 'INTERNAL', 'REFP6'])
  })
})

describe('GET /api/invoice-sequence-control — validações (S7) e guarda', () => {
  it.each([
    [{ model: '65' }, 'model'], [{ model: 'SE' }, 'model'], [{ model: '' }, 'model'],
    [{ serie: '1000' }, 'serie'], [{ serie: '-1' }, 'serie'], [{ serie: 'A' }, 'serie'], [{ serie: '1.5' }, 'serie'],
    [{ environment: 'X' }, 'environment'], [{ environment: 'h' }, 'environment'],
    [{ from: '0' }, 'from'], [{ from: 'abc' }, 'from'], [{ from: '1000000000' }, 'from'],
    [{ to: '0' }, 'to'], [{ to: '1e3' }, 'to'],
    [{ from: '6', to: '5' }, 'to'],
    [{ from: '1', to: String(SEQUENCE_RANGE_MAX + 1) }, 'to'],
  ])('%j → 400 VALIDATION_FAILED no campo %s, antes de qualquer leitura', async (query, field) => {
    const res = await get(query as any)
    expect([res.status, res.body.code, res.body.fields.map((f: any) => f.field)]).toEqual([400, 'VALIDATION_FAILED', [field]])
    expect(db.log).toEqual([])
    expect(voice).not.toHaveBeenCalled()
  })

  it('parâmetro ausente → 400 com o campo; todos são obrigatórios', async () => {
    const res = await request(app).get('/api/invoice-sequence-control').set('Authorization', USER)
    expect(res.status).toBe(400)
    expect(res.body.fields.map((f: any) => f.field).sort()).toEqual(['environment', 'from', 'model', 'serie', 'to'])
  })

  it('o limite é de 1.000 números: exatamente 1.000 passa (e devolve 1.000 itens)', async () => {
    expect(SEQUENCE_RANGE_MAX).toBe(1000)
    const res = await get({ from: 3001, to: 4000 })
    expect([res.status, res.body.data.length, res.body.data[0].number, res.body.data[999].number]).toEqual([200, 1000, 3001, 4000])
  })

  it('série 0 e o maior número são aceitos', async () => {
    expect((await get({ serie: 0 })).status).toBe(200)
    expect((await get({ from: 999999999, to: 999999999 })).body.data).toEqual([missing(999999999)])
  })

  it('guarda por roteador: sem JWT 401; interface não contratada 403 INTERFACE_NOT_ALLOWED; sem VISUALIZAR 403 PRIVILEGE_REQUIRED — nada é lido', async () => {
    expect((await request(app).get('/api/invoice-sequence-control?model=55&serie=1&environment=H&from=1&to=5')).status).toBe(401)
    model = { profile: 'user', contracted: [], granted: { [KEY]: ['VISUALIZAR'] } }
    const noContract = await get()
    expect([noContract.status, noContract.body.code]).toEqual([403, 'INTERFACE_NOT_ALLOWED'])
    model = { profile: 'user', contracted: [KEY], granted: {} }
    const noPrivilege = await get()
    expect([noPrivilege.status, noPrivilege.body.code]).toEqual([403, 'PRIVILEGE_REQUIRED'])
    expect(db.log).toEqual([])
  })

  it('a tela só lê: POST, PUT e DELETE não existem (a guarda nega o verbo sem par; com o par, não há rota)', async () => {
    for (const method of ['post', 'put', 'delete'] as const) {
      const res = await (request(app) as any)[method]('/api/invoice-sequence-control').set('Authorization', USER)
      expect([method, res.status, res.body.code]).toEqual([method, 403, 'PRIVILEGE_REQUIRED'])
    }
    model = { profile: 'admin', contracted: [KEY], granted: {} }
    const admin = `Bearer ${testToken({ institutionId: 1, userId: 7, role: 'admin', schemaName: 'setes_setes' })}`
    for (const method of ['post', 'put', 'delete'] as const) {
      const res = await (request(app) as any)[method]('/api/invoice-sequence-control').set('Authorization', admin)
      expect([method, res.status]).toEqual([method, 404])
    }
    expect(db.log).toEqual([])
  })
})

// NFE.E1.P9.T3 (D-NE308; S4, S5 e S6 da ficha) — a consulta confere também as notas CANCELADAS só no ERP cujo pedido está vivo e
// aberto: o fato registrado ganha a linha; o número recusado ou sem resposta sai "missing" com o pedido ao lado, sem gravar.
describe('GET /api/invoice-sequence-control — notas canceladas só no ERP com o pedido aberto (NFE.E1.P9)', () => {
  /** A nota 55 cancelada só no ERP (excluída, sem número) e o pedido dela (`null` = sem pedido). */
  const cancelled55 = (id: number, order: { status: string; deleted?: boolean } | null = { status: 'A' }) => {
    db.invoices.set(id, { id, number: null, serie: '1', model: '55', lifeEvent: 1, deleted: true })
    if (order) db.orders.set(id, order)
  }
  const getP = (from: number, to = from) => get({ environment: 'P', from, to })
  const voiceReadFor = (invoiceId: number) => voice.mock.calls.filter(c => c[2] === invoiceId).map(c => c[3])

  it('SEQ-026: uma nunca transmitida e outra só recusada (225), pedidos abertos → nenhuma linha; o número recusado sai "missing" com o pedido ao lado', async () => {
    cancelled55(10); cancelled55(11)
    voices['11:1'] = [tx({ invoiceId: 11, number: 104, lastKind: 'R', recorded: false, environment: 'P', cnf: '10000905' })]
    const res = await getP(104)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual([missing(104, 11)])
    expect(db.writes()).toEqual([])
    expect(db.lines).toEqual([])
    expect(db.invoices.get(11)!.number).toBeNull()
    expect([db.opened, db.released]).toEqual([3, 3])          // uma transação por nota cancelada da lista e a das inutilizadas (NFE.E1.P8)
  })

  it('a lista das canceladas: só pedido VIVO e ABERTO, das mais novas para as mais velhas, até 200 — pelo pool, depois das vivas e antes da leitura', async () => {
    cancelled55(10); cancelled55(13)
    cancelled55(11, { status: 'A', deleted: true })             // pedido excluído
    cancelled55(12, null)                                       // sem pedido
    cancelled55(14, { status: 'F' })                            // pedido que não está aberto
    db.invoices.set(15, { id: 15, number: null, serie: '1', model: 'SE', lifeEvent: 1, deleted: true }); db.orders.set(15, { status: 'A' })
    await getP(104)
    const call = q.mock.calls.find(c => /i\.deleted = 'S'/.test(String(c[0])))!
    expect(String(call[0]).replace(/\s+/g, ' ')).toMatch(
      /AND i\.deleted = 'S' AND i\.number IS NULL AND i\.model IN \(\?\) AND EXISTS \(SELECT 1 FROM `setes_setes`\.tb_order o WHERE o\.id = i\.id AND .* AND o\.status = 'A' AND o\.deleted = 'N'\) ORDER BY i\.id DESC LIMIT \?$/)
    expect(call[1]).toEqual([1, '55', 200])
    expect(voice.mock.calls.map(c => c[2])).toEqual([13, 10])
    const at = (re: RegExp) => db.log.findIndex(t => re.test(t))
    const live = at(/^SELECT id FROM `setes_setes`\.tb_invoice .* number IS NULL/)
    const cancelled = at(/^SELECT i\.id FROM `setes_setes`\.tb_invoice i /)
    const read = at(/tb_invoice_sequence_control WHERE .* number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/)
    expect([live < cancelled, cancelled < read, read === db.log.length - 1]).toEqual([true, true, true])
  })

  it('pedido refaturado (a nota viva de novo, sem tentativa na vida nova) ou excluído: o número fica faltando sem pedido ao lado', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 3 })   // refaturada: vida nova (E = 3) ainda sem tentativa
    db.orders.set(10, { status: 'A' })
    voices['10:1'] = [tx({ invoiceId: 10, number: 104, lastKind: 'R', recorded: false, environment: 'P', cnf: '10000905' })]
    cancelled55(11, { status: 'A', deleted: true })
    voices['11:1'] = [tx({ invoiceId: 11, number: 105, lastKind: 'R', recorded: false, environment: 'P', cnf: '10000906' })]
    const res = await getP(104, 105)
    expect(res.body.data).toEqual([missing(104), missing(105)])
    expect(voiceReadFor(10)).toEqual([3])                       // só a vida nova, pela cópia da nota viva
    expect(voiceReadFor(11)).toEqual([])
    expect(db.writes()).toEqual([])
  })

  it('nota refaturada ENTRE a lista e a trava: sob a trava ela está viva — nada lido nem gravado para ela', async () => {
    cancelled55(11)
    voices['11:1'] = [tx({ invoiceId: 11, number: 104, lastKind: 'A', recorded: true, environment: 'P', cnf: '10000905' })]
    const base = q.getMockImplementation()!
    q.mockImplementation(async (sql: string, params: any[]) => {
      const out = await base(sql, params)
      if (/i\.deleted = 'S'/.test(sql)) Object.assign(db.invoices.get(11)!, { deleted: false, lifeEvent: 3 })   // o refaturamento ganhou a corrida
      return out
    })
    const res = await getP(104)
    expect(res.body.data).toEqual([missing(104)])
    expect(voiceReadFor(11)).toEqual([])
    expect(db.writes()).toEqual([])
    expect(db.log.filter(t => /^SELECT id, deleted FROM `setes_setes`\.tb_invoice WHERE id = \?/.test(t))).toHaveLength(1)   // travou e viu viva
    expect(db.opened).toBe(db.released)
  })

  it('a nota VIVA tem a vez: o número que ela usa não troca de pedido pela cancelada (mesmo mais nova)', async () => {
    invoice55(12)
    voices['12:1'] = [tx({ invoiceId: 12, number: 104, lastKind: 'F', recorded: false, environment: 'P', cnf: '10000905' })]
    cancelled55(13)
    voices['13:1'] = [tx({ invoiceId: 13, number: 104, lastKind: 'R', recorded: false, environment: 'P', cnf: '10000906' })]
    expect((await getP(104)).body.data).toEqual([missing(104, 12)])
  })

  it('S6: vida antiga registrada sem linha (cancelada no ERP antes do passo) ganha a linha na consulta; a nota segue sem número', async () => {
    cancelled55(11)
    db.bills.push({ orderId: 11, parcel: 1, number: '11/11-1', deleted: true })
    voices['11:1'] = [tx({ invoiceId: 11, number: 104, lastKind: 'A', recorded: true, environment: 'P', cnf: '10000905' })]
    const res = await getP(104)
    expect(res.body.data).toEqual([{
      number: 104, situation: 'authorized', orderId: 11, accessKey: accessKeyOf(1, 104, '10000905'), dtRecord: '2026-12-03 09:00:05', note: null, pendingOrderId: null,
    }])
    expect(db.invoices.get(11)!.number).toBeNull()
    expect(db.bills[0].number).toBe('11/11-1')
    await getP(104)                                             // a próxima consulta confere de novo (S5) e não duplica
    expect(db.lines.map(l => [l.number, l.situation, l.invoiceId])).toEqual([[104, 'A', 11]])
  })

  it('409 de nota cancelada (o número já é de OUTRO documento) vai ao log e a consulta segue', async () => {
    invoice55(12)
    voices['12:1'] = [tx({ invoiceId: 12, number: 104, lastKind: 'A', recorded: true, environment: 'P', cnf: '10000018' })]
    cancelled55(11)
    voices['11:1'] = [tx({ invoiceId: 11, number: 104, lastKind: 'A', recorded: true, environment: 'P', cnf: '10000019' })]
    const res = await getP(104)
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toMatchObject({ number: 104, situation: 'authorized', orderId: 12, accessKey: accessKeyOf(1, 104, '10000018') })
    expect((logger.error as jest.Mock).mock.calls.map(c => [c[0], c[1].orderId])).toEqual([
      ['Controle de sequência de notas: número em conflito na conferência da consulta (nota cancelada)', 11],
    ])
    expect(db.opened).toBe(db.released)
  })

  it('S12 do P6: banco fiscal ILEGÍVEL na nota cancelada → 503; a lista NÃO sai sem conferir', async () => {
    cancelled55(11)
    voice.mockRejectedValue(new FiscalVoiceUnavailableError('fora', 'REFVOZ09'))
    const res = await getP(104)
    expect([res.status, res.body.code, res.body.ref]).toEqual([503, 'FISCAL_VOICE_UNAVAILABLE', 'REFVOZ09'])
    expect(res.body.data).toBeUndefined()
    expect(db.log.some(t => /number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/.test(t))).toBe(false)
    expect([db.opened, db.released]).toEqual([1, 1])
  })
})
