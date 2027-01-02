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
import { BankSlipBatchDb, lockWait } from '../test-setup/bank-slip-batch-db'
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
afterEach(() => { expect(db.badReturns()).toEqual([]) })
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
/** Os textos que foram para o log, sem os dados. */
const logged = (level: 'error' | 'warn') => (logger[level] as jest.Mock).mock.calls.map(c => c[0])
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
      expect(logged('error')).toEqual([expect.stringContaining('o cancelamento no banco falhou')])
    })

    it('o banco cancelou, e foi a nossa anotação que falhou: a cobrança foi cancelada, e o texto diz isso', async () => {
      closeMeanwhile()
      db.onQuery = (sql, params) => { if (/INSERT INTO `setes_setes`\.tb_bank_slip_registration_event/.test(sql) && params.includes('K')) throw new Error('disco cheio') }
      const r = await registerOne(262)
      expect(r.body.error).toBe('Boleto 262 deixou de estar em aberto durante o registro — cobrança cancelada no banco')
      expect(logged('error')).toEqual([expect.stringContaining('o banco cancelou a cobrança, e a anotação aqui falhou')])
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

const post = (body: unknown) => request(app).post('/api/bank-slips/batch-register').send(body as any)
const batch = async (slipIds: number[]) => {
  const r = await post({ slipIds })
  expect([r.status, r.body.ok]).toEqual([200, true])
  return r.body.data
}
const counters = (d: any) => ({ requested: d.requested, registered: d.registered, refused: d.refused, retry: d.retry, unconfirmed: d.unconfirmed })
const outcomes = (d: any) => d.results.map((r: any) => [r.slipId, r.outcome, r.code ?? r.requestCode])
const slips = (...ids: number[]) => ids.forEach(id => db.slip({ id }))
const json = (status: number, body: unknown) => ({ status, headers: {}, text: JSON.stringify(body) })
const UNCONFIRMED = {
  outcome: 'unconfirmed', code: 'BANK_SLIP_REGISTRATION_UNCONFIRMED',
  error: 'Não deu para confirmar se o banco registrou este boleto. Espere 10 minutos e registre de novo: o sistema pergunta ao banco antes de mandar outra vez',
}
const notTried = (slipId: number, why: string) => ({ slipId, outcome: 'retry', code: 'BATCH_STOPPED', error: `Boleto não tentado: ${why}` })

describe('COB.E7.P1.T3 — o lote de registro: um a um, na ordem, e o relatório diz o que houve com cada um', () => {
  it('3 boletos registrados, na ordem recebida, e o repetido conta uma vez', async () => {
    slips(262, 263, 264)
    const d = await batch([264, 262, 263, 262])
    expect(d).toEqual({
      requested: 3, registered: 3, refused: 0, retry: 0, unconfirmed: 0, stoppedBy: null, retryAfterSeconds: null,
      results: [
        { slipId: 264, outcome: 'registered', attempt: 1, requestCode: 'uuid-1', environment: 'P' },
        { slipId: 262, outcome: 'registered', attempt: 1, requestCode: 'uuid-2', environment: 'P' },
        { slipId: 263, outcome: 'registered', attempt: 1, requestCode: 'uuid-3', environment: 'P' },
      ],
    })
    expect(bank.calls.map(c => [c.kind, c.reference])).toEqual([['token', null], ['register', '264'], ['register', '262'], ['register', '263']])
    expect(allReturned().every(n => n === 1)).toBe(true)
  })

  it('cadastro incompleto, vencido, já registrado, encerrado, inexistente e recusado pelo banco saem `refused`, e os outros seguem', async () => {
    db.slip({ id: 262, customerId: 901 }).slip({ id: 263, dtExpiration: '2020-01-10' }).slip({ id: 264 }).slip({ id: 265, last: 'L' })
      .slip({ id: 267 }).slip({ id: 268 })
      .registration({ slipId: 264, requestCode: 'uuid-antigo', kinds: ['S', 'G'] })
    mockZip.set(901, '123')
    bank.onCall = c => (c.kind === 'register' && c.reference === '267' ? json(400, { title: 'Requisição inválida', detail: 'valor abaixo do mínimo' }) : undefined)
    const d = await batch([262, 263, 264, 265, 266, 267, 268])
    expect(counters(d)).toEqual({ requested: 7, registered: 1, refused: 6, retry: 0, unconfirmed: 0 })
    expect(d.results[0]).toEqual({
      slipId: 262, outcome: 'refused', code: 'BANK_PAYER_INCOMPLETE',
      error: 'Cadastro do cliente incompleto para registrar o boleto no banco — complete os dados do cliente',
      fields: [{ field: 'payer.zipCode', message: 'CEP inválido (8 dígitos)' }],
    })
    expect(outcomes(d)).toEqual([
      [262, 'refused', 'BANK_PAYER_INCOMPLETE'], [263, 'refused', 'BANK_SLIP_EXPIRATION_PAST'], [264, 'refused', 'BANK_SLIP_ALREADY_REGISTERED'],
      [265, 'refused', 'BANK_SLIP_NOT_OPEN'], [266, 'refused', 'BANK_SLIP_NOT_FOUND'], [267, 'refused', 'BANK_REJECTED'], [268, 'registered', 'uuid-1'],
    ])
    expect(d.results[5].error).toBe('Banco recusou (400): Requisição inválida — valor abaixo do mínimo')
    expect(d.stoppedBy).toBeNull()
  })

  it('a recusa do banco grava uma tentativa F; acertado o motivo, a repetição registra', async () => {
    slips(262)
    bank.onCall = c => (c.kind === 'register' ? json(400, { title: 'CEP não atendido' }) : undefined)
    await batch([262])
    expect(db.attemptsOf(262)).toEqual([[1, 'F']])
    bank.onCall = () => {}
    expect((await batch([262])).results[0]).toEqual({ slipId: 262, outcome: 'registered', attempt: 2, requestCode: 'uuid-1', environment: 'P' })
    expect(db.attemptsOf(262)).toEqual([[1, 'F'], [2, 'S']])
  })

  it('o log do lote leva os contadores, e nenhum dado de boleto', async () => {
    slips(262)
    await batch([262, 263])
    expect((logger.info as jest.Mock).mock.calls.filter(c => c[0] === 'Lote de registro de boletos no banco')).toEqual([['Lote de registro de boletos no banco', {
      institutionId: 1, requested: 2, registered: 1, refused: 1, retry: 0, unconfirmed: 0, stoppedBy: null,
    }]])
  })

  it.each([
    ['nenhum boleto', { slipIds: [] }], ['campo que não é do contrato', { slipIds: [262], environment: 'S' }], ['id que não é inteiro', { slipIds: ['262'] }],
  ])('corpo inválido é 400, e nada é tentado: %s', async (_name, body) => {
    slips(262)
    const r = await post(body)
    expect([r.status, r.body.code]).toEqual([400, 'VALIDATION_FAILED'])
    expect(bank.calls).toEqual([])
  })
})

describe('COB.E7.P1.T3 — o banco fora do ar, no limite ou recusando a credencial: o lote para', () => {
  it('banco fora no 2º de 4: o 1º registrado, o 2º sem confirmação, os outros não tentados, e nenhuma chamada a mais', async () => {
    slips(262, 263, 264, 265)
    bank.onCall = c => { if (c.reference === '263') throw new Error('socket hang up') }
    const d = await batch([262, 263, 264, 265])
    expect(counters(d)).toEqual({ requested: 4, registered: 1, refused: 0, retry: 2, unconfirmed: 1 })
    expect([d.stoppedBy, d.retryAfterSeconds]).toEqual(['bank-unavailable', null])
    expect(d.results.slice(1)).toEqual([
      { slipId: 263, ...UNCONFIRMED }, notTried(264, 'o banco está fora do ar'), notTried(265, 'o banco está fora do ar'),
    ])
    expect(bank.of('register').map(c => c.reference)).toEqual(['262', '263'])
    expect(db.attemptsOf(263)).toEqual([[1, '']])
    expect([db.attemptsOf(264), db.attemptsOf(265)]).toEqual([[], []])
  })

  it('o banco responde 429: o lote para e manda esperar 60 segundos', async () => {
    slips(262, 263, 264)
    bank.onCall = c => (c.reference === '263' ? json(429, { title: 'Too Many Requests' }) : undefined)
    const d = await batch([262, 263, 264])
    expect([d.stoppedBy, d.retryAfterSeconds]).toEqual(['bank-rate-limit', 60])
    expect(d.results.slice(1)).toEqual([{ slipId: 263, ...UNCONFIRMED }, notTried(264, 'o limite de chamadas ao banco foi atingido')])
  })

  it('o banco recusa o certificado ou a senha: uma tentativa recusada só, e o lote para', async () => {
    slips(262, 263, 264)
    bank.onCall = c => (c.kind === 'token' ? json(401, { title: 'invalid_client' }) : undefined)
    const d = await batch([262, 263, 264])
    expect([d.stoppedBy, d.retryAfterSeconds]).toEqual(['bank-credential', null])
    expect(outcomes(d)).toEqual([[262, 'refused', 'BANK_AUTH_FAILED'], [263, 'retry', 'BATCH_STOPPED'], [264, 'retry', 'BATCH_STOPPED']])
    expect(d.results[1].error).toBe('Boleto não tentado: o banco recusou o certificado ou a senha do canal desta conta')
    expect([db.attemptsOf(262), db.attemptsOf(263), db.attemptsOf(264)]).toEqual([[[1, 'F']], [], []])
  })

  it.each([
    ['sem `client_id`', { environment: 'P' as const, clientId: null, active: 'S' as const }, 'BANK_CHANNEL_SECRET_MISSING'],
    ['desligado', { environment: 'P' as const, clientId: 'app-1', active: 'N' as const }, 'BANK_CHANNEL_INACTIVE'],
  ])('canal %s: todos recusados, nenhuma tentativa gravada e nenhuma chamada ao banco', async (_name, channel, code) => {
    slips(262, 263)
    db.channels.set(3, channel)
    const d = await batch([262, 263])
    expect(outcomes(d)).toEqual([[262, 'refused', code], [263, 'refused', code]])
    expect(d.stoppedBy).toBeNull()
    expect([db.attemptsOf(262), db.attemptsOf(263), bank.calls]).toEqual([[], [], []])
  })

  it('o registro individual segue como hoje: sem `client_id`, grava a tentativa recusada (guarda)', async () => {
    slips(262)
    db.channels.set(3, { environment: 'P', clientId: null, active: 'S' })
    const r = await registerOne(262)
    expect([r.status, r.body.code, db.attemptsOf(262)]).toEqual([409, 'BANK_CHANNEL_SECRET_MISSING', [[1, 'F']]])
  })
})

describe('COB.E7.P1.T3 — o que pode ter sido feito nunca sai recusado, e o que não foi nunca sai feito', () => {
  /** A gravação do aceite (código e voz S) falha; `onCommit` recebe quando. */
  const loseAcceptance = (moment: 'before' | 'after') => {
    db.onCommit = (m, conn) => {
      if (m === moment && db.log.some(l => l.conn === conn && /SET request_code = \?/.test(l.sql))) {
        throw Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })
      }
    }
  }

  it('o banco aceitou e a nossa gravação falhou: `unconfirmed`, e a repetição não manda outra vez', async () => {
    slips(262, 263)
    loseAcceptance('before')
    const d = await batch([262])
    expect(d.results[0]).toEqual({ slipId: 262, ...UNCONFIRMED })
    expect(JSON.stringify(d)).not.toMatch(/Connection lost/)
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ slipId: 262, err: expect.objectContaining({ code: 'PROTOCOL_CONNECTION_LOST' }) }))
    db.onCommit = () => {}
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'unconfirmed', code: 'BANK_SLIP_REGISTRATION_IN_PROGRESS' })
    expect(bank.aliveOf('262')).toHaveLength(1)
  })

  it('o banco aceitou, gravamos, e só a resposta do banco de dados se perdeu: `registered`, com os dados gravados', async () => {
    slips(262)
    loseAcceptance('after')
    expect((await batch([262])).results[0]).toEqual({ slipId: 262, outcome: 'registered', attempt: 1, requestCode: 'uuid-1', environment: 'P' })
  })

  it('outra pessoa está registrando o boleto agora: `unconfirmed`, com o texto de hoje', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262, minutesAgo: 2 })
    expect((await batch([262])).results[0]).toEqual({
      slipId: 262, outcome: 'unconfirmed', code: 'BANK_SLIP_REGISTRATION_IN_PROGRESS', error: 'Registro deste boleto no banco já está em andamento — aguarde e atualize',
    })
    expect(bank.calls).toEqual([])
  })

  it('boleto em uso por outra operação sai `retry`, e os outros seguem', async () => {
    slips(262, 263)
    db.onQuery = (sql, params) => { if (/tb_bank_slip bs[\s\S]*FOR UPDATE/.test(sql) && params[0] === 262) throw lockWait() }
    const d = await batch([262, 263])
    expect(d.results[0]).toEqual({ slipId: 262, outcome: 'retry', code: 'RESOURCE_BUSY', error: 'Registro em uso por outra operação — tente novamente' })
    expect(d.results[1].outcome).toBe('registered')
  })

  it('o banco de dados falha antes de tudo: `retry`, sem a mensagem dele na linha', async () => {
    slips(262, 263)
    let failed = false
    db.onQuery = (sql, params) => { if (!failed && /FROM `setes_setes`\.tb_bank_slip WHERE/.test(sql) && params[0] === 262) { failed = true; throw new Error('Table is marked as crashed') } }
    const d = await batch([262, 263])
    expect(d.results[0]).toEqual({ slipId: 262, outcome: 'retry', code: 'INTERNAL_ERROR', error: 'Falha técnica ao registrar este boleto. Tente de novo' })
    expect(d.results[1].outcome).toBe('registered')
  })

  it('a leitura do desfecho também falha: `unconfirmed`', async () => {
    slips(262)
    loseAcceptance('before')
    db.onQuery = (sql, _p, conn) => { if (conn === undefined && /tb_bank_slip_registration r/.test(sql) && bank.charges.length) throw new Error('read ECONNRESET 10.0.0.9') }
    const d = await batch([262])
    expect(d.results[0]).toEqual({ slipId: 262, ...UNCONFIRMED })
    expect(JSON.stringify(d)).not.toMatch(/ECONNRESET/)
  })

  it('falha técnica num boleto reaberto, com uma tentativa encerrada que tem código: `retry`, e não `registered`', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262, requestCode: 'uuid-pago', kinds: ['S', 'R'] })
    db.onQuery = (sql, _p, conn) => { if (conn !== undefined && /tb_bank_slip_registration r/.test(sql)) throw new Error('falha qualquer') }
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'retry', code: 'INTERNAL_ERROR' })
  })

  it('falha técnica num boleto com o cancelamento já pedido ao banco: `retry`, e não `registered`', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262, requestCode: 'uuid-k', kinds: ['S', 'K'] })
    db.onQuery = (sql, _p, conn) => { if (conn !== undefined && /tb_bank_slip_registration r/.test(sql)) throw new Error('falha qualquer') }
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'retry', code: 'INTERNAL_ERROR' })
  })

  it('o boleto encerrado aqui durante o registro sai `refused`, com o texto do registro individual', async () => {
    slips(262)
    bank.onRegistered = () => db.edit('tb_bank_slip_event', rows => rows.push({ tb_institution_id: 1, tb_bank_slip_id: 262, event: 2, kind: 'C', deleted: 'N' }))
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'refused', code: 'BANK_SLIP_NOT_OPEN' })
    expect(bank.aliveOf('262')).toEqual([])
  })
})

