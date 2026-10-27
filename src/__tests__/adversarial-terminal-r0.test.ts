/// <reference types="jest" />
/**
 * QA ADVERSARIAL — frente tb_terminal, onda 0 (gate de entrega, skill `testar-adversarial.md` §4 item 6: achado confirmado vira
 * teste permanente ANTES da correção). Ataque de 2026-10-21 pelas rotas (app real + guardas, banco mockado na fronteira — molde de
 * `terminals.routes.test.ts`) e pelo banco (schemas descartáveis `setes_term_adv_*`, migration 074 real + service real; evidência no
 * relatório do gate).
 *
 * Bloco A — achados CONFIRMADOS que REPROVAM HOJE de propósito (fixam o comportamento esperado; o código é corrigido depois):
 *   ADV-TM-01 (MEDIUM) PUT sem `active` reativa o terminal em silêncio — o Swagger do PUT diz `required: [description, kind, active]`,
 *             mas o DTO (compartilhado com o POST) assume 'S'. Provado no banco: PDV inativo + PUT {description, kind} → active = 'S'.
 *   ADV-TM-02 (MEDIUM) PUT L ATIVO → P (não pareado) passa: "o L" (único escritor dos cadastros, D-TM10) deixa de existir SEM o ato
 *             "encerrar a transição" — a mesma saída por `active = 'N'` é recusada (TERMINAL_LOCAL_SERVER_ACT_REQUIRED). Provado no
 *             banco: depois do PUT, `live_local_server` = 0 linhas. (O pareado já é protegido por TERMINAL_PAIRED.)
 *   ADV-TM-03 (LOW) descrição feita só de caracteres de largura zero (U+200B/U+200C/U+200D/U+FEFF) passa no DTO (`trim` não os
 *             remove), grava um terminal INVISÍVEL e, na colação `utf8mb4_unicode_ci`, é IGUAL a '' (provado: `'' = ZWSP` → 1).
 * Bloco B — fronteiras que o ataque NÃO quebrou (regressão): escopo só do JWT, paginação clampada com COUNT na MESMA where,
 *   injeção por placeholder/escapeLike, critérios pela lista branca, o 0 reservado, bordas do DTO, pairedAt como Date do driver.
 */
import request from 'supertest'
import { testToken } from '../test-setup/test-token'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFADV'), recordCrash: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../feature-flags/flag.service', () => ({ __esModule: true, isModuleEnabled: jest.fn().mockResolvedValue(true), invalidateCache: jest.fn() }))
jest.mock('../shared/field-config', () => ({
  __esModule: true, ...jest.requireActual('../shared/field-config'), assertClientRequired: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('../shared/interface-config', () => ({
  __esModule: true, ...jest.requireActual('../shared/interface-config'), getConfigContent: jest.fn().mockResolvedValue(null),
}))
jest.mock('../shared/time-zone', () => ({
  __esModule: true, ...jest.requireActual('../shared/time-zone'), institutionZoneFor: jest.fn().mockResolvedValue('America/Sao_Paulo'),
}))

import pool from '../shared/db/connection'
import { resetSourceKindProbe } from '../shared/terminal'
import { terminalBodyDto } from '../modules/terminals/terminals.dto'
import app from '../app'

const q = (pool as any).query as jest.Mock
const conn = { beginTransaction: jest.fn(), query: jest.fn(), commit: jest.fn(), rollback: jest.fn().mockResolvedValue(undefined), release: jest.fn() }
const ADMIN = `Bearer ${testToken({ institutionId: 5, userId: 7, role: 'admin', schemaName: 'setes_acme' })}`
const USER  = `Bearer ${testToken({ institutionId: 5, userId: 7, role: 'user',  schemaName: 'setes_acme' })}`
const OTHER = `Bearer ${testToken({ institutionId: 9, userId: 2, role: 'admin', schemaName: 'setes_other' })}`

const rows = [
  { id: 1, description: 'Servidor', kind: 'L', active: 'S', paired: 1, pairedAt: new Date('2026-10-21T12:00:00Z') },   // Date: forma do driver (timezone 'Z')
  { id: 2, description: 'Caixa 1',  kind: 'P', active: 'S', paired: null, pairedAt: null },                              // null: forma do LEFT JOIN sem vínculo
]

/** Respostas do banco na ORDEM das consultas da transação (cada chamada = [rows]). */
const answers = (...r: unknown[]) => { for (const x of r) conn.query.mockResolvedValueOnce(x) }
const sqlOf = (i: number) => String(conn.query.mock.calls[i]?.[0] ?? '')
const paramsOf = (i: number) => (conn.query.mock.calls[i]?.[1] ?? []) as unknown[]

beforeEach(() => {
  jest.clearAllMocks(); conn.query.mockReset(); resetSourceKindProbe()
  ;((pool as any).getConnection as jest.Mock).mockResolvedValue(conn)
  q.mockImplementation(async (sql: string) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 2 }]]
    if (/LIMIT 100/.test(sql)) return [[{ id: 2, name: 'Caixa 1', kind: 'P', active: 'S' }]]
    if (/FROM `setes_\w+`\.tb_terminal t/.test(sql) && /WHERE t\.tb_institution_id = \? AND t\.id = \?/.test(sql)) return [[rows[0]]]
    if (/FROM `setes_\w+`\.tb_terminal t/.test(sql)) return [rows]
    throw new Error(`SQL inesperado: ${sql.slice(0, 90)}`)
  })
})

