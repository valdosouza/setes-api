/// <reference types="jest" />
// IBS.E10.P2.T3 — o cadastro do Registro da reforma tributária (`/api/taxes-ibscbs`, migration 090) pelo HTTP real (app + guarda por
// roteador), sobre um banco simulado em memória que interpreta o SQL do repositório: cria, lê, lista, edita e exclui; guarda o
// percentual de diferimento por tributo (decisão 2.4, A-CLS4); recusa excluir registro com regra ligada (decisão 2.5). A ordem das
// travas (PADROES §9 regras 7 e 14) é afirmada pelo SQL emitido. A semântica real das tabelas (CHECK, FK) é a da prova viva da 090.
import request from 'supertest'
import { testToken } from '../test-setup/test-token'
import { accessAnswer, AccessModel } from '../test-setup/access-model'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFE10'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../feature-flags/flag.service', () => ({ __esModule: true, isModuleEnabled: jest.fn().mockResolvedValue(true), invalidateCache: jest.fn() }))
jest.mock('../shared/time-zone', () => ({
  __esModule: true, ...jest.requireActual('../shared/time-zone'), institutionZoneFor: jest.fn(async () => 'America/Sao_Paulo'),
}))

import pool from '../shared/db/connection'
import logger from '../shared/logger/logger'
import { taxesIbscbsBodyDto } from '../modules/taxes-ibscbs/taxes-ibscbs.dto'
import app from '../app'

const KEY = 'taxes-ibscbs'
const q = (pool as any).query as jest.Mock
const AUTH = `Bearer ${testToken({ institutionId: 1, userId: 7, role: 'user', schemaName: 'setes_setes' })}`
const ALL = ['VISUALIZAR', 'INSERIR', 'ALTERAR', 'EXCLUIR']

/** cClassTrib vigentes hoje no catálogo central simulado (o SELECT de `findClassificationAt`). */
const VIGENT: Record<string, object> = {
  '000001': { code: '000001', cst: '000', name: 'Situações tributadas integralmente pelo IBS e CBS', validFrom: '2026-01-01',
    validUntil: null, requiresRegular: 'N', absentSince: null, applicable: 1, requiresGroup: 'S' },
  '510001': { code: '510001', cst: '510', name: 'Diferimento', validFrom: '2026-01-01', validUntil: null, requiresRegular: 'N',
    absentSince: null, applicable: 0, requiresGroup: 'S' },
}

const norm = (sql: string) => String(sql).replace(/\s+/g, ' ').trim()
type Parent = { id: number; inst: number; description: string; code: string; deleted: 'N' | 'S' }
type Deferral = { rate: string; deleted: 'N' | 'S' }

/** O banco do registro em memória: o pai, as filhas e quantas regras vivas apontam para cada registro. */
class RegisterFakeDb {
  parents = new Map<string, Parent>()
  deferrals = new Map<string, Deferral>()
  linked = new Map<string, number>()
  calls: string[] = []
  writes: string[] = []
  tx = { begin: 0, commit: 0, rollback: 0 }

  parent(inst: number, id: number) { return this.parents.get(`${inst}:${id}`) }
  live(inst: number, id: number) { const p = this.parent(inst, id); return p && p.deleted === 'N' ? p : undefined }
  liveDeferrals(inst: number, id: number) {
    return [...this.deferrals.entries()].filter(([k, d]) => k.startsWith(`${inst}:${id}:`) && d.deleted === 'N')
      .map(([k, d]) => ({ tax: k.split(':')[2], rate: d.rate }))
  }
  seed(p: Omit<Parent, 'deleted'> & { deleted?: 'N' | 'S' }, deferrals: Record<string, string> = {}) {
    this.parents.set(`${p.inst}:${p.id}`, { deleted: 'N', ...p })
    for (const [tax, rate] of Object.entries(deferrals)) this.deferrals.set(`${p.inst}:${p.id}:${tax}`, { rate, deleted: 'N' })
  }

