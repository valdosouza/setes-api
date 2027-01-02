/// <reference types="jest" />
// COB.E7.P1.T8 (PM-83, Valdo 2027-01-01): a tela do lote precisa saber O QUE escolher. A lista de boletos não dizia se cada
// um já foi ao banco, e a de títulos a emitir cortava em 100 sem avisar, não filtrava por vencimento e oferecia o que não é
// cobrança de cliente. Entram pelas rotas verdadeiras, com o banco de dados dublado por texto do SQL.
import request from 'supertest'
import pool from '../shared/db/connection'
import { bankSlipsApp, scope } from '../test-setup/bank-slips-app'
import { FINAL_REGISTRATION_KINDS, isLive, RegistrationEventKind } from '../shared/bank-slip-registration'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))

const q = (pool as any).query as jest.Mock
const app = bankSlipsApp()
const flat = (sql: string) => sql.replace(/\s+/g, ' ')
const INST = scope.institutionId

let rows: any[]
beforeEach(() => {
  jest.clearAllMocks()
  rows = []
  q.mockImplementation(async (sql: string) => (/COUNT\(\*\) AS total/.test(sql) ? [[{ total: rows.length }]] : [rows]))
})
/** As duas consultas da lista: a das linhas e a da contagem. */
const listCalls = () => ({
  list: q.mock.calls.find(c => /SELECT bs\.id, bs\.our_number/.test(c[0]))!,
  count: q.mock.calls.find(c => /COUNT\(\*\) AS total/.test(c[0]))!,
})

/**
 * Lê o CASE que a consulta mandou ao banco e o aplica a uma tentativa: o teste confere o que o SQL DIZ, não como foi
 * escrito. Condição que ele não conhece derruba o teste, em vez de passar calada.
 */
