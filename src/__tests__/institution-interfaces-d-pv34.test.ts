/// <reference types="jest" />
// D-PV35/D-PV37/D-PV38 (Valdo 2026-10-20 — prompt_privilegios_interfaces.md): a LEITURA do vínculo estabelecimento × interfaces — a porta
// delegada lista só as VENDÁVEIS; a própria Setes é UM predicado (`isOwnVendorInstitution`) na lista e na leitura (403).
// setes-api:AUTH.E7.P2 (D-AU25, 2026-12-14): a ESCRITA da licença (a marca da D-PV34 nas duas portas, a recusa das estruturais e das não
// vendáveis da D-PV35, e as estruturais do onboarding) saiu do setes-api — a licença é gravada pela auth-api; os PUT das duas portas = 404.
import request from 'supertest'
import { bearer } from '../test-setup/test-token'

jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/errors/crash.repository', () => ({ __esModule: true, newCrashRef: jest.fn(() => 'REF'), recordCrash: jest.fn().mockResolvedValue(undefined) }))
jest.mock('../feature-flags/flag.service', () => ({ __esModule: true, isModuleEnabled: jest.fn().mockResolvedValue(true), invalidateCache: jest.fn() }))

import pool from '../shared/db/connection'
import { accessAnswer, AccessModel } from '../test-setup/access-model'
import { PRIVILEGE_NAME_BY_ID } from '../shared/access'
import { isOwnVendorInstitution, SETES_INSTITUTION_ID } from '../shared/institution-interfaces'
import { SETES_INSTITUTION_ID as FROM_ROLES, isOwnVendorInstitution as predicateFromRoles } from '../shared/auth/roles'
import app from '../app'

const q = (pool as any).query as jest.Mock
/** catálogo do dublê: id → { k, kind, g } */
const CAT: Record<number, { k: string; kind: string; g: string | null }> = {
  9: { k: 'customers', kind: 'T', g: 'Registers' }, 18: { k: 'partnerships', kind: 'R', g: 'Registers' },
  42: { k: 'users', kind: 'T', g: 'Sistema' }, 10: { k: 'interface-configs', kind: 'T', g: 'Sistema' },
  41: { k: 'institution-interfaces', kind: 'T', g: 'Super' }, 1: { k: 'institutions', kind: 'T', g: 'Super' },
}
let linked: Set<string>                                       // `${schema}:${institutionId}:${interfaceId}` vivos
let granted: Set<string>                                      // `${schema}:${userId}:${privilegeId}` na 41

/** O vínculo vivo (`vw_user_link`) de cada usuário × institution do teste. */
const LINKS: Record<string, 'super' | 'admin' | 'user'> = { '1:1': 'super', '9:1': 'user', '30:7': 'admin' }
const SCHEMA_OF: Record<number, string> = { 1: 'setes_setes', 7: 'setes_cliente' }
/** O que as views do veredito veem: o contrato = as marcas vivas (`linked`); a concessão na delegável = `granted`. */
function modelFor(userId: number, institutionId: number): AccessModel | null {
  const profile = LINKS[`${userId}:${institutionId}`]
  const schema = SCHEMA_OF[institutionId]
  if (!profile || !schema) return null
  const contracted = [...linked].filter(l => l.startsWith(`${schema}:${institutionId}:`))
    .map(l => CAT[Number(l.split(':')[2])]?.k).filter((k): k is string => !!k)
  const verbs = [...granted].filter(g => g.startsWith(`${schema}:${userId}:`)).map(g => PRIVILEGE_NAME_BY_ID[Number(g.split(':')[2])])
  return { profile, vendor: institutionId === 1, contracted, granted: { 'institution-interfaces': verbs } }
}

