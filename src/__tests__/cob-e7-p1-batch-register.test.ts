/// <reference types="jest" />
// COB.E7.P1.T3, T4 e T9 (PM-62; Q-DW2 "Criar o lote", Valdo 2026-12-30): registrar no banco os boletos escolhidos.
//
// Entram pela rota, com `registerBankSlip`, a peça do canal e o adaptador do Inter verdadeiros, sobre o banco de dados
// dublado e o banco Inter dublado no transporte. Nenhum teste lê o cofre: certificado, chave e segredo são falsos.
import request from 'supertest'
import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { HttpError } from '../shared/errors/http-error'
import { settleBatchTx } from '../shared/financial-settlement/settlement-batch'
import { bankSlipsApp } from '../test-setup/bank-slips-app'
import { BankSlipBatchDb } from '../test-setup/bank-slip-batch-db'
import { FakeInterBank } from '../test-setup/fake-inter-bank'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REF1'), recordCrash: jest.fn(async () => {}),
}))
jest.mock('../shared/secret-store', () => ({
  __esModule: true, ...jest.requireActual('../shared/secret-store'),
  hasSecret: jest.fn(() => true), readSecret: jest.fn(() => Buffer.from('segredo-falso')),
  certificateInfo: jest.fn(() => ({ expired: false, notAfter: '2099-01-01T00:00:00.000Z' })),
}))
// a baixa financeira tem os testes dela: aqui importa só se a nossa regra a aceitou ou recusou
jest.mock('../shared/financial-settlement/settlement-batch', () => ({
  __esModule: true, ...jest.requireActual('../shared/financial-settlement/settlement-batch'), settleBatchTx: jest.fn(),
}))
const ADDRESS = {
  kind: 'C', street: 'Rua A', nmbr: '10', complement: null, neighborhood: 'Centro', zipCode: '80.000-000',
  tbCountryId: 1, tbStateId: 16, tbCityId: 1, main: 'S', countryName: 'Brasil', stateName: 'Paraná', cityName: 'Curitiba',
}
const mockZip = new Map<number, string>()
jest.mock('../shared/entity', () => ({
  __esModule: true, ...jest.requireActual('../shared/entity'),
  getEntityFiscalFull: jest.fn(async (id: number) => ({
    id, entity: { nameCompany: `Cliente ${id} Ltda`, nickTrade: null }, personType: 'J', person: null, company: { cnpj: '11222333000181' },
    noDoc: null, addresses: [{ ...ADDRESS, zipCode: mockZip.get(id) ?? ADDRESS.zipCode }], phones: [], socialMedia: [],
  })),
}))

const db = new BankSlipBatchDb()
const bank = new FakeInterBank()
const app = bankSlipsApp()
const settle = settleBatchTx as jest.Mock
beforeEach(() => {
  jest.clearAllMocks()
  db.reset()
  bank.install()
  mockZip.clear()
  settle.mockResolvedValue({ settledCode: 50, statementId: 60, totalValue: 100, titles: 1, paOrders: 0 })
  ;(pool as any).query.mockImplementation(db.pool.query)
  ;(pool as any).getConnection.mockImplementation(db.pool.getConnection)
})

/** O registro individual, pela rota de hoje. */
const registerOne = (id: number) => request(app).post(`/api/bank-slips/${id}/register`).send()
const allReturned = () => db.connections.map(c => c.release.mock.calls.length + c.destroy.mock.calls.length)
/** A nossa regra recusa a baixa do que o banco diz pago (D-I10: o fato fica gravado, sem efeito). */
const refuseSettlement = () => settle.mockRejectedValue(new HttpError(409, 'Caixa fechado', undefined, 'CASHIER_CLOSED'))