  async query(sql: string, params: any[] = []): Promise<[any, any]> {
    const t = norm(sql)
    this.calls.push(t)
    if (/^(INSERT|UPDATE)\b/.test(t)) this.writes.push(t)
    let m: RegExpExecArray | null
    if (/^SELECT id FROM setes_central\.tb_institution WHERE id = \? FOR UPDATE/.test(t)) return [[{ id: params[0] }], []]
    if (/^SELECT COALESCE\(MAX\(id\), 0\) \+ 1 AS nextId FROM `setes_setes`\.tb_taxes_ibscbs WHERE tb_institution_id = \? FOR UPDATE$/.test(t)) {
      const ids = [...this.parents.values()].filter(p => p.inst === params[0]).map(p => p.id)
      return [[{ nextId: Math.max(0, ...ids) + 1 }], []]
    }
    if (/^INSERT INTO `setes_setes`\.tb_taxes_ibscbs \(id, tb_institution_id, description, classification_code,/.test(t)) {
      const [id, inst, description, code] = params
      this.parents.set(`${inst}:${id}`, { id, inst, description, code, deleted: 'N' })
      return [{ affectedRows: 1 }, []]
    }
    if (/^UPDATE `setes_setes`\.tb_taxes_ibscbs_deferral SET deleted = 'S'/.test(t)) {
      let n = 0
      for (const [k, d] of this.deferrals) if (k.startsWith(`${params[1]}:${params[0]}:`) && d.deleted === 'N') { d.deleted = 'S'; n++ }
      return [{ affectedRows: n }, []]
    }
    if (/^INSERT INTO `setes_setes`\.tb_taxes_ibscbs_deferral .* ON DUPLICATE KEY UPDATE rate = VALUES\(rate\), deleted = 'N'/.test(t)) {
      const [id, inst, tax, rate] = params
      this.deferrals.set(`${inst}:${id}:${tax}`, { rate, deleted: 'N' })
      return [{ affectedRows: 1 }, []]
    }
    if (/^UPDATE `setes_setes`\.tb_taxes_ibscbs SET description = \?, classification_code = \?/.test(t)) {
      const [description, code, id, inst] = params
      const p = this.live(inst, id)
      if (p) Object.assign(p, { description, code })
      return [{ affectedRows: p ? 1 : 0 }, []]
    }
    if (/^UPDATE `setes_setes`\.tb_taxes_ibscbs SET deleted = 'S'/.test(t)) {
      const p = this.live(params[1], params[0])
      if (p) p.deleted = 'S'
      return [{ affectedRows: p ? 1 : 0 }, []]
    }
    if (/^SELECT id FROM `setes_setes`\.tb_taxes_ibscbs WHERE id = \? AND tb_institution_id = \? AND deleted = 'N' FOR UPDATE$/.test(t)) {
      const p = this.live(params[1], params[0])
      return [p ? [{ id: p.id }] : [], []]
    }
    if (/^SELECT COUNT\(\*\) AS n FROM `setes_setes`\.tb_tax_rule WHERE tb_taxes_ibscbs_id = \? AND tb_institution_id = \? AND deleted = 'N'$/.test(t)) {
      return [[{ n: this.linked.get(`${params[1]}:${params[0]}`) ?? 0 }], []]
    }
    if ((m = /^SELECT (t\.id, t\.description, t\.classification_code AS classificationCode|COUNT\(\*\) AS total) FROM `setes_setes`\.tb_taxes_ibscbs t WHERE t\.tb_institution_id = \? AND t\.deleted = 'N' AND \(\? IS NULL OR t\.description LIKE \? OR t\.classification_code LIKE \?\)/.exec(t))) {
      const needle = params[1] === null ? null : String(params[1]).slice(1, -1)
      const rows = [...this.parents.values()]
        .filter(p => p.inst === params[0] && p.deleted === 'N' && (needle === null || p.description.includes(needle) || p.code.includes(needle)))
        .sort((a, b) => a.description.localeCompare(b.description) || a.id - b.id)
      if (m[1].startsWith('COUNT')) return [[{ total: rows.length }], []]
      return [rows.map(p => ({ id: p.id, description: p.description, classificationCode: p.code })), []]
    }
    if (/^SELECT t\.id, t\.description, t\.classification_code AS classificationCode FROM `setes_setes`\.tb_taxes_ibscbs t WHERE t\.id = \? AND t\.tb_institution_id = \? AND t\.deleted = 'N'$/.test(t)) {
      const p = this.live(params[1], params[0])
      return [p ? [{ id: p.id, description: p.description, classificationCode: p.code }] : [], []]
    }
    if (/^SELECT tax, rate FROM `setes_setes`\.tb_taxes_ibscbs_deferral WHERE id = \? AND tb_institution_id = \? AND deleted = 'N'$/.test(t)) {
      // decimalNumbers: o DECIMAL chega como número; a ordem do banco é a de gravação (o repositório ordena U, M, C)
      return [this.liveDeferrals(params[1], params[0]).reverse().map(d => ({ tax: d.tax, rate: Number(d.rate) })), []]
    }
    if (t.includes('tb_tax_ibscbs_classification_validity')) return [VIGENT[params[1]] ? [VIGENT[params[1]]] : [], []]
    return [[], []]
  }

  connection() {
    return {
      beginTransaction: async () => { this.tx.begin++ },
      commit: async () => { this.tx.commit++ },
      rollback: async () => { this.tx.rollback++ },
      release: () => undefined,
      query: (sql: string, params: any[]) => this.query(sql, params),
    }
  }
}

let model: AccessModel
let db: RegisterFakeDb

beforeEach(() => {
  jest.clearAllMocks()
  model = { profile: 'user', contracted: [KEY], granted: { [KEY]: ALL } }
  db = new RegisterFakeDb()
  ;((pool as any).getConnection as jest.Mock).mockImplementation(async () => db.connection())
  q.mockImplementation(async (sql: string, params: any[]) => {
    const a = accessAnswer(sql, params, () => model)
    if (a) return [a, []]
    return db.query(sql, params)
  })
})

const api = {
  list: (query: Record<string, string> = {}) => request(app).get('/api/taxes-ibscbs').query(query).set('Authorization', AUTH),
  get: (id: number) => request(app).get(`/api/taxes-ibscbs/${id}`).set('Authorization', AUTH),
  post: (body: unknown) => request(app).post('/api/taxes-ibscbs').set('Authorization', AUTH).send(body as object),
  put: (id: number, body: unknown) => request(app).put(`/api/taxes-ibscbs/${id}`).set('Authorization', AUTH).send(body as object),
  del: (id: number) => request(app).delete(`/api/taxes-ibscbs/${id}`).set('Authorization', AUTH),
}
const body = (over: object = {}) => ({ description: 'Diferimento parcial', classificationCode: '510001', deferrals: [], ...over })
const fieldsOf = (res: request.Response) => (res.body.fields ?? []).map((f: { field: string }) => f.field)

describe('cadastro pelo HTTP — cria, lê, lista, edita e exclui', () => {
  it('cria: 201 com o id MAX+1 do estabelecimento (o excluído conta; o de outro estabelecimento não) e grava o diferimento por tributo', async () => {
    db.seed({ id: 3, inst: 1, description: 'Antigo', code: '000001', deleted: 'S' })
    db.seed({ id: 9, inst: 2, description: 'Da filial', code: '000001' })
    const res = await api.post(body({ description: '  Diferimento parcial  ', deferrals: [{ tax: 'U', rate: '8,5' }, { tax: 'C', rate: 8.5 }] }))
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ ok: true, data: { id: 4 } })
    expect(db.parent(1, 4)).toEqual({ id: 4, inst: 1, description: 'Diferimento parcial', code: '510001', deleted: 'N' })
    // "8,5" (texto com vírgula) e 8.5 (número) gravam o mesmo valor, como o banco o guarda
    expect(db.liveDeferrals(1, 4)).toEqual([{ tax: 'U', rate: '8.5000' }, { tax: 'C', rate: '8.5000' }])
    expect(db.tx).toEqual({ begin: 1, commit: 1, rollback: 0 })
    expect(logger.info).toHaveBeenCalledWith('Registro da reforma tributária criado', { institutionId: 1, id: 4 })
  })