describe('COB.E7.P1.T3 — o envio interrompido há mais de 10 minutos: o lote pergunta ao banco antes de mandar outra vez', () => {
  const interrupted = (situacao?: string) => {
    db.slip({ id: 262 }).registration({ slipId: 262 })
    if (situacao) bank.charges.push({ requestCode: 'uuid-antigo', reference: '262', situacao, amount: 100, environment: 'P' })
  }
  const FOUND = { slipId: 262, outcome: 'registered', attempt: 1, requestCode: 'uuid-antigo', environment: 'P' }

  it('o banco tem: `registered` com os dados da tentativa, e nenhum envio novo', async () => {
    interrupted('A_RECEBER')
    expect((await batch([262])).results[0]).toEqual(FOUND)
    expect([bank.of('find').length, bank.of('register').length]).toEqual([1, 0])
    expect(logger.warn).not.toHaveBeenCalled()                               // deu certo: não há causa a procurar
  })

  it('o banco tem, com uma situação que não conhecemos: `registered` também', async () => {
    interrupted('NOVA_SITUACAO')
    expect((await batch([262])).results[0]).toEqual(FOUND)
    expect(logger.warn).toHaveBeenCalledWith('Lote de registro: a linha deste boleto não traz a causa do erro', {
      institutionId: 1, slipId: 262, outcome: 'registered', code: 'BANK_STATUS_UNKNOWN', err: expect.stringContaining('NOVA_SITUACAO'),
    })
  })

  it('o banco não tem: a tentativa antiga é dada por falha, e o boleto é registrado agora', async () => {
    interrupted()
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'registered', attempt: 2 })
    expect(db.attemptsOf(262)).toEqual([[1, 'F'], [2, 'S']])
  })

  it('o banco diz pago: baixa aqui e sai `refused`, porque não há mais o que registrar', async () => {
    interrupted('RECEBIDO')
    expect((await batch([262])).results[0]).toEqual({ slipId: 262, outcome: 'refused', code: 'BANK_SLIP_NOT_OPEN', error: 'Boleto 262 não está em aberto' })
    expect(db.rows('tb_bank_slip_event').map(e => e.kind)).toEqual(['E', 'L'])
  })

  it('o banco diz pago e a nossa regra recusa a baixa: `refused`, com a pendência', async () => {
    interrupted('RECEBIDO')
    refuseSettlement()
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'refused', code: 'BANK_SLIP_EFFECT_PENDING' })
    expect(bank.of('register')).toEqual([])
  })

  it('o banco recusa a pergunta: `unconfirmed`, e o lote segue', async () => {
    interrupted()
    slips(263)
    bank.onCall = c => (c.kind === 'find' ? json(400, { title: 'período inválido' }) : undefined)
    const d = await batch([262, 263])
    expect(d.results[0]).toEqual({ slipId: 262, ...UNCONFIRMED })
    expect([d.results[1].outcome, d.stoppedBy]).toEqual(['registered', null])
    // a linha manda esperar e repetir; se o banco recusar sempre, é no log que se vê por quê
    expect((logger.warn as jest.Mock).mock.calls).toEqual([['Lote de registro: a linha deste boleto não traz a causa do erro', {
      institutionId: 1, slipId: 262, outcome: 'unconfirmed', code: 'BANK_REJECTED', err: 'Banco recusou (400): período inválido',
    }]])
  })

  it('a última tentativa foi recusada no OUTRO ambiente, e o banco recusa o certificado dele: `refused`, e o lote segue', async () => {
    db.slip({ id: 262 }).slip({ id: 263 }).registration({ slipId: 262, environment: 'S', kinds: ['F'] })
    bank.onCall = c => (c.kind === 'token' && c.environment === 'S' ? json(401, { title: 'invalid_client' }) : undefined)
    const d = await batch([262, 263])
    expect(outcomes(d)).toEqual([[262, 'refused', 'BANK_AUTH_FAILED'], [263, 'registered', 'uuid-1']])
    expect(d.stoppedBy).toBeNull()
  })

  it('a última foi recusada neste ambiente, e o banco cai na pergunta: `retry`, e o lote para', async () => {
    db.slip({ id: 262 }).slip({ id: 263 }).registration({ slipId: 262, kinds: ['F'] })
    bank.onCall = c => { if (c.kind === 'find') throw new Error('timeout') }
    const d = await batch([262, 263])
    expect(outcomes(d)).toEqual([[262, 'retry', 'BANK_UNAVAILABLE'], [263, 'retry', 'BATCH_STOPPED']])
    expect(d.stoppedBy).toBe('bank-unavailable')
  })
})