describe('COB.E7.P1.T9 — o boleto que o banco diz pago não volta ao banco', () => {
  /** Enviado há 30 minutos, sem resposta: o banco registrou, e o cliente já pagou. */
  const interruptedAndPaid = () => {
    db.slip({ id: 262 }).registration({ slipId: 262 })
    bank.charges.push({ requestCode: 'uuid-antigo', reference: '262', situacao: 'RECEBIDO', amount: 100, environment: 'P' })
  }

  it('a pergunta ao banco acha a cobrança RECEBIDA e a nossa regra recusa a baixa: 409 pendente, sem tentativa nova', async () => {
    interruptedAndPaid()
    refuseSettlement()
    const r = await registerOne(262)
    expect([r.status, r.body.code]).toEqual([409, 'BANK_SLIP_EFFECT_PENDING'])
    expect(r.body.error).toBe('Boleto 262 tem 1 voz(es) do banco com efeito pendente — reaplique ou resolva a pendência antes de nova apresentação')
    expect(bank.of('register')).toEqual([])
    expect(db.attemptsOf(262)).toEqual([[1, 'SR']])
  })

  it('a pendência é conferida com o boleto travado: nada muda entre a conferência e a reserva', async () => {
    db.slip({ id: 262 })
    await registerOne(262)
    const counts = db.log.map((l, i) => ({ ...l, i })).filter(l => /COUNT\(\*\) AS n/.test(l.sql) && /slip_event IS NULL/.test(l.sql))
    expect(counts.map(l => l.conn)).toEqual([undefined, 0])
    const lock = db.log.findIndex(l => l.conn === 0 && /tb_bank_slip bs[\s\S]*FOR UPDATE/.test(l.sql))
    const reserve = db.log.findIndex(l => /INSERT INTO `setes_setes`\.tb_bank_slip_registration\s/.test(l.sql))
    expect(lock).toBeGreaterThan(-1)
    expect(counts[1].i).toBeGreaterThan(lock)
    expect(counts[1].i).toBeLessThan(reserve)
  })

  it('a baixa aceita: o boleto está liquidado, e o registro é recusado como hoje (guarda)', async () => {
    interruptedAndPaid()
    const r = await registerOne(262)
    expect([r.status, r.body.code]).toEqual([409, 'BANK_SLIP_NOT_OPEN'])
    expect(bank.of('register')).toEqual([])
    expect(db.rows('tb_bank_slip_event').map(e => e.kind)).toEqual(['E', 'L'])
  })

  it('sem pendência, o registro segue como hoje (guarda)', async () => {
    db.slip({ id: 262, value: 250 })
    const r = await registerOne(262)
    expect([r.status, r.body.data]).toEqual([201, { slipId: 262, attempt: 1, requestCode: 'uuid-1', environment: 'P' }])
    expect(db.attemptsOf(262)).toEqual([[1, 'S']])
    expect(bank.aliveOf('262')).toHaveLength(1)
    expect(allReturned()).toEqual([1, 1])
  })

  describe('o boleto foi encerrado aqui enquanto o banco registrava', () => {
    const closeMeanwhile = () => {
      db.slip({ id: 262 })
      bank.onRegistered = () => db.edit('tb_bank_slip_event', rows => rows.push({ tb_institution_id: 1, tb_bank_slip_id: 262, event: 2, kind: 'C', deleted: 'N' }))
    }

    it('o cancelamento no banco deu certo: o texto de hoje (guarda)', async () => {
      closeMeanwhile()
      const r = await registerOne(262)
      expect([r.status, r.body]).toEqual([409, { code: 'BANK_SLIP_NOT_OPEN', error: 'Boleto 262 deixou de estar em aberto durante o registro — cobrança cancelada no banco' }])
      expect(bank.aliveOf('262')).toEqual([])
      expect(db.attemptsOf(262)).toEqual([[1, 'SK']])
    })

    it('o cancelamento no banco falhou: o texto diz que a cobrança continua lá', async () => {
      closeMeanwhile()
      bank.onCall = c => { if (c.kind === 'cancel') throw new Error('timeout') }
      const r = await registerOne(262)
      expect([r.status, r.body]).toEqual([409, {
        code: 'BANK_SLIP_NOT_OPEN',
        error: 'Boleto 262 deixou de estar em aberto durante o registro, e não deu para cancelar a cobrança no banco: ela continua valendo lá. Cancele-a direto no banco',
      }])
      expect(bank.aliveOf('262')).toHaveLength(1)
      expect(logger.error).toHaveBeenCalled()
    })

    it('o banco cancelou, e foi a nossa anotação que falhou: a cobrança foi cancelada, e o texto diz isso', async () => {
      closeMeanwhile()
      db.onQuery = (sql, params) => { if (/INSERT INTO `setes_setes`\.tb_bank_slip_registration_event/.test(sql) && params.includes('K')) throw new Error('disco cheio') }
      const r = await registerOne(262)
      expect(r.body.error).toBe('Boleto 262 deixou de estar em aberto durante o registro — cobrança cancelada no banco')
    })
  })

  it('o rollback que falha não esconde a recusa, e a conexão quebrada é destruída', async () => {
    db.slip({ id: 262, last: 'C' })
    ;((pool as any).getConnection as jest.Mock).mockImplementation(async () => {
      const c = await db.pool.getConnection()
      c.rollback.mockRejectedValue(new Error('rollback falhou'))
      return c
    })
    const r = await registerOne(262)
    expect([r.status, r.body.code]).toEqual([409, 'BANK_SLIP_NOT_OPEN'])
    expect([db.connections[0].destroy.mock.calls.length, db.connections[0].release.mock.calls.length]).toEqual([1, 0])
  })
})