  it('PADROES §9 regra 7: a trava da institution vem ANTES do MAX, e o MAX filtra a institution do token', async () => {
    await api.post(body())
    const lock = db.calls.findIndex(c => c.startsWith('SELECT id FROM setes_central.tb_institution WHERE id = ? FOR UPDATE'))
    const max = db.calls.findIndex(c => c.includes('MAX(id)'))
    expect(lock).toBeGreaterThan(-1)
    expect(max).toBeGreaterThan(lock)
  })

  it('lê: os diferimentos vivos, como número, na ordem U, M, C', async () => {
    db.seed({ id: 5, inst: 1, description: 'Com diferimento', code: '510001' }, { U: '10.0000', M: '2.2500', C: '100.0000' })
    db.deferrals.set('1:5:X', { rate: '1.0000', deleted: 'S' })
    const res = await api.get(5)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: {
      id: 5, description: 'Com diferimento', classificationCode: '510001',
      deferrals: [{ tax: 'U', rate: 10 }, { tax: 'M', rate: 2.25 }, { tax: 'C', rate: 100 }],
    } })
  })

  it('lista: só os vivos do estabelecimento, em ordem de descrição, no envelope paginado; o filtro rápido casa o código', async () => {
    db.seed({ id: 1, inst: 1, description: 'Zeta', code: '000001' })
    db.seed({ id: 2, inst: 1, description: 'Alfa', code: '510001' })
    db.seed({ id: 3, inst: 1, description: 'Morto', code: '000001', deleted: 'S' })
    db.seed({ id: 4, inst: 2, description: 'Da filial', code: '000001' })
    const res = await api.list()
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, total: 2, page: 1 })
    expect(res.body.data).toEqual([
      { id: 2, description: 'Alfa', classificationCode: '510001' },
      { id: 1, description: 'Zeta', classificationCode: '000001' },
    ])
    const byCode = await api.list({ filter: '5100' })
    expect(byCode.body.data.map((r: { id: number }) => r.id)).toEqual([2])
  })

  it('a pesquisa avançada serve os critérios descrição e código, sem expressão SQL', async () => {
    const res = await request(app).get('/api/taxes-ibscbs/search-criteria').set('Authorization', AUTH)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual([
      { key: 'description', kind: 'text', labelKey: 'search.taxes-ibscbs.description' },
      { key: 'classificationCode', kind: 'text', labelKey: 'search.taxes-ibscbs.classificationCode' },
    ])
  })

  it('edita: 200, o pai muda e os diferimentos são SUBSTITUÍDOS (o tributo que saiu do corpo sai do banco)', async () => {
    db.seed({ id: 5, inst: 1, description: 'Velho', code: '000001' }, { U: '10.0000', M: '5.0000' })
    const res = await api.put(5, body({ description: 'Novo', deferrals: [{ tax: 'M', rate: '7.125' }, { tax: 'C', rate: '1' }] }))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: { id: 5 } })
    expect(db.parent(1, 5)).toMatchObject({ description: 'Novo', code: '510001', deleted: 'N' })
    expect(db.liveDeferrals(1, 5).sort((a, b) => a.tax.localeCompare(b.tax))).toEqual([
      { tax: 'C', rate: '1.0000' }, { tax: 'M', rate: '7.1250' },
    ])
    expect(db.deferrals.get('1:5:U')).toEqual({ rate: '10.0000', deleted: 'S' })
  })

  it('edita com deferrals [] = registro sem diferimento (todas as filhas saem)', async () => {
    db.seed({ id: 5, inst: 1, description: 'Velho', code: '000001' }, { U: '10.0000' })
    expect((await api.put(5, body({ deferrals: [] }))).status).toBe(200)
    expect(db.liveDeferrals(1, 5)).toEqual([])
  })

  it('exclui: 200, soft delete do registro e das filhas', async () => {
    db.seed({ id: 5, inst: 1, description: 'Sai', code: '000001' }, { U: '10.0000' })
    const res = await api.del(5)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ok: true, data: { id: 5 } })
    expect(db.parent(1, 5)!.deleted).toBe('S')
    expect(db.deferrals.get('1:5:U')!.deleted).toBe('S')
    expect(db.tx.commit).toBe(1)
  })
})

