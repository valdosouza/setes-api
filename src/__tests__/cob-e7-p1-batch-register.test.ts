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
  })

  it('o banco tem, com uma situação que não conhecemos: `registered` também', async () => {
    interrupted('NOVA_SITUACAO')
    expect((await batch([262])).results[0]).toEqual(FOUND)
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