function situationBySql(sql: string, last: { kind: RegistrationEventKind | null; requestCode: string | null; minutes: number }): string {
  const text = flat(sql)
  const block = /\(SELECT CASE (WHEN le\.kind IS NULL.*?) END FROM `setes_setes`\.tb_bank_slip_registration r/.exec(text)
  if (!block) throw new Error('a consulta não traz a situação no banco')
  const holds = (cond: string): boolean => cond.split(' AND ').every(c => {
    if (c === 'le.kind IS NULL') return last.kind === null
    if (c === 'r.request_code IS NULL') return last.requestCode === null
    const age = /^r\.created_at < DATE_SUB\(NOW\(\), INTERVAL (\d+) MINUTE\)$/.exec(c)
    if (age) return last.minutes > Number(age[1])
    const one = /^le\.kind = '(\w)'$/.exec(c)
    if (one) return last.kind === one[1]
    const many = /^le\.kind IN \(([^)]*)\)$/.exec(c)
    if (many) return last.kind !== null && many[1].split(',').map(k => k.trim().replace(/'/g, '')).includes(last.kind)
    throw new Error(`condição desconhecida no CASE: ${c}`)
  })
  for (const m of block[1].matchAll(/WHEN (.*?) THEN '([\w-]+)'/g)) if (holds(m[1])) return m[2]
  return / ELSE '([\w-]+)'/.exec(block[1])![1]
}

describe('COB.E7.P1.T8 — a lista de boletos diz a situação de cada um no banco', () => {
  const ALL: RegistrationEventKind[] = ['S', 'G', 'R', 'M', 'A', 'P', 'C', 'V', 'F', 'K', 'E']

  it('a linha traz `bankRegistration`, como veio do banco de dados', async () => {
    rows = [{ id: 262, state: 'open', bankRegistration: 'refused' }, { id: 263, state: 'open', bankRegistration: null }]
    const r = await request(app).get('/api/bank-slips')
    expect(r.status).toBe(200)
    expect(r.body.data.map((x: any) => [x.id, x.bankRegistration])).toEqual([[262, 'refused'], [263, null]])
    expect(flat(listCalls().list[0])).toMatch(/LIMIT 1\) AS bankRegistration/)
  })

  it('cada situação: enviado agora, interrompido, vivo, recusado e encerrado', async () => {
    await request(app).get('/api/bank-slips')
    const sql = listCalls().list[0]
    expect(situationBySql(sql, { kind: null, requestCode: null, minutes: 3 })).toBe('in-progress')
    expect(situationBySql(sql, { kind: null, requestCode: null, minutes: 11 })).toBe('interrupted')
    const byKind = Object.fromEntries(ALL.map(kind => [kind, situationBySql(sql, { kind, requestCode: 'uuid', minutes: 60 })]))
    expect(byKind).toEqual({
      S: 'registered', G: 'registered', M: 'registered', A: 'registered', P: 'registered', K: 'registered',
      F: 'refused', R: 'closed', C: 'closed', V: 'closed', E: 'closed',
    })
  })

  it('a lista e a peça concordam: "vivo no banco" é o mesmo `isLive` que decide se o boleto pode ser registrado', async () => {
    await request(app).get('/api/bank-slips')
    const sql = listCalls().list[0]
    for (const kind of ALL) {
      const shown = situationBySql(sql, { kind, requestCode: 'uuid', minutes: 60 })
      expect([kind, shown === 'registered']).toEqual([kind, isLive({ lastKind: kind } as any)])
    }
    expect(ALL.filter(k => FINAL_REGISTRATION_KINDS.has(k))).toHaveLength(FINAL_REGISTRATION_KINDS.size)
  })

  it('só a ÚLTIMA tentativa fala, e só o último evento dela', async () => {
    await request(app).get('/api/bank-slips')
    const sql = flat(listCalls().list[0])
    expect(sql).toMatch(/r\.tb_institution_id = bs\.tb_institution_id AND r\.tb_bank_slip_id = bs\.id AND r\.deleted = 'N' ORDER BY r\.attempt DESC LIMIT 1\) AS bankRegistration/)
    expect(sql).toMatch(/le\.attempt = r\.attempt AND le\.deleted = 'N' AND le\.event = \(SELECT MAX\(x\.event\)/)
  })

  it('unregistered=true → só o aberto que não está vivo no banco, nas linhas E na contagem', async () => {
    const r = await request(app).get('/api/bank-slips?status=open&unregistered=true')
    expect(r.status).toBe(200)
    const { list, count } = listCalls()
    for (const [sql] of [list, count]) {
      expect(sql).toContain('AS bankRegistration')
      expect(flat(sql)).toContain(
        "HAVING state = ? AND state = 'open' AND (bankRegistration IS NULL OR bankRegistration NOT IN ('in-progress', 'registered'))")
    }
    expect(list[1].slice(0, 6)).toEqual([INST, INST, null, null, null, 'open'])
    expect(count[1]).toEqual([INST, INST, null, null, null, 'open'])
  })

  it('unregistered com a aba vazia continua só nos abertos, e soma com as pendências', async () => {
    await request(app).get('/api/bank-slips?unregistered=1&pending=1')
    expect(flat(listCalls().list[0])).toContain("HAVING pendingBankEffects > 0 AND state = 'open' AND (")
  })

  it('valor inválido dá 400, e o texto diz o campo', async () => {
    const r = await request(app).get('/api/bank-slips?unregistered=sim')
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: 'INVALID_STATUS', fields: [{ field: 'unregistered' }] })
    expect(q).not.toHaveBeenCalled()
  })

  it('sem o parâmetro, a lista é a de hoje: nenhum filtro novo, e a contagem não calcula a situação', async () => {
    for (const url of ['/api/bank-slips', '/api/bank-slips?unregistered=false', '/api/bank-slips?unregistered=']) {
      q.mockClear()
      await request(app).get(url)
      expect(listCalls().list[0]).not.toContain('HAVING')
      expect(listCalls().count[0]).not.toContain('bankRegistration')
    }
  })
})