describe('decisão 2.5 — exclusão de registro com regra ligada', () => {
  it('409 TAXES_IBSCBS_IN_USE com a contagem ("regras ligadas", sem "de mercadoria") e nada gravado', async () => {
    db.seed({ id: 5, inst: 1, description: 'Em uso', code: '000001' }, { U: '10.0000' })
    db.linked.set('1:5', 2)
    const res = await api.del(5)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      error: 'Registro da reforma tributária com regras ligadas', code: 'TAXES_IBSCBS_IN_USE',
      fields: [{ field: 'id', message: '2 regra(s) ligada(s) a este registro — desligue-as antes de excluir' }],
    })
    expect(JSON.stringify(res.body)).not.toMatch(/mercadoria/)
    expect(db.writes).toEqual([])
    expect(db.parent(1, 5)!.deleted).toBe('N')
    expect(db.tx).toEqual({ begin: 1, commit: 0, rollback: 1 })
  })

  it('PADROES §9 regra 14: a trava FOR UPDATE do registro vem ANTES da contagem, e a contagem vem antes de qualquer escrita', async () => {
    db.seed({ id: 5, inst: 1, description: 'Sai', code: '000001' })
    await api.del(5)
    const lock = db.calls.findIndex(c => /tb_taxes_ibscbs WHERE id = \? AND tb_institution_id = \? AND deleted = 'N' FOR UPDATE$/.test(c))
    const count = db.calls.findIndex(c => c.startsWith('SELECT COUNT(*) AS n FROM `setes_setes`.tb_tax_rule'))
    const firstWrite = db.calls.findIndex(c => c.startsWith('UPDATE'))
    expect(lock).toBeGreaterThan(-1)
    expect(count).toBeGreaterThan(lock)
    expect(firstWrite).toBeGreaterThan(count)
  })
})