describe('COB.E7.P1.T3 — dois pedidos ao mesmo tempo sobre o boleto interrompido: uma cobrança só (gate adversarial)', () => {
  /** Um sinal que o teste dá quando quer. */
  const signal = () => { let give = () => {}; const given = new Promise<void>(r => { give = r }); return { give, given } }
  /** Os outros pedidos que perguntam ao banco pelo mesmo boleto. */
  const OTHERS: [string, () => Promise<unknown>][] = [
    ['outro lote', () => batch([262])],
    ['o registro individual', () => registerOne(262)],
    ['a consulta em bloco da tela', () => request(app).post('/api/bank-slips/refresh').send()],
  ]

  it.each(OTHERS)('o banco TEM a cobrança, e %s pergunta junto: quem responde por último não a dá por falha', async (_name, other) => {
    db.slip({ id: 262 }).registration({ slipId: 262 })
    bank.charges.push({ requestCode: 'uuid-antigo', reference: '262', situacao: 'A_RECEBER', amount: 100, environment: 'P' })
    const asked = signal(), done = signal()
    bank.onCall = async c => { if (c.kind === 'find' && bank.of('find').length === 1) { asked.give(); await done.given } }
    const late = Promise.resolve(other())
    await asked.given
    const first = await batch([262])                                       // pergunta, acha e grava, enquanto o outro espera
    done.give()
    await late
    expect(first.results[0]).toMatchObject({ outcome: 'registered', requestCode: 'uuid-antigo', attempt: 1 })
    expect(bank.aliveOf('262').map(c => c.requestCode)).toEqual(['uuid-antigo'])
    expect(db.attemptsOf(262)).toEqual([[1, 'SG']])
  })

  it.each(OTHERS.flatMap(([name, other]) => [[name, [] as string[], other] as const, [name, ['F'], other] as const])
    .filter(([name, kinds]) => !(kinds.length && name.startsWith('a consulta'))))(
    'o banco NÃO tinha, e a pergunta de quem veio junto (%s, tentativa %j) já vê a cobrança nova: ela é da tentativa nova', async (_name, kinds, other) => {
      db.slip({ id: 262 }).registration({ slipId: 262, kinds: [...kinds] })
      const asked = signal(), sent = signal(), done = signal()
      bank.onCall = async c => { if (c.kind === 'find' && bank.of('find').length === 1) { asked.give(); await sent.given } }
      bank.onRegistered = async () => { sent.give(); await done.given }     // o banco registrou, e o código ainda não está gravado
      const late = Promise.resolve(other()).then(r => { done.give(); return r })
      await asked.given
      const first = await batch([262])
      await late
      expect(first.results[0]).toEqual({ slipId: 262, outcome: 'registered', attempt: 2, requestCode: 'uuid-1', environment: 'P' })
      expect(db.attemptsOf(262)).toEqual([[1, 'F'], [2, 'S']])
      expect((await batch([262])).results[0].code).toBe('BANK_SLIP_ALREADY_REGISTERED')
      expect(bank.aliveOf('262')).toHaveLength(1)
    })

  it('o outro pedido abriu uma tentativa e o banco a recusou: a nossa pergunta foi sobre a anterior, e a linha manda repetir', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262, kinds: ['F'] })
    const asked = signal(), done = signal()
    bank.onCall = async c => {
      if (c.kind === 'find' && bank.of('find').length === 1) { asked.give(); await done.given }
      if (c.kind === 'register') return json(400, { title: 'CEP não atendido' })
    }
    const late = batch([262])
    await asked.given
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'refused', code: 'BANK_REJECTED' })
    done.give()
    expect((await late).results[0]).toEqual({ slipId: 262, outcome: 'retry', code: 'RESOURCE_BUSY', error: 'Registro em uso por outra operação — tente novamente' })
    expect([bank.of('register').length, db.attemptsOf(262)]).toEqual([1, [[1, 'F'], [2, 'F']]])
  })

  it('o outro não achou e deu a tentativa por falha, e a nossa pergunta achou: nada é mandado, e a repetição a reencontra', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262 })
    const asked = signal(), done = signal()
    bank.onCall = async c => { if (c.kind === 'find' && bank.of('find').length === 1) { asked.give(); await done.given } }
    const late = batch([262])
    await asked.given
    await request(app).post('/api/bank-slips/refresh').send()                 // não acha: a tentativa 1 vira F
    expect(db.attemptsOf(262)).toEqual([[1, 'F']])
    bank.charges.push({ requestCode: 'uuid-tardio', reference: '262', situacao: 'A_RECEBER', amount: 100, environment: 'P' })
    done.give()
    expect((await late).results[0]).toMatchObject({ outcome: 'retry', code: 'RESOURCE_BUSY' })
    expect((await batch([262])).results[0]).toMatchObject({ outcome: 'registered', requestCode: 'uuid-tardio' })
    expect(bank.aliveOf('262')).toHaveLength(1)
  })

  it('a consulta em bloco só conta como resolvido o que ela mesma resolveu', async () => {
    db.slip({ id: 262 }).registration({ slipId: 262 })
    bank.charges.push({ requestCode: 'uuid-antigo', reference: '262', situacao: 'A_RECEBER', amount: 100, environment: 'P' })
    const asked = signal(), done = signal()
    bank.onCall = async c => { if (c.kind === 'find' && bank.of('find').length === 1) { asked.give(); await done.given } }
    const late = Promise.resolve(request(app).post('/api/bank-slips/refresh').send())
    await asked.given
    await batch([262])
    done.give()
    expect((await late).body.data).toMatchObject({ reconciled: 0, errors: [] })
  })
})