beforeEach(() => {
  jest.clearAllMocks()
  linked = new Set(['setes_cliente:7:9']); granted = new Set()
  q.mockImplementation(async (sql: string, params: any[] = []) => {
    // o veredito (costura A1): as views respondidas pelo dublê — vínculo, contrato (`linked`) e concessão na delegável (`granted`)
    const a = accessAnswer(sql, params, modelFor)
    if (a) return [a, []]
    if (/SELECT id, i18n_key AS k, kind, group_default AS groupDefault\s+FROM setes_central\.tb_interface WHERE id = \?/.test(sql)) {
      const c = CAT[Number(params[0])]
      return [c ? [{ id: Number(params[0]), k: c.k, kind: c.kind, groupDefault: c.g }] : []]
    }
    if (/SELECT schema_name AS schemaName/.test(sql)) return [[{ schemaName: Number(params[0]) === 1 ? 'setes_setes' : Number(params[0]) === 7 ? 'setes_cliente' : null }].filter(r => r.schemaName)]
    if (/LEFT JOIN `setes_\w+`\.tb_institution_has_interface/.test(sql)) {
      return [[{ id: 9, description: 'Clientes', groupDefault: 'Registers', kind: 'T', granted: 1, _sql: sql, _params: params }]]
    }
    if (/FROM setes_central\.tb_institution i\s+INNER JOIN setes_central\.tb_entity/.test(sql) && /LIMIT/.test(sql)) return [[{ id: 7, name: 'Cliente X', active: 'S' }]]
    if (/COUNT\(\*\) AS total/.test(sql)) return [[{ total: 1 }]]
    return [[]]
  })
})

const SUPER = bearer({ institutionId: 1, userId: 1, role: 'super', schemaName: 'setes_setes' })
const SETES_USER = bearer({ institutionId: 1, userId: 9, role: 'user', schemaName: 'setes_setes' })

describe('D-PV37 — a própria Setes é UMA constante/predicado (re-exportados pela peça do vínculo)', () => {
  it('a peça re-exporta a constante e o predicado de roles.ts — a troca pelo grupo é um ato só', () => {
    expect(SETES_INSTITUTION_ID).toBe(FROM_ROLES)
    expect(isOwnVendorInstitution).toBe(predicateFromRoles)
    expect([isOwnVendorInstitution(1), isOwnVendorInstitution(7), isOwnVendorInstitution(null), isOwnVendorInstitution(undefined)]).toEqual([true, false, false, false])
  })
})

describe('D-PV35 — a porta delegada lista só as vendáveis', () => {
  beforeEach(() => { granted = new Set(['setes_setes:9:6', 'setes_setes:9:2']) })
  it('a lista da porta delegada vem com o filtro de vendáveis no SQL (a tela da Setes não aparece — marca vendor_only, MENU.E3.P6); a do Super em /api/admin, sem filtro', async () => {
    const r = await request(app).get('/api/institution-interfaces/7').set('Authorization', SETES_USER)
    expect(r.status).toBe(200)
    const sql = String(r.body.data[0]._sql)
    expect(sql).toMatch(/i\.kind IN \('T', 'R'\)/)
    expect(sql).toMatch(/i\.vendor_only = 'N'/)
    expect(r.body.data[0]._params).toEqual([7])
    const a = await request(app).get('/api/admin/institutions/7/interfaces').set('Authorization', SUPER)
    expect(String(a.body.data[0]._sql)).not.toMatch(/i\.kind IN/)
  })
})

describe('D-PV38 — a própria Setes: um predicado na lista e na leitura', () => {
  beforeEach(() => { granted = new Set(['setes_setes:9:6', 'setes_setes:9:2']) })
  it('o liberado NÃO lê o vínculo da Setes (403 SETES_INTERFACES_SUPER_ONLY) e a lista a esconde; o Super lê', async () => {
    const r = await request(app).get('/api/institution-interfaces/1').set('Authorization', SETES_USER)
    expect([r.status, r.body.code]).toEqual([403, 'SETES_INTERFACES_SUPER_ONLY'])
    await request(app).get('/api/institution-interfaces').set('Authorization', SETES_USER)
    const listSql = q.mock.calls.find(c => /FROM setes_central\.tb_institution i\s+INNER JOIN/.test(String(c[0])) && /LIMIT/.test(String(c[0])))!
    expect(listSql[1].slice(0, 2)).toEqual([1, 1])
    expect((await request(app).get('/api/institution-interfaces/1').set('Authorization', SUPER)).status).toBe(200)
  })
})

describe('AUTH.E7.P2 — a licença não se grava mais pelo setes-api', () => {
  it('o PUT da marca saiu das duas portas (delegada e /api/admin): 404, nenhum SQL de escrita', async () => {
    for (const url of ['/api/institution-interfaces/7/interfaces/9', '/api/admin/institutions/7/interfaces/9']) {
      const r = await request(app).put(url).set('Authorization', SUPER).send({ linked: true })
      expect([url, r.status]).toEqual([url, 404])
    }
    expect(q.mock.calls.filter(c => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(String(c[0])))).toEqual([])
  })
})
