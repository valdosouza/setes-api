/// <reference types="jest" />
// NFE.E1.P6.T2 (S4 da ficha) — `POST /api/billing/:orderId/fiscal-number` em HTTP real (app + guardas): a guarda é a do
// `fiscal-effect` (interface do ramo contratada — quem transmite não precisa de privilégio na tela da consulta), o envelope e os
// códigos de erro. A peça `@shared/invoice-sequence-control` é a real, sobre o banco simulado dela; a porta da voz é simulada.
import request from 'supertest'
import * as fs from 'fs'
import * as path from 'path'
import { testToken } from '../test-setup/test-token'
import { accessAnswer, AccessModel } from '../test-setup/access-model'
import { SequenceFakeDb, attempt } from '../test-setup/sequence-fake-db'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFP6'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../feature-flags/flag.service', () => ({ __esModule: true, isModuleEnabled: jest.fn().mockResolvedValue(true), invalidateCache: jest.fn() }))
jest.mock('../shared/fiscal-voice', () => ({
  __esModule: true, ...jest.requireActual('../shared/fiscal-voice'), readMerchandiseVoiceOfLife: jest.fn(),
  readServiceVoiceOfLife: jest.fn(async () => []),     // a nota do 55 não tem voz de serviço
}))
jest.mock('../modules/billing/billing.interface-resolver', () => ({
  __esModule: true, resolveOrderInterface: jest.fn(async () => 'orders'),
  resolveFromBody: jest.fn(async () => 'orders'), resolveFromParam: jest.fn(async () => 'orders'),
}))

import pool from '../shared/db/connection'
import * as voicePort from '../shared/fiscal-voice'
import * as resolver from '../modules/billing/billing.interface-resolver'
import { FiscalVoiceUnavailableError } from '../shared/fiscal-voice'
import app from '../app'

const q = (pool as any).query as jest.Mock
const voice = voicePort.readMerchandiseVoiceOfLife as jest.Mock
const USER = `Bearer ${testToken({ institutionId: 1, userId: 7, role: 'user', schemaName: 'setes_setes' })}`
// usuário comum, SEM nenhuma concessão: só o ramo contratado
let model: AccessModel
let db: SequenceFakeDb

beforeEach(() => {
  jest.clearAllMocks()
  model = { profile: 'user', contracted: ['orders'], granted: {} }
  db = new SequenceFakeDb(1)
  db.invoices.set(7400, { id: 7400, number: null, serie: '1', model: '55', lifeEvent: 1 })
  db.bills.push({ orderId: 7400, parcel: 1, number: '7400/7400-1' })
  ;((pool as any).getConnection as jest.Mock).mockImplementation(async () => db.connection())
  q.mockImplementation(async (sql: string, params: any[]) => {
    const a = accessAnswer(sql, params, () => model)
    if (a) return [a, []]
    throw new Error(`SQL inesperado no pool: ${sql.slice(0, 80)}`)
  })
  voice.mockResolvedValue([])
})

const post = (id: string | number = 7400) => request(app).post(`/api/billing/${id}/fiscal-number`).set('Authorization', USER)
const authorized = () => attempt({ institutionId: 1, invoiceId: 7400, lifeEvent: 1, number: 3138, lastKind: 'A', recorded: true })

describe('POST /api/billing/:orderId/fiscal-number (NFE.E1.P6)', () => {
  it('200: o fisco autorizou — número na nota, título trocado; usuário comum, sem privilégio nenhum, só com o ramo contratado', async () => {
    voice.mockResolvedValue([authorized()])
    const res = await post()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: { orderId: 7400, invoiceNumber: '3138', situation: 'authorized', billsRenumbered: 1 } })
    expect(db.invoices.get(7400)!.number).toBe('3138')
    expect(db.bills[0].number).toBe('7400/3138-1')
    expect(resolver.resolveFromParam).toHaveBeenCalledTimes(1)
  })

  it('200 sem situação: o fisco ainda não registrou — `situation` e `invoiceNumber` nulos, nada gravado', async () => {
    voice.mockResolvedValue([attempt({ institutionId: 1, invoiceId: 7400, lifeEvent: 1, number: 3138, lastKind: 'R', recorded: false })])
    const res = await post()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: { orderId: 7400, invoiceNumber: null, situation: null, billsRenumbered: 0 } })
    expect(db.writes()).toEqual([])
  })

  it('403 INTERFACE_NOT_ALLOWED: ramo não contratado — nem abre a transação', async () => {
    model = { profile: 'user', contracted: [], granted: {} }
    const res = await post()
    expect([res.status, res.body.code]).toEqual([403, 'INTERFACE_NOT_ALLOWED'])
    expect(db.opened).toBe(0)
    expect(voice).not.toHaveBeenCalled()
  })

  it('401 sem JWT; 400 INVALID_ID com orderId inválido, antes de abrir a transação', async () => {
    expect((await request(app).post('/api/billing/7400/fiscal-number')).status).toBe(401)
    for (const bad of ['abc', '0', '-1', '1.5', '99999999999999999999']) {
      const res = await post(bad)
      expect([bad, res.status, res.body.code]).toEqual([bad, 400, 'INVALID_ID'])
    }
    expect(db.opened).toBe(0)
  })

  it('404 INVOICE_NOT_FOUND; 409 INVOICE_NUMBER_CONFLICT quando a nota já tem outro número na mesma vida', async () => {
    const missing = await post(999)
    expect([missing.status, missing.body.code]).toEqual([404, 'INVOICE_NOT_FOUND'])
    db.invoices.set(7400, { id: 7400, number: '99', serie: '1', model: '55', lifeEvent: 1 })
    voice.mockResolvedValue([authorized()])
    const conflict = await post()
    expect([conflict.status, conflict.body.code]).toEqual([409, 'INVOICE_NUMBER_CONFLICT'])
    expect(db.log[db.log.length - 1]).toBe('ROLLBACK')
  })

  it('503 FISCAL_VOICE_UNAVAILABLE com o ref do alarme — a causa não vai para o usuário e nada é gravado', async () => {
    voice.mockRejectedValue(new FiscalVoiceUnavailableError("SELECT command denied to user 'setes'", 'REFVOZ06'))
    const res = await post()
    expect([res.status, res.body.code, res.body.ref]).toEqual([503, 'FISCAL_VOICE_UNAVAILABLE', 'REFVOZ06'])
    expect(res.body.error).not.toMatch(/SELECT command denied/)
    expect(db.writes()).toEqual([])
  })
})

describe('a rota no arquivo — guarda e cerca', () => {
  const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'modules', 'billing', f), 'utf8')

  it('a guarda é a do fiscal-effect: requireInterfaceFor(resolveFromParam), sem privilégio de verbo', () => {
    expect(read('billing.routes.ts')).toMatch(
      /router\.post\('\/:orderId\/fiscal-number', requireInterfaceFor\(resolveFromParam\), controller\.fiscalNumber\)/)
  })

  it('o billing só CHAMA a peça: não cita a tabela de controle, a chave, o ambiente nem o escritor', () => {
    for (const f of ['billing.routes.ts', 'billing.controller.ts', 'billing.service.ts']) {
      const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      expect([f, /tb_invoice_sequence_control|recordSequenceLine|numberOfAccessKey|renumberInvoiceBills|setInvoiceNumberFromFisco/.test(code)])
        .toEqual([f, false])
    }
    const service = read('billing.service.ts')
    expect(service.match(/syncInvoiceSequence\(/g)).toHaveLength(1)
  })
})