/** Só a DATA é dublada: o transporte HTTP do teste continua com os temporizadores de verdade. */
const TIMERS = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback',
  'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
] as const
const advance = (ms: number) => jest.setSystemTime(Date.now() + ms)

describe('COB.E7.P1.T4 — o lote para antes do limite de chamadas do banco, e diz quando dá para continuar', () => {
  beforeEach(() => { jest.useFakeTimers({ now: new Date('2026-12-30T15:00:00Z'), doNotFake: [...TIMERS] }) })
  afterEach(() => { jest.useRealTimers() })

  /** A tela: blocos de 10, um de cada vez; parou no limite, espera o que o servidor mandou e continua com os que faltaram. */
  const screen = async (ids: number[]) => {
    const waits: number[] = []
    const done: any[] = []
    let left = [...ids]
    for (let blocks = 0; left.length; blocks++) {
      if (blocks > 40) throw new Error('a tela não termina')
      const d = await batch(left.slice(0, 10))
      const again = d.results.filter((r: any) => r.code === 'BATCH_STOPPED').map((r: any) => r.slipId)
      done.push(...d.results.filter((r: any) => r.code !== 'BATCH_STOPPED'))
      left = [...again, ...left.slice(10)]
      if (d.stoppedBy) { waits.push(d.retryAfterSeconds); advance(d.retryAfterSeconds * 1000) }
    }
    return { waits, done }
  }
  const sixty = Array.from({ length: 60 }, (_, i) => 301 + i)

  it.each([['de teste', 'S' as const, 10, 60], ['de produção', 'P' as const, 120, 130]])(
    'ambiente %s: todos os boletos registrados, e o banco nunca recusa por limite', async (_name, environment, limit, howMany) => {
      const all = Array.from({ length: howMany }, (_, i) => 301 + i)
      slips(...all)
      db.channels.set(3, { environment, clientId: 'app-1', active: 'S' })
      bank.limit = limit
      // cada resposta do banco leva um tempo: a chamada só sai da conta 60 segundos depois de terminar
      bank.onCall = () => { advance(150) }
      const { waits, done } = await screen(all)
      expect(done.map(r => [r.slipId, r.outcome])).toEqual(all.map(id => [id, 'registered']))
      expect(all.every(id => bank.aliveOf(String(id)).length === 1)).toBe(true)
      // 9 por minuto no teste (a última vaga fica para a pergunta); na produção, uma espera depois do 119º
      expect(waits.length).toBe(environment === 'S' ? 6 : 1)
      expect(waits.every(w => w >= 1 && w <= 61)).toBe(true)
    })

  it('sem 2 vagas, nada é reservado no boleto, e `retryAfterSeconds` diz quando as 2 abrem', async () => {
    slips(...sixty.slice(0, 12))
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    bank.onCall = c => { if (c.kind === 'register') advance(1000) }               // uma chamada por segundo
    const d = await batch(sixty.slice(0, 10))
    expect(counters(d)).toEqual({ requested: 10, registered: 9, refused: 0, retry: 1, unconfirmed: 0 })
    expect(d.results[9]).toEqual({ slipId: 310, outcome: 'retry', code: 'BATCH_STOPPED', error: 'Boleto não tentado: o limite de chamadas ao banco foi atingido' })
    expect(db.attemptsOf(310)).toEqual([])
    // 9 chamadas, a mais antiga terminou há 8 s: 52 s depois ela sai da conta, e sobram as 2 vagas
    expect([d.stoppedBy, d.retryAfterSeconds]).toEqual(['bank-rate-limit', 52])
    advance(51_000)
    expect((await batch([310])).results[0].code).toBe('BATCH_STOPPED')
    advance(1_000)
    expect((await batch([310])).results[0].outcome).toBe('registered')
  })

  it('com o limite já cheio, a espera é pela 2ª chamada mais antiga: antes dela só abre uma vaga', async () => {
    slips(...sixty.slice(0, 11))
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    bank.onCall = c => { if (c.kind === 'register') advance(1000) }
    for (const id of sixty.slice(0, 10)) await registerOne(id)                                          // uma por segundo
    // a mais antiga terminou há 9 s e a seguinte há 8 s: as duas vagas só existem daqui a 52 s
    expect((await batch([311])).retryAfterSeconds).toBe(52)
    advance(52_000)
    expect((await batch([311])).registered).toBe(1)
  })

  it('o que as outras telas chamaram também conta, a repetição depois do 401 inclusive; o token não conta', async () => {
    slips(...sixty.slice(0, 10))
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    let refusedOnce = false
    bank.onCall = c => { if (c.kind === 'register' && !refusedOnce) { refusedOnce = true; return json(401, { title: 'token expirado' }) } }
    for (const id of sixty.slice(0, 8)) expect((await registerOne(id)).status).toBe(201)
    expect([bank.of('register').length, bank.of('token').length]).toEqual([9, 2])
    expect((await batch([309])).stoppedBy).toBe('bank-rate-limit')
  })

  it('o limite é de cada aplicação do banco e de cada ambiente: a conta de outra aplicação não espera', async () => {
    slips(...sixty.slice(0, 9))
    db.slip({ id: 400, bankAccountId: 4 })
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' }).set(4, { environment: 'S', clientId: 'app-2', active: 'S' })
    expect((await batch(sixty.slice(0, 9))).registered).toBe(9)
    expect((await batch([400])).registered).toBe(1)
  })

  it('a pergunta sobre a tentativa feita no OUTRO ambiente também pede vaga, lá: sem ela, o boleto sai `retry` sem chamar o banco', async () => {
    const ids = sixty.slice(0, 12)
    ids.forEach(id => db.slip({ id }).registration({ slipId: id, environment: 'S', kinds: ['F'] }))
    bank.limit = 10                                                                   // o do ambiente de teste; a conta já está em produção
    const a = await batch(ids.slice(0, 10))
    const b = await batch(ids.slice(10))
    expect([a.registered, a.stoppedBy]).toEqual([10, null])
    expect(b.results.map((r: any) => [r.outcome, r.code])).toEqual([['retry', 'BANK_RATE_LIMITED'], ['retry', 'BANK_RATE_LIMITED']])
    expect(b.stoppedBy).toBeNull()                                                    // não diz nada sobre o canal de hoje
    expect(bank.calls.filter(c => c.environment === 'S' && c.kind !== 'token')).toHaveLength(10)
    advance(61_000)
    expect((await batch(ids.slice(10))).registered).toBe(2)
  })

  it('o boleto recusado devolve as vagas: dez recusas não gastam o minuto', async () => {
    sixty.slice(0, 10).forEach(id => db.slip({ id, last: 'C' }))
    slips(400)
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    expect((await batch(sixty.slice(0, 10))).refused).toBe(10)
    expect((await batch([400])).registered).toBe(1)
  })

  it('dois lotes ao mesmo tempo não usam a mesma vaga: nenhum boleto ouve 429', async () => {
    slips(...sixty.slice(0, 20))
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    bank.limit = 10
    bank.onCall = async () => { await new Promise(r => setTimeout(r, 2)) }          // os dois se alternam
    const [a, b] = await Promise.all([batch(sixty.slice(0, 10)), batch(sixty.slice(10, 20))])
    expect([a.unconfirmed, b.unconfirmed, a.refused, b.refused]).toEqual([0, 0, 0, 0])
    expect(a.registered + b.registered).toBe(bank.of('register').length)
    expect(bank.of('register').length).toBeLessThanOrEqual(10)
    expect(bank.of('register').length).toBeGreaterThanOrEqual(7)
  })

  it('a vaga que outros lotes guardam não tem hora para abrir: manda esperar o minuto inteiro', async () => {
    slips(400, 401, 402, 403)
    db.channels.set(3, { environment: 'S', clientId: 'app-1', active: 'S' })
    // três lotes no meio do registro (2 vagas e 1 chamada cada um) quando o quarto chega; nenhuma chamada terminou ainda
    let fourth: any
    bank.onCall = async c => {
      if (c.reference === '400') await batch([401])
      if (c.reference === '401') await batch([402])
      if (c.reference === '402') fourth = await batch([403])
    }
    expect((await batch([400])).registered).toBe(1)
    expect([fourth.stoppedBy, fourth.retryAfterSeconds]).toEqual(['bank-rate-limit', 60])
    expect((await batch([403])).registered).toBe(1)                                    // e as vagas voltaram todas
  })

  it('passados 20 segundos, nenhum boleto novo começa: os que faltam saem `retry`, com `time`', async () => {
    slips(262, 263, 264, 265)
    bank.onCall = c => { if (c.kind === 'register') advance(10_000) }
    const d = await batch([262, 263, 264, 265])
    expect(outcomes(d)).toEqual([[262, 'registered', 'uuid-1'], [263, 'registered', 'uuid-2'], [264, 'retry', 'BATCH_STOPPED'], [265, 'retry', 'BATCH_STOPPED']])
    expect([d.stoppedBy, d.retryAfterSeconds]).toEqual(['time', null])
    expect(d.results[2].error).toBe('Boleto não tentado: o tempo desta chamada acabou')
    expect(bank.of('register')).toHaveLength(2)
  })

  it('mais de 10 boletos é 400, e nada vai ao banco', async () => {
    slips(...sixty.slice(0, 11))
    const r = await post({ slipIds: sixty.slice(0, 11) })
    expect([r.status, r.body.fields[0].field]).toEqual([400, 'slipIds'])
    expect(bank.calls).toEqual([])
  })

  it('repetir o mesmo bloco inteiro não registra de novo (guarda)', async () => {
    slips(262, 263)
    await batch([262, 263])
    const again = await batch([262, 263])
    expect(outcomes(again)).toEqual([[262, 'refused', 'BANK_SLIP_ALREADY_REGISTERED'], [263, 'refused', 'BANK_SLIP_ALREADY_REGISTERED']])
    expect([bank.aliveOf('262').length, bank.aliveOf('263').length]).toEqual([1, 1])
  })
})