describe('estabelecimento — o registro de outro estabelecimento não existe para o token', () => {
  it('GET, PUT e DELETE do registro da institution 2 = 404, e nada gravado', async () => {
    db.seed({ id: 5, inst: 2, description: 'Da filial', code: '000001' }, { U: '10.0000' })
    for (const res of [await api.get(5), await api.put(5, body()), await api.del(5)]) {
      expect(res.status).toBe(404)
      expect(res.body.error).toBe('Registro da reforma tributária 5 não encontrado')
    }
    expect(db.parent(2, 5)).toMatchObject({ description: 'Da filial', deleted: 'N' })
    expect(db.deferrals.get('2:5:U')).toEqual({ rate: '10.0000', deleted: 'N' })
    // o PUT tenta o UPDATE pelo par (id, institution do token), que não acha linha, e volta atrás; o DELETE para na trava
    expect(db.tx).toEqual({ begin: 2, commit: 0, rollback: 2 })
    expect(db.writes.filter(w => !w.startsWith('UPDATE `setes_setes`.tb_taxes_ibscbs SET description'))).toEqual([])
  })

  it('o registro excluído também é 404', async () => {
    db.seed({ id: 5, inst: 1, description: 'Morto', code: '000001', deleted: 'S' })
    expect((await api.get(5)).status).toBe(404)
    expect((await api.del(5)).status).toBe(404)
  })
})

