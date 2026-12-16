/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T5 (mudança 4 — D-CF6: um catálogo, cada API confere a parte que recebe; D-AU5): no catálogo de campos, a tela
// `users` aponta a credencial — `email` e `password` em `tb_user_credential` (o banco da auth-api) no seed 07 e na correção da base viva
// (seed 87) — e o setes-api confere na `users` só `name_company` e `nick_trade` (`USERS_CATALOG_FIELDS`); `email`, `password` e `active`
// são conferidos pela auth-api. Sem a lista, um cliente que apertou `password`/`active` recusaria TODO salvar de usuário (o DTO os recusa
// desde a mudança 2 — eles nunca vêm no corpo).
// O seed mora no repositório `sql`: rodar com `SQL_DIR` apontando o ramo `auth-e7-p2` dele (worktree `D:\Analise\Gestao2027\sql-auth-e7-p2`)
// até a junção na janela.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../modules/users/users.service', () => ({
  __esModule: true,
  createUser: jest.fn(async () => ({ id: 9 })), editUser: jest.fn(async () => undefined),
}))

import * as fs from 'fs'
import * as path from 'path'
import type { Request, Response } from 'express'
import pool from '../shared/db/connection'
import { assertClientRequired } from '../shared/field-config'
import { USERS_CATALOG_FIELDS } from '../modules/users/users.dto'
import { create, update } from '../modules/users/users.controller'
import { createUser, editUser } from '../modules/users/users.service'

const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const read = (f: string) => fs.readFileSync(path.join(SQL_DIR, f), 'utf8').replace(/\r\n/g, '\n')
const seed07 = read('07_interface_fields_seed.sql')
const seed87 = read('87_users_fields_credential.sql')

/** As linhas da tela `users` (id 8 no seed 07 — o id fixo é do 07, que nasceu antes da regra do MAX+1) no catálogo de campos. */
const usersRows = [...seed07.matchAll(/^\s*\(8, '(\w+)',\s*'(\w+)',\s*'(\w+)',\s*'([SN])'/gm)]
  .map(m => ({ fieldName: m[1], tableName: m[2], kind: m[3], required: m[4] as 'S' | 'N' }))

const INSTITUTION = { institutionId: 5, schemaName: 'setes_acme', userId: 41, role: 'admin' }
const PERSON = { nameCompany: 'Fulano de Tal', nickTrade: 'Fulano', email: 'fulano@x.com' }
/** O cliente apertou o que a auth-api confere (o catálogo os deixa 'N'): sem a lista, o setes-api cobraria do corpo que nunca os traz. */
const CLIENT_TIGHTENED = ['password', 'active'].map(fieldName => ({ fieldName, fieldCaption: null, required: 'S', mask: null }))

function call(handler: typeof create, body: unknown, params: Record<string, string> = {}) {
  const out: { status: number; body: any } = { status: 200, body: undefined }
  const res = {
    status(code: number) { out.status = code; return res },
    json(b: unknown) { out.body = b; return res },
  } as unknown as Response
  const req = { body, params, query: {}, institution: INSTITUTION } as unknown as Request
  return handler(req, res).then(() => out)
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(pool.query as jest.Mock).mockImplementation(async (sql: string) => {
    if (/FROM setes_central\.tb_interface WHERE i18n_key = \?/.test(sql)) return [[{ id: 8 }]]
    if (/FROM setes_central\.tb_interface_has_field/.test(sql)) return [usersRows]
    if (/\.tb_institution_has_field/.test(sql)) return [CLIENT_TIGHTENED]
    throw new Error(`SQL inesperado: ${sql}`)
  })
})

describe('seed 07 — a tela users aponta a credencial', () => {
  it('email e password em tb_user_credential; a pessoa em tb_entity; id e active seguem em tb_user', () => {
    expect(usersRows.map(r => [r.fieldName, r.tableName, r.required])).toEqual([
      ['id', 'tb_user', 'S'],
      ['name_company', 'tb_entity', 'S'],
      ['nick_trade', 'tb_entity', 'S'],
      ['email', 'tb_user_credential', 'S'],
      ['password', 'tb_user_credential', 'N'],
      ['active', 'tb_user', 'N'],
    ])
  })

  it('o que o setes-api confere é a PESSOA do catálogo (tb_entity) — a lista do código e o seed não se separam', () => {
    expect([...USERS_CATALOG_FIELDS]).toEqual(usersRows.filter(r => r.tableName === 'tb_entity').map(r => r.fieldName))
    expect(Object.isFrozen(USERS_CATALOG_FIELDS)).toBe(true)
  })
})

