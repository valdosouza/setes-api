/// <reference types="jest" />
// setes-api:AUTH.E7.P2 (D-AU25/D-AU33, 2026-12-14) — o cadastro de usuário daqui grava só a PESSOA (nome) e o e-mail de LOGIN (grupo 2,
// que a 2ª chamada do `admitUser` da auth-api confere). A senha, o "ativo" e o vínculo (estabelecimento e perfil) são da auth-api: o DTO
// os RECUSA com 400 VALIDATION_FAILED no campo — nunca descartados em silêncio (o app acharia que gravou). Substitui o teste da D-PV48
// (1ª senha pelo cadastro) e da D-PV58 (VISUALIZAR junto de todo verbo na concessão), que eram de escritas que saíram.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/field-config', () => ({ __esModule: true, assertClientRequired: jest.fn(async () => undefined) }))
jest.mock('../modules/users/users.service', () => ({
  __esModule: true,
  createUser: jest.fn(async () => ({ id: 9 })), editUser: jest.fn(async () => undefined),
}))

import type { Request, Response } from 'express'
import { userCreateDto, userUpdateDto } from '../modules/users/users.dto'
import { institutionCreateDto } from '../modules/institutions/institutions.dto'
import { create, update } from '../modules/users/users.controller'
import { createUser, editUser } from '../modules/users/users.service'

const PERSON = { nameCompany: 'Fulano de Tal', nickTrade: 'Fulano', email: 'fulano@x.com' }
const REFUSED: Array<[string, unknown]> = [
  ['password', 'SenhaNova#2026'], ['password', null], ['active', 'S'], ['institutionId', 7], ['kind', 'admin'],
]

function call(handler: typeof create, body: unknown, params: Record<string, string> = {}) {
  const out: { status: number; body: any } = { status: 200, body: undefined }
  const res = {
    status(code: number) { out.status = code; return res },
    json(b: unknown) { out.body = b; return res },
  } as unknown as Response
  const req = {
    body, params, query: {},
    institution: { institutionId: 5, schemaName: 'setes_acme', userId: 41, role: 'admin' },
  } as unknown as Request
  return handler(req, res).then(() => out)
}

beforeEach(() => jest.clearAllMocks())

describe('o DTO do cadastro de usuário (POST e PUT)', () => {
  it('a pessoa e o e-mail de login passam — e só eles chegam ao service', () => {
    for (const dto of [userCreateDto, userUpdateDto]) {
      expect(dto.parse(PERSON)).toEqual(PERSON)
    }
  })

  it.each(REFUSED)('o campo %s (valor %p) é recusado no próprio campo, com a mensagem de que é da auth-api', (field, value) => {
    for (const dto of [userCreateDto, userUpdateDto]) {
      const r = dto.safeParse({ ...PERSON, [field]: value })
      expect(r.success).toBe(false)
      if (r.success) continue
      expect(r.error.issues.map(i => [i.path.join('.'), i.message]))
        .toEqual([[field, 'Gravado pela auth-api (AUTH.E7.P2) — não se envia ao setes-api']])
    }
  })

  it('o e-mail segue obrigatório no corpo (D-AU33: o setes-api grava o e-mail do grupo LOGIN)', () => {
    const { email: _e, ...noEmail } = PERSON
    void _e
    expect(userCreateDto.safeParse(noEmail).success).toBe(false)
    expect(userUpdateDto.safeParse(noEmail).success).toBe(false)
  })
})

// setes-api:AUTH.E7.P3 (T1): as duas provas que só existiam em testes do login que saíram (o teste da política de senha da D-EA5,
// `:160-161`, e o `adversarial-onda3-gate.test.ts:142-143`, na árvore do 9caec72).
describe('provas que vieram dos testes do login', () => {
  it('o onboarding do estabelecimento não lê o `admin` (AUTH.E7.P2): nenhum erro no campo', () => {
    const r = institutionCreateDto.safeParse({ admin: { ...PERSON, password: 'abc12' } })
    expect((r.success ? [] : r.error.issues).filter(i => i.path[0] === 'admin')).toEqual([])
  })

  it('o e-mail com dois @ cai no DTO', () => {
    const r = userCreateDto.safeParse({ ...PERSON, email: 'a@b@c.com' })
    expect(r.success).toBe(false)
    if (r.success) return
    expect(r.error.issues.some(i => i.path[0] === 'email')).toBe(true)
  })
})

describe('as rotas respondem 400 VALIDATION_FAILED e nada chega ao service', () => {
  it.each(REFUSED)('POST com %s → 400 no campo, createUser não é chamado', async (field, value) => {
    const r = await call(create, { ...PERSON, [field]: value })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: 'VALIDATION_FAILED', fields: [{ field }] })
    expect(createUser).not.toHaveBeenCalled()
  })

  it.each(REFUSED)('PUT com %s → 400 no campo, editUser não é chamado', async (field, value) => {
    const r = await call(update, { ...PERSON, [field]: value }, { id: '9' })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: 'VALIDATION_FAILED', fields: [{ field }] })
    expect(editUser).not.toHaveBeenCalled()
  })

  it('o corpo só com a pessoa e o e-mail grava: POST 201 com o id do ator, PUT 200', async () => {
    const c = await call(create, PERSON)
    expect([c.status, c.body]).toEqual([201, { ok: true, data: { id: 9 } }])
    expect((createUser as jest.Mock).mock.calls[0][1]).toEqual(PERSON)
    const u = await call(update, PERSON, { id: '9' })
    expect([u.status, u.body]).toEqual([200, { ok: true }])
    expect((editUser as jest.Mock).mock.calls[0].slice(1)).toEqual([9, PERSON])
  })
})