describe('A-CLS6 — o cClassTrib existe e está vigente hoje (no POST e em todo PUT)', () => {
  it.each(['999999', '000002'])('código %s fora do catálogo vigente: 422 IBSCBS_CLASSIFICATION_NOT_FOUND no campo classificationCode, sem transação', async code => {
    db.seed({ id: 5, inst: 1, description: 'Velho', code: '000001' })
    for (const res of [await api.post(body({ classificationCode: code })), await api.put(5, body({ classificationCode: code }))]) {
      expect(res.status).toBe(422)
      expect(res.body.code).toBe('IBSCBS_CLASSIFICATION_NOT_FOUND')
      expect(fieldsOf(res)).toEqual(['classificationCode'])
    }
    expect(db.tx.begin).toBe(0)
    expect(db.writes).toEqual([])
  })

  it('a conferência ignora a marca do modelo 55 (applicable = 0 grava) e usa a data de hoje do estabelecimento', async () => {
    expect((await api.post(body({ classificationCode: '510001' }))).status).toBe(201)
    const read = q.mock.calls.find(c => String(c[0]).includes('tb_tax_ibscbs_classification_validity'))!
    expect(read[1][0]).toBe('55')
    expect(read[1][1]).toBe('510001')
    expect(read[1][2]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('A-CLS4 — o corpo: recusa (400 com o campo), nunca ajusta', () => {
  const refused = async (b: unknown, field: string) => {
    const res = await api.post(b)
    expect([JSON.stringify(b).slice(0, 90), res.status, res.body.code]).toEqual([JSON.stringify(b).slice(0, 90), 400, 'VALIDATION_FAILED'])
    expect(fieldsOf(res)).toContain(field)
    return res
  }

  it('deferrals ausente = 400 (obrigatório, pode vir [])', async () => {
    const { deferrals: _omit, ...rest } = body()
    await refused(rest, 'deferrals')
  })

  it.each([
    ['rate 0 (o zero é "sem linha")', [{ tax: 'U', rate: 0 }], 'deferrals.0.rate'],
    ['rate "0,0000"', [{ tax: 'U', rate: '0,0000' }], 'deferrals.0.rate'],
    ['rate acima de 100', [{ tax: 'U', rate: '100.0001' }], 'deferrals.0.rate'],
    ['rate com 5 casas', [{ tax: 'U', rate: '8.12345' }], 'deferrals.0.rate'],
    ['rate número minúsculo (1e-11 virava 0%)', [{ tax: 'U', rate: 1e-11 }], 'deferrals.0.rate'],
    ['rate negativo', [{ tax: 'U', rate: -1 }], 'deferrals.0.rate'],
    ['rate que não é número', [{ tax: 'U', rate: 'oito' }], 'deferrals.0.rate'],
    ['tax minúsculo', [{ tax: 'u', rate: '1' }], 'deferrals.0.tax'],
    ['tax fora de U/M/C', [{ tax: 'X', rate: '1' }], 'deferrals.0.tax'],
    ['tributo repetido', [{ tax: 'C', rate: '1' }, { tax: 'C', rate: '2' }], 'deferrals.1.tax'],
  ])('%s → 400 no campo', async (_label, deferrals, field) => {
    await refused(body({ deferrals }), field)
    expect(db.writes).toEqual([])
  })

  it('descrição só de espaços, acima de 100 caracteres ou ausente = 400 (aparada, nunca cortada)', async () => {
    await refused(body({ description: '   ' }), 'description')
    await refused(body({ description: 'x'.repeat(101) }), 'description')
    const { description: _omit, ...rest } = body()
    await refused(rest, 'description')
  })

  it('classificationCode fora de 6 dígitos = 400', async () => {
    for (const code of ['51000', '5100011', '51000A', 510001]) await refused(body({ classificationCode: code }), 'classificationCode')
  })

  it('os limites aceitos: 100, "100", 0,0001 e 4 casas — normalizados como o banco guarda', () => {
    const parsed = taxesIbscbsBodyDto.parse(body({ deferrals: [
      { tax: 'U', rate: 100 }, { tax: 'M', rate: '0,0001' }, { tax: 'C', rate: '  12.3456 ' },
    ] }))
    expect(parsed.deferrals).toEqual([{ tax: 'U', rate: '100.0000' }, { tax: 'M', rate: '0.0001' }, { tax: 'C', rate: '12.3456' }])
    expect(taxesIbscbsBodyDto.parse(body({ description: ' x'.repeat(50) })).description).toHaveLength(99)
  })
})

describe('guarda por roteador — a interface taxes-ibscbs e os verbos', () => {
  it('sem INSERIR: o POST é 403 e nada é gravado; com só VISUALIZAR a lista responde', async () => {
    model = { profile: 'user', contracted: [KEY], granted: { [KEY]: ['VISUALIZAR'] } }
    const res = await api.post(body())
    expect(res.status).toBe(403)
    expect(db.writes).toEqual([])
    expect((await api.list()).status).toBe(200)
  })

  it('interface não contratada: 403 até na leitura', async () => {
    model = { profile: 'user', contracted: [], granted: { [KEY]: ALL } }
    expect((await api.list()).status).toBe(403)
  })
})