// =====================================================================================================================
// Bloco A — achados confirmados (reprovam hoje)
// =====================================================================================================================

describe('ADV-TM-01 (MEDIUM) — PUT sem `active` não pode reativar em silêncio (Swagger do PUT: active obrigatório)', () => {
  it('PUT /:id com { description, kind } e sem active → 400 ancorado em active, SEM tocar o banco', async () => {
    // hoje: o DTO assume 'S' e o PUT reativa um terminal inativo (provado no banco: PDV active N → PUT {description, kind} → S)
    answers([[{ id: 5 }]], [[{ kind: 'P', active: 'N' }]], [{ affectedRows: 1 }])
    const res = await request(app).put('/api/terminals/2').set('Authorization', ADMIN).send({ description: 'Caixa 1', kind: 'P' })
    expect(res.status).toBe(400)
    expect(res.body.fields.map((f: any) => f.field)).toContain('active')
    expect(conn.query).not.toHaveBeenCalled()
  })
  it('o POST segue com o default S (Swagger do POST: required [description, kind])', () => {
    const r = terminalBodyDto.safeParse({ description: 'Caixa 1', kind: 'P' })
    expect(r.success && r.data.active).toBe('S')
  })
})

describe('ADV-TM-02 (MEDIUM) — as TRÊS saídas de "o L" (kind, active, exclusão) obedecem à MESMA porta: o PAREAMENTO (A-TM6 revista)', () => {
  // O achado: a saída por kind passava e a por active era recusada no MESMO estado (L ativo não pareado). Resolvido pela regra
  // coerente "o pareamento torna o terminal real": NÃO pareado = livre (nunca foi distribuído); PAREADO = kind travado (A-TM3),
  // inativar o L = ato (D-TM10 item 4), exclusão recusada (D-TM11). Q-TM12 do §10.7 leva a ratificação ao Valdo.
  const pairedRow = () => answers([[{ id: 5 }]], [[{ kind: 'L', active: 'S' }]], [[{ 1: 1 }]])      // trava · linha · vínculo VIVO
  it('PAREADO: kind L → P = 409 TERMINAL_PAIRED, sem UPDATE', async () => {
    pairedRow()
    const res = await request(app).put('/api/terminals/1').set('Authorization', ADMIN).send({ description: 'Servidor', kind: 'P', active: 'S' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('TERMINAL_PAIRED')
    expect(conn.query.mock.calls.map(c => String(c[0])).some(s => /UPDATE `setes_acme`\.tb_terminal SET/.test(s))).toBe(false)
    expect(conn.rollback).toHaveBeenCalled()
  })
  it('PAREADO: active S → N = 409 TERMINAL_LOCAL_SERVER_ACT_REQUIRED (o ato), sem UPDATE', async () => {
    pairedRow()
    const res = await request(app).put('/api/terminals/1').set('Authorization', ADMIN).send({ description: 'Servidor', kind: 'L', active: 'N' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('TERMINAL_LOCAL_SERVER_ACT_REQUIRED')
    expect(conn.query.mock.calls.map(c => String(c[0])).some(s => /UPDATE `setes_acme`\.tb_terminal SET/.test(s))).toBe(false)
  })
  it('PAREADO: DELETE = 409 TERMINAL_PAIRED', async () => {
    answers([[{ kind: 'L', active: 'S' }]], [[{ 1: 1 }]])
    const res = await request(app).delete('/api/terminals/1').set('Authorization', ADMIN)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('TERMINAL_PAIRED')
  })
  it('NÃO pareado: as três saídas são livres — kind L → P (com o veredito da origem), active N e DELETE gravam', async () => {
    answers([[{ id: 5 }]], [[{ kind: 'L', active: 'S' }]], [[]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    expect((await request(app).put('/api/terminals/1').set('Authorization', ADMIN).send({ description: 'Servidor', kind: 'P', active: 'S' })).status).toBe(200)
    expect(sqlOf(5)).toMatch(/UPDATE `setes_acme`\.tb_terminal SET/)
    conn.query.mockReset()
    answers([[{ id: 5 }]], [[{ kind: 'L', active: 'S' }]], [[]], [{ affectedRows: 1 }])
    expect((await request(app).put('/api/terminals/1').set('Authorization', ADMIN).send({ description: 'Servidor', kind: 'L', active: 'N' })).status).toBe(200)
    expect(sqlOf(3)).toMatch(/UPDATE `setes_acme`\.tb_terminal SET/)
    conn.query.mockReset()
    answers([[{ kind: 'L', active: 'S' }]], [[]], [{ affectedRows: 1 }])
    expect((await request(app).delete('/api/terminals/1').set('Authorization', ADMIN)).status).toBe(200)
    expect(sqlOf(2)).toMatch(/SET deleted = 'S'/)
  })
})

describe('ADV-TM-03 (LOW) — descrição invisível (só caracteres de largura zero) é recusada', () => {
  it.each(['​', '​‌‍', ' ​ '])('DTO recusa %j (hoje passa: trim não remove ZWSP/ZWNJ/ZWJ; na colação é igual a "")', (d) => {
    expect(terminalBodyDto.safeParse({ description: d, kind: 'P' }).success).toBe(false)
  })
  it('U+FEFF e NBSP já caem no trim do JS (não é achado — fixa o limite do que o trim cobre)', () => {
    expect(terminalBodyDto.safeParse({ description: '﻿', kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: ' ', kind: 'P' }).success).toBe(false)
  })
  it('POST com descrição só de ZWSP → 400 ancorado em description, sem tocar o banco', async () => {
    answers([[{ id: 5 }]], [[{ nextId: 3 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    const res = await request(app).post('/api/terminals').set('Authorization', ADMIN).send({ description: '​', kind: 'P' })
    expect(res.status).toBe(400)
    expect(res.body.fields.map((f: any) => f.field)).toContain('description')
    expect(conn.query).not.toHaveBeenCalled()
  })
})

// =====================================================================================================================
// Bloco B — fronteiras que o ataque NÃO quebrou (regressão)
// =====================================================================================================================

describe('escopo SEMPRE do JWT — schemaName/institutionId nunca vêm de query ou body', () => {
  it('GET com ?institutionId=&schemaName= de outro estabelecimento: o SQL usa o schema e a institution do token', async () => {
    const res = await request(app).get('/api/terminals?institutionId=5&schemaName=setes_acme&page=1').set('Authorization', OTHER)
    expect(res.status).toBe(200)
    const [listSql, listParams] = q.mock.calls[0]
    expect(listSql).toMatch(/FROM `setes_other`\.tb_terminal t/)
    expect(listSql).not.toMatch(/setes_acme/)
    expect(listParams[0]).toBe(9)
  })
  it('POST com institutionId/schemaName/id no body: ignorados — a institution do token trava, cunha e grava; o id é o cunhado', async () => {
    answers([[{ id: 5 }]], [[{ nextId: 3 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    const res = await request(app).post('/api/terminals').set('Authorization', ADMIN)
      .send({ description: 'Caixa 9', kind: 'P', id: 77, institutionId: 1, schemaName: 'setes_setes', tb_institution_id: 1 })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ ok: true, data: { id: 3 } })
    expect(sqlOf(0)).toMatch(/setes_central\.tb_institution WHERE id = \? FOR UPDATE/); expect(paramsOf(0)).toEqual([5])
    expect(sqlOf(1)).toMatch(/FROM `setes_acme`\.tb_terminal WHERE tb_institution_id = \? FOR UPDATE/); expect(paramsOf(1)).toEqual([5])
    expect(sqlOf(4)).toMatch(/INSERT INTO `setes_acme`\.tb_terminal/)
    expect(paramsOf(4)).toEqual([5, 3, 'Caixa 9', 'P', 'S'])
    expect(JSON.stringify(conn.query.mock.calls)).not.toMatch(/setes_setes|77/)
  })
  it('PUT/DELETE com id de OUTRO estabelecimento no mesmo número: a where leva a institution do token (404 sem vazar)', async () => {
    answers([[{ id: 5 }]], [[]])
    const put = await request(app).put('/api/terminals/42?institutionId=1').set('Authorization', ADMIN).send({ description: 'x', kind: 'P', active: 'S' })
    expect(put.status).toBe(404)
    expect(paramsOf(1)).toEqual([5, 42])
    conn.query.mockReset(); answers([[]])
    const del = await request(app).delete('/api/terminals/42').set('Authorization', OTHER)
    expect(del.status).toBe(404)
    expect(sqlOf(0)).toMatch(/`setes_other`\.tb_terminal/); expect(paramsOf(0)).toEqual([9, 42])
  })
  it('sem token 401; usuário comum 403 em TODAS as rotas (lista, lookup, critérios, detalhe, POST, PUT, DELETE)', async () => {
    expect((await request(app).post('/api/terminals').send({ description: 'x', kind: 'P' })).status).toBe(401)
    for (const [m, path] of [['get', '/api/terminals'], ['get', '/api/terminals/lookup'], ['get', '/api/terminals/search-criteria'],
      ['get', '/api/terminals/1'], ['post', '/api/terminals'], ['put', '/api/terminals/1'], ['delete', '/api/terminals/1']] as const) {
      const res = await (request(app) as any)[m](path).set('Authorization', USER).send({ description: 'x', kind: 'P', active: 'S' })
      expect({ m, path, status: res.status }).toEqual({ m, path, status: 403 })
    }
    expect(q).not.toHaveBeenCalled(); expect(conn.query).not.toHaveBeenCalled()
  })
})

describe('paginação — clamp, nunca 500; COUNT com a MESMA where', () => {
  it('page=0 → 1; pageSize=-1 → 25; pageSize=10000 → 200; page=99999 → offset certo; page=1e21 → teto', async () => {
    const cases: Array<[string, number, number, number]> = [
      ['page=0&pageSize=-1', 1, 25, 0], ['pageSize=10000', 1, 200, 0], ['page=99999', 99999, 25, 2499950],
      ['page=1e21&pageSize=10', 1_000_000, 10, 9_999_990], ['page=abc&pageSize=x', 1, 25, 0],
    ]
    for (const [qs, page, pageSize, offset] of cases) {
      q.mockClear()
      const res = await request(app).get(`/api/terminals?${qs}`).set('Authorization', ADMIN)
      expect({ qs, status: res.status, page: res.body.page, pageSize: res.body.pageSize }).toEqual({ qs, status: 200, page, pageSize })
      const p = q.mock.calls[0][1] as unknown[]
      expect(p.slice(-2)).toEqual([pageSize, offset])
    }
  })
  it('o COUNT repete a where da página (escopo + deleted + filtro + critérios) e não leva LIMIT', async () => {
    await request(app).get('/api/terminals?filter=cai&criteria=' + encodeURIComponent('{"kind":["P"],"paired":false}')).set('Authorization', ADMIN)
    const [listSql, listParams] = q.mock.calls[0]
    const [countSql, countParams] = q.mock.calls[1]
    const whereOf = (s: string) => s.slice(s.indexOf('FROM')).replace(/ORDER BY[\s\S]*$/, '').replace(/\s+/g, ' ').trim()
    expect(whereOf(countSql)).toBe(whereOf(listSql))
    expect(countSql).not.toMatch(/LIMIT/)
    expect(countParams).toEqual(listParams.slice(0, -2))
    expect(listSql).toMatch(/t\.kind IN \(\?\)/); expect(listSql).toMatch(/NOT \(h\.tb_terminal_id IS NOT NULL\)/)
    expect(listParams).toEqual([5, '%cai%', '%cai%', 'P', 25, 0])
  })
})

describe('injeção — tudo por placeholder, metacaracteres do LIKE escapados', () => {
  it("filter com % _ \\ ' ; DROP -- vai em placeholder escapado (lista e lookup); o SQL não muda", async () => {
    const raw = `%_\\'; DROP TABLE tb_terminal; --`
    await request(app).get('/api/terminals').query({ filter: raw }).set('Authorization', ADMIN)
    const [listSql, listParams] = q.mock.calls[0]
    expect(listSql).not.toMatch(/DROP/)
    expect(listParams[1]).toBe(`%\\%\\_\\\\'; DROP TABLE tb\\_terminal; --%`)   // % _ \ escapados (o _ de tb_terminal também)
    q.mockClear()
    await request(app).get('/api/terminals/lookup').query({ filter: '%' }).set('Authorization', ADMIN)
    const [lkSql, lkParams] = q.mock.calls[0]
    expect(lkSql).toMatch(/LIMIT 100/); expect(lkSql).toMatch(/t\.active = 'S'/); expect(lkSql).toMatch(/t\.deleted = 'N'/)
    expect(lkParams).toEqual([5, '%\\%%', '%\\%%'])
  })
  it('criteria: chave fora da lista branca 400; kind ["X"] 422; paired "true" (string) 422; JSON malformado 400; repetido 400; description escapada', async () => {
    const g = (c: string) => request(app).get('/api/terminals').query({ criteria: c }).set('Authorization', ADMIN)
    expect((await g('{"schemaName":"x"}')).body).toMatchObject({ code: 'SEARCH_CRITERIA_INVALID', fields: [{ field: 'schemaName' }] })
    expect((await g('{"kind":["X"]}')).status).toBe(422)
    expect((await g('{"kind":"p"}')).status).toBe(422)
    expect((await g('{"paired":"true"}')).body).toMatchObject({ code: 'SEARCH_CRITERION_INVALID', fields: [{ field: 'paired' }] })
    expect((await g('{"active":1}')).status).toBe(422)
    expect((await g('{')).status).toBe(400)
    expect((await request(app).get('/api/terminals?criteria=%7B%7D&criteria=%7B%7D').set('Authorization', ADMIN)).status).toBe(400)
    expect(q).not.toHaveBeenCalled()
    await g('{"description":"a%b_c"}')
    expect((q.mock.calls[0][1] as unknown[])[3]).toBe('%a\\%b\\_c%')
  })
})

describe('bordas do DTO e do :id', () => {
  it('50 chars + espaços em volta → aceito (trim antes do max); 51 → 400; só espaços/NBSP → 400; kind "p" 400; active boolean 400; tipos errados 400', () => {
    const ok = terminalBodyDto.safeParse({ description: `  ${'a'.repeat(50)}  `, kind: 'P' })
    expect(ok.success && ok.data.description.length).toBe(50)
    expect(terminalBodyDto.safeParse({ description: 'a'.repeat(51), kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: '   ', kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: '  ', kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 'x', kind: 'p' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 'x', kind: 'P', active: true }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 123, kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: ['x'], kind: ['P'] }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 'Açúcar & café — PDV nº 1', kind: 'P' }).success).toBe(true)
  })
  it('POST L com active N nasce livre (A-TM8 revista: o pareamento torna o L real) — veredito da origem sem "outro L?"; body não-JSON → 400', async () => {
    answers([[{ id: 5 }]], [[{ nextId: 2 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    const res = await request(app).post('/api/terminals').set('Authorization', ADMIN).send({ description: 'Srv', kind: 'L', active: 'N' })
    expect(res.status).toBe(201); expect(res.body.data).toEqual({ id: 2 })
    expect(conn.query).toHaveBeenCalledTimes(5)
    const bad = await request(app).post('/api/terminals').set('Authorization', ADMIN).set('Content-Type', 'application/json').send('{"description":')
    expect(bad.status).toBe(400)
  })
  it(':id = 0 → 409 TERMINAL_WEB_RESERVED em GET/PUT/DELETE sem tocar o banco; -1 e abc → 400 INVALID_ID', async () => {
    for (const [m, body] of [['get', undefined], ['put', { description: 'Web', kind: 'P', active: 'S' }], ['delete', undefined]] as const) {
      const res = await (request(app) as any)[m]('/api/terminals/0').set('Authorization', ADMIN).send(body)
      expect({ m, status: res.status, code: res.body.code }).toEqual({ m, status: 409, code: 'TERMINAL_WEB_RESERVED' })
    }
    expect(q).not.toHaveBeenCalled(); expect(conn.query).not.toHaveBeenCalled()
    for (const bad of ['-1', 'abc', '1;DROP']) {
      const res = await request(app).get(`/api/terminals/${encodeURIComponent(bad)}`).set('Authorization', ADMIN)
      expect({ bad, status: res.status, code: res.body.code }).toEqual({ bad, status: 400, code: 'INVALID_ID' })
    }
  })
})

describe('fronteira de leitura — formas do driver', () => {
  it('pairedAt como Date (pool timezone Z) vira parede do estabelecimento; paired null (LEFT JOIN) vira false', async () => {
    const res = await request(app).get('/api/terminals').set('Authorization', ADMIN)
    expect(res.body.data).toEqual([
      { id: 1, description: 'Servidor', kind: 'L', active: 'S', paired: true, pairedAt: '2026-10-21 09:00:00' },
      { id: 2, description: 'Caixa 1',  kind: 'P', active: 'S', paired: false, pairedAt: null },
    ])
    const one = await request(app).get('/api/terminals/1').set('Authorization', ADMIN)
    expect(one.body.data.pairedAt).toBe('2026-10-21 09:00:00')
  })
  it('pareado: PUT que troca o kind e DELETE → 409 TERMINAL_PAIRED; PUT que só renomeia/inativa um PDV pareado passa', async () => {
    answers([[{ id: 5 }]], [[{ kind: 'P', active: 'S' }]], [[{ 1: 1 }]])
    expect((await request(app).put('/api/terminals/2').set('Authorization', ADMIN).send({ description: 'x', kind: 'L', active: 'S' })).body.code).toBe('TERMINAL_PAIRED')
    conn.query.mockReset(); answers([[{ kind: 'P', active: 'S' }]], [[{ 1: 1 }]])
    expect((await request(app).delete('/api/terminals/2').set('Authorization', ADMIN)).body.code).toBe('TERMINAL_PAIRED')
    conn.query.mockReset(); answers([[{ id: 5 }]], [[{ kind: 'P', active: 'S' }]], [[{ 1: 1 }]], [{ affectedRows: 1 }])   // pareado: o PDV ainda renomeia/inativa
    const ren = await request(app).put('/api/terminals/2').set('Authorization', ADMIN).send({ description: 'Caixa 1b', kind: 'P', active: 'N' })
    expect(ren.status).toBe(200)
    expect(paramsOf(3)).toEqual(['Caixa 1b', 'P', 'N', 5, 2])
  })
})