describe('COB.E7.P1.T8 — os títulos a emitir', () => {
  const title = (orderId: number, over: any = {}) => ({
    orderId, parcel: 1, number: `${orderId}/1`, customerId: 900, entityName: 'Cliente', dtExpiration: '2027-02-10', balance: 250,
    paymentTypeDescription: 'Boleto', paymentTypeKind: 'B', openSlips: 0, ...over,
  })
  const call = () => q.mock.calls[0] as [string, any[]]

  it('dueFrom e dueTo filtram o vencimento, inclusivos, como parâmetro do SQL', async () => {
    rows = [title(10)]
    const r = await request(app).get('/api/bank-slips/open-titles?dueFrom=2027-02-01&dueTo=2027-02-28&customerId=900')
    expect(r.status).toBe(200)
    const [sql, params] = call()
    expect(flat(sql)).toContain('AND (? IS NULL OR f.dt_expiration >= ?) AND (? IS NULL OR f.dt_expiration <= ?)')
    expect(params).toEqual([INST, null, null, null, null, '2027-02-01', '2027-02-01', '2027-02-28', '2027-02-28', 900, 900])
  })

  it.each(['dueFrom=2027-02-30', 'dueTo=10/02/2027', 'dueFrom=abc', 'dueTo=2027-13-01'])('data inválida (%s) dá 400 com o campo', async qs => {
    const r = await request(app).get(`/api/bank-slips/open-titles?${qs}`)
    expect([r.status, r.body.code]).toEqual([400, 'VALIDATION_FAILED'])
    expect(r.body.fields).toEqual([{ field: qs.split('=')[0], message: expect.any(String) }])
    expect(q).not.toHaveBeenCalled()
  })

  it('com 101 títulos voltam 100, e a resposta avisa que há mais', async () => {
    rows = Array.from({ length: 101 }, (_, i) => title(i + 1))
    const r = await request(app).get('/api/bank-slips/open-titles')
    expect(r.body).toMatchObject({ ok: true, truncated: true })
    expect(r.body.data).toHaveLength(100)
    expect(r.body.data[99].orderId).toBe(100)
    expect(flat(call()[0])).toMatch(/LIMIT 101$/)
  })

  it('com 100 exatos, não há corte', async () => {
    rows = Array.from({ length: 100 }, (_, i) => title(i + 1))
    const r = await request(app).get('/api/bank-slips/open-titles')
    expect(r.body).toMatchObject({ ok: true, truncated: false })
    expect(r.body.data).toHaveLength(100)
  })

  it('a linha diz a forma de cobrança do título (emitir muda para boleto a que não é)', async () => {
    rows = [title(10, { paymentTypeKind: 'D', paymentTypeDescription: 'Dinheiro' })]
    const r = await request(app).get('/api/bank-slips/open-titles')
    expect(r.body.data[0]).toMatchObject({ orderId: 10, paymentTypeKind: 'D', paymentTypeDescription: 'Dinheiro' })
    expect(r.body.data[0]).not.toHaveProperty('openSlips')
    expect(flat(call()[0])).toContain('pt.kind AS paymentTypeKind')
  })

  it('compensação de parceria e devolução ao fornecedor (PA) não são oferecidas; título sem tipo continua', async () => {
    await request(app).get('/api/bank-slips/open-titles')
    expect(flat(call()[0])).toContain("AND COALESCE(fb.operation, 'C') <> 'D' AND COALESCE(fb.kind, '') <> 'PA'")
  })

  it('sem datas, os parâmetros novos vão nulos e a lista é a de hoje', async () => {
    rows = [title(10)]
    const r = await request(app).get('/api/bank-slips/open-titles?filter=ana')
    expect(r.status).toBe(200)
    expect(call()[1]).toEqual([INST, '%ana%', '%ana%', '%ana%', '%ana%', null, null, null, null, null, null])
  })
})
