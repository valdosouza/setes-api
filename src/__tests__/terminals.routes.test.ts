/// <reference types="jest" />
// Rotas do módulo terminals pelo app REAL (gateway + guardas — frente tb_terminal, onda 0): adminGuard (D-TM14 — usuário comum 403,
// admin passa, super passa), envelope paginado da lista com o instante do pareamento na hora do ESTABELECIMENTO (PADROES §10),
// 409 tipados da peça na fronteira, 400 do DTO com fields[], o 0 reservado (D-TM16). Banco e flags mockados na fronteira.
import request from 'supertest'
import { testToken } from '../test-setup/test-token'

jest.mock('../shared/db/connection', () => ({
  __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({
  __esModule: true, newCrashRef: jest.fn(() => 'REFTM'), recordCrash: jest.fn().mockResolvedValue(undefined),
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
import { isModuleEnabled } from '../feature-flags/flag.service'
import { resetSourceKindProbe } from '../shared/terminal'
import app from '../app'

const q = (pool as any).query as jest.Mock
const conn = { beginTransaction: jest.fn(), query: jest.fn(), commit: jest.fn(), rollback: jest.fn().mockResolvedValue(undefined), release: jest.fn() }
const USER  = `Bearer ${testToken({ institutionId: 5, userId: 7, role: 'user',  schemaName: 'setes_acme' })}`
const ADMIN = `Bearer ${testToken({ institutionId: 5, userId: 7, role: 'admin', schemaName: 'setes_acme' })}`
const SUPER = `Bearer ${testToken({ institutionId: 1, userId: 1, role: 'super', schemaName: 'setes_setes' })}`

const rows = [
  { id: 1, description: 'Servidor', kind: 'L', active: 'S', paired: 1, pairedAt: '2026-10-21 12:00:00' },
  { id: 2, description: 'Caixa 1',  kind: 'P', active: 'S', paired: 0, pairedAt: null },
]

beforeEach(() => {
  jest.clearAllMocks(); resetSourceKindProbe()
  ;((pool as any).getConnection as jest.Mock).mockResolvedValue(conn)
  ;(isModuleEnabled as jest.Mock).mockResolvedValue(true)
  q.mockImplementation(async (sql: string) => {
    if (/SELECT COUNT\(\*\) AS total/.test(sql)) return [[{ total: 2 }]]
    if (/LIMIT 100/.test(sql)) return [[{ id: 2, name: 'Caixa 1', kind: 'P', active: 'S' }]]   // lookup
    if (/FROM `setes_\w+`\.tb_terminal t/.test(sql) && /WHERE t\.tb_institution_id = \? AND t\.id = \?/.test(sql)) return [[rows[0]]]
    if (/FROM `setes_\w+`\.tb_terminal t/.test(sql)) return [rows]
    throw new Error(`SQL inesperado: ${sql.slice(0, 90)}`)
  })
})

describe('guarda e montagem (D-TM14)', () => {
  it('usuário comum: 403 do adminGuard; admin e super passam', async () => {
    expect((await request(app).get('/api/terminals').set('Authorization', USER)).status).toBe(403)
    expect((await request(app).get('/api/terminals').set('Authorization', ADMIN)).status).toBe(200)
    expect((await request(app).get('/api/terminals').set('Authorization', SUPER)).status).toBe(200)
  })
  it('sem JWT: 401; flag do módulo desligada para o admin: 403', async () => {
    expect((await request(app).get('/api/terminals')).status).toBe(401)
    ;(isModuleEnabled as jest.Mock).mockResolvedValue(false)
    expect((await request(app).get('/api/terminals').set('Authorization', ADMIN)).status).toBe(403)
  })
})

describe('leitura', () => {
  it('GET /api/terminals: envelope paginado; paired boolean; pairedAt na hora do ESTABELECIMENTO (UTC 12:00 → 09:00 em SP)', async () => {
    const res = await request(app).get('/api/terminals?page=1&pageSize=10').set('Authorization', ADMIN)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, page: 1, pageSize: 10, total: 2 })
    expect(res.body.data).toEqual([
      { id: 1, description: 'Servidor', kind: 'L', active: 'S', paired: true, pairedAt: '2026-10-21 09:00:00' },
      { id: 2, description: 'Caixa 1',  kind: 'P', active: 'S', paired: false, pairedAt: null },
    ])
  })
  it('GET /api/terminals/search-criteria sem expressão; GET /lookup = { id, name, kind, active }', async () => {
    const c = await request(app).get('/api/terminals/search-criteria').set('Authorization', ADMIN)
    expect(c.status).toBe(200)
    expect(c.body.data.map((d: any) => d.key)).toEqual(['description', 'kind', 'active', 'paired'])
    expect(c.body.data.some((d: any) => 'expr' in d)).toBe(false)
    const l = await request(app).get('/api/terminals/lookup?filter=cai').set('Authorization', ADMIN)
    expect(l.body).toEqual({ ok: true, data: [{ id: 2, name: 'Caixa 1', kind: 'P', active: 'S' }] })
  })
  it('GET /api/terminals/:id: detalhe; 0 = 409 TERMINAL_WEB_RESERVED; id inválido = 400', async () => {
    const one = await request(app).get('/api/terminals/1').set('Authorization', ADMIN)
    expect(one.body).toMatchObject({ ok: true, data: { id: 1, paired: true, pairedAt: '2026-10-21 09:00:00' } })
    const web = await request(app).get('/api/terminals/0').set('Authorization', ADMIN)
    expect(web.status).toBe(409)
    expect(web.body).toMatchObject({ code: 'TERMINAL_WEB_RESERVED', fields: [{ field: 'id' }] })
    expect((await request(app).get('/api/terminals/abc').set('Authorization', ADMIN)).status).toBe(400)
  })
})

describe('escrita', () => {
  it('POST: 400 do DTO com fields[] (kind W não é escolha); 201 com o número cunhado', async () => {
    const bad = await request(app).post('/api/terminals').set('Authorization', ADMIN).send({ description: 'Web', kind: 'W' })
    expect(bad.status).toBe(400)
    expect(bad.body.fields.map((f: any) => f.field)).toContain('kind')

    conn.query
      .mockResolvedValueOnce([[{ id: 5 }]])          // trava da institution
      .mockResolvedValueOnce([[{ nextId: 3 }]])      // MAX+1
      .mockResolvedValueOnce([[{ n: 0 }]])           // sonda source_kind
      .mockResolvedValueOnce([[{ hasKey: 1 }]])      // origem L
      .mockResolvedValueOnce([{ affectedRows: 1 }])  // INSERT
    const ok = await request(app).post('/api/terminals').set('Authorization', ADMIN).send({ description: 'Caixa 2', kind: 'P' })
    expect(ok.status).toBe(201)
    expect(ok.body).toEqual({ ok: true, data: { id: 3 } })
    expect(conn.commit).toHaveBeenCalled()
  })
  it('POST em estabelecimento nativo web: 409 TERMINAL_KIND_NOT_ALLOWED ancorado em kind', async () => {
    conn.query
      .mockResolvedValueOnce([[{ id: 5 }]]).mockResolvedValueOnce([[{ nextId: 1 }]])
      .mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ hasKey: 0 }]])
    const res = await request(app).post('/api/terminals').set('Authorization', ADMIN).send({ description: 'Caixa 1', kind: 'P' })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'TERMINAL_KIND_NOT_ALLOWED', fields: [{ field: 'kind' }] })
    expect(conn.rollback).toHaveBeenCalled()
  })
  it('PUT /:id: pareado não troca de kind (409 TERMINAL_PAIRED); DELETE /:id pareado (409); DELETE 0 (409 WEB_RESERVED)', async () => {
    conn.query
      .mockResolvedValueOnce([[{ id: 5 }]])                        // trava institution
      .mockResolvedValueOnce([[{ kind: 'P', active: 'S' }]])       // linha
      .mockResolvedValueOnce([[{ 1: 1 }]])                         // holder vivo
    const put = await request(app).put('/api/terminals/2').set('Authorization', ADMIN).send({ description: 'x', kind: 'L', active: 'S' })
    expect(put.status).toBe(409)
    expect(put.body.code).toBe('TERMINAL_PAIRED')

    conn.query.mockResolvedValueOnce([[{ kind: 'P', active: 'S' }]]).mockResolvedValueOnce([[{ 1: 1 }]])
    const del = await request(app).delete('/api/terminals/2').set('Authorization', ADMIN)
    expect(del.status).toBe(409)
    expect(del.body.code).toBe('TERMINAL_PAIRED')

    const web = await request(app).delete('/api/terminals/0').set('Authorization', ADMIN)
    expect(web.status).toBe(409)
    expect(web.body.code).toBe('TERMINAL_WEB_RESERVED')
  })
  it('DELETE /:id livre: 200 e soft delete; inexistente: 404', async () => {
    conn.query.mockResolvedValueOnce([[{ kind: 'P', active: 'S' }]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ affectedRows: 1 }])
    expect((await request(app).delete('/api/terminals/2').set('Authorization', ADMIN)).body).toEqual({ ok: true })
    expect(String(conn.query.mock.calls[2][0])).toMatch(/SET deleted = 'S'/)
    conn.query.mockResolvedValueOnce([[]])
    expect((await request(app).delete('/api/terminals/9').set('Authorization', ADMIN)).status).toBe(404)
  })
})