describe('seed 87 — a correção da base viva', () => {
  it('só um UPDATE: a tela pela chave (nunca pelo id), os 2 campos nomeados, só o que ainda não aponta a credencial', () => {
    expect(seed87).toMatch(/^USE `setes_central`;$/m)
    expect(seed87).toMatch(/UPDATE `tb_interface_has_field` f\s+JOIN `tb_interface` i ON i\.`id` = f\.`tb_interface_id` AND i\.`i18n_key` = 'users' AND i\.`deleted` = 'N'\s+SET f\.`table_name` = 'tb_user_credential', f\.`updated_at` = NOW\(\)\s+WHERE f\.`field_name` IN \('email', 'password'\)\s+AND f\.`table_name` <> 'tb_user_credential';/)
    const code = seed87.replace(/--.*$/gm, '')
    expect(code.match(/\bUPDATE\b/g)).toHaveLength(1)
    expect(code).not.toMatch(/\b(INSERT|DELETE|REPLACE|TRUNCATE|ALTER|DROP)\b/)
    expect(code).not.toMatch(/tb_interface_id`?\s*=\s*\d|`id`\s*=\s*\d/)                     // nunca id fixo
  })

  it('a conferência do fim FALHA ALTO (molde do 86): tela viva e única, os 2 campos na credencial, nenhum vivo fora dela', () => {
    expect(seed87).toMatch(/SET @seed87_bad := \(/)
    expect(seed87).toMatch(/2 - COUNT\(DISTINCT f\.`field_name`\)[\s\S]*?f\.`table_name` = 'tb_user_credential'/)
    expect(seed87).toMatch(/SELECT COUNT\(\*\)[\s\S]*?f\.`table_name` <> 'tb_user_credential'/)
    expect(seed87).toMatch(/IF\(@seed87_bad = 0, 'DO 0', 'SELECT 1 FROM `SEED87_FALHOU_[\w]+`'\)/)
    expect(seed87).toMatch(/PREPARE seed87_check FROM @seed87_check;\nEXECUTE seed87_check;\nDEALLOCATE PREPARE seed87_check;/)
  })
})

describe('o salvar de users confere só name_company e nick_trade (o motor real, com o catálogo do seed 07)', () => {
  it('o cenário existe: sem a lista, o cliente que apertou password/active recusaria o salvar com 400 REQUIRED_FIELDS', async () => {
    const err = await assertClientRequired(INSTITUTION as never, 'users', PERSON).catch(e => e)
    expect([err?.statusCode, err?.code]).toEqual([400, 'REQUIRED_FIELDS'])
    expect(err.fields.map((f: { field: string }) => f.field).sort()).toEqual(['active', 'password'])
  })

  it('POST sem password/active: 201 (não é REQUIRED_FIELDS) e o service recebe a pessoa', async () => {
    const out = await call(create, PERSON)
    expect([out.status, out.body]).toEqual([201, { ok: true, data: { id: 9 } }])
    expect((createUser as jest.Mock).mock.calls[0][1]).toEqual(PERSON)
  })

  it('PUT sem password/active: 200 e o service recebe a pessoa', async () => {
    const out = await call(update, PERSON, { id: '9' })
    expect([out.status, out.body]).toEqual([200, { ok: true }])
    expect((editUser as jest.Mock).mock.calls[0].slice(1)).toEqual([9, PERSON])
  })

  it('a lista é um filtro, não um desligar: um campo DELA apertado pelo cliente (catálogo em N) ainda é cobrado do corpo', async () => {
    const loose = usersRows.map(r => r.fieldName === 'nick_trade' ? { ...r, required: 'N' as const } : r)
    ;(pool.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (/FROM setes_central\.tb_interface WHERE i18n_key = \?/.test(sql)) return [[{ id: 8 }]]
      if (/FROM setes_central\.tb_interface_has_field/.test(sql)) return [loose]
      if (/\.tb_institution_has_field/.test(sql)) return [[...CLIENT_TIGHTENED, { fieldName: 'nick_trade', fieldCaption: null, required: 'S', mask: null }]]
      throw new Error(`SQL inesperado: ${sql}`)
    })
    const other = { ...INSTITUTION, institutionId: 6 }                                      // outra chave do cache do motor
    const err = await assertClientRequired(other as never, 'users', { nameCompany: 'Fulano' }, {}, USERS_CATALOG_FIELDS).catch(e => e)
    expect([err?.statusCode, err?.code, err?.fields?.map((f: { field: string }) => f.field)]).toEqual([400, 'REQUIRED_FIELDS', ['nickTrade']])
  })
})
