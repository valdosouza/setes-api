/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T6 (mudança 9 — ficha §6 item 9; D-AU35, D-AU41): as views do veredito POR SCHEMA são o TEXTO da auth-api
// (`auth-api/access-views` · `tenantViewStatements`), aplicado pelo runner a cada execução — também sem migration pendente — e conferido
// no boot pelas colunas do CONTRATO (`VIEW_COLUMNS`). Sem banco: o pool de migração e o do app são dublados. O texto renderizado com o
// nome de produção é o do vetor do pacote 0.6.0 (`auth-api/access-views-vector.json`); a prova no motor é a ao vivo
// (`auth-e7-p2-tenant-views.live.test.ts`).
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))

import fs from 'fs'
import path from 'path'
import { tenantViewStatements, centralViewStatements, VIEW_COLUMNS } from 'auth-api/access-views'
import vector from 'auth-api/access-views-vector.json'
import pool from '../shared/db/connection'
import { assertAccessSchemaViews, GRANT_BY_INSTITUTION } from '../shared/access'

const SQL_DIR = path.resolve(__dirname, '..', 'migrations', 'sql')
const FILES = fs.readdirSync(SQL_DIR).filter(f => f.endsWith('.sql')).sort().map(file => {
  const [version, ...rest] = file.replace('.sql', '').split('_')
  return { version, name: rest.join('_'), file }
})
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

describe('o runner aplica o texto da auth-api a cada execução (T6)', () => {
  const executed: string[] = []
  let applied: { version: string; name: string }[] = []
  const conn = { query: jest.fn(async (sql: string) => { executed.push(sql); return [[]] }), release: jest.fn() }
  const fakePool = { getConnection: jest.fn(async () => conn), query: jest.fn(async () => [[]]) }
  let runner: typeof import('../migrations/runner')
  beforeAll(() => {
    jest.isolateModules(() => {
      jest.doMock('../migrations/migration-pool', () => ({ __esModule: true, migrationPool: () => fakePool }))
      jest.doMock('../migrations/repository', () => ({
        __esModule: true, getAppliedMigrationRows: jest.fn(async () => applied), recordMigration: jest.fn(async () => undefined),
      }))
      runner = require('../migrations/runner')
    })
  })
  beforeEach(() => { executed.length = 0; applied = FILES.map(f => ({ version: f.version, name: f.name })); jest.clearAllMocks() })

  it('o texto do runner com o nome de produção É o do vetor do pacote (sha256 inclusive) — sem DEFINER: o dono é a conta de migração', () => {
    const tenant = (vector as unknown as { tenant: { sql: string; sha256: string }[] }).tenant
    expect(tenantViewStatements({ central: runner.CENTRAL_DB })).toEqual(tenant.map(t => t.sql))
    expect(runner.CENTRAL_DB).toBe('setes_central')
    expect(tenant.map(t => t.sql).filter(s => /\bDEFINER\s*=/.test(s))).toEqual([])
  })

  it('o texto do central que a janela aplica (additive e window, com os nomes e a conta do vetor) é o do vetor — a mesma versão do pacote', () => {
    const v = vector as unknown as { names: { central: string; auth: string; definer: string }; central_additive: { sql: string }[]; central_window: { sql: string }[] }
    const n = { central: v.names.central, auth: v.names.auth, definer: v.names.definer }
    expect(centralViewStatements({ ...n, stage: 'additive' })).toEqual(v.central_additive.map(x => x.sql))
    expect(centralViewStatements({ ...n, stage: 'window' })).toEqual(v.central_window.map(x => x.sql))
    expect([v.names.central, v.names.auth]).toEqual(['setes_central', 'auth_api'])
  })

  it('sem migration pendente: as views do pacote são aplicadas mesmo assim, por último, dentro do schema (CREATE OR REPLACE)', async () => {
    await runner.runMigrationsForSchema('setes_alpha')
    const views = tenantViewStatements({ central: 'setes_central' })
    expect(executed.slice(-views.length)).toEqual(views)
    expect(executed.map(norm)).toContain('USE `setes_alpha`')
    expect(views.filter(v => /^CREATE OR REPLACE SQL SECURITY DEFINER VIEW `vw_user_(reach|access)` AS/.test(v))).toHaveLength(2)
    expect(conn.release).toHaveBeenCalledTimes(1)
  })

  it('com migration pendente: a migration roda ANTES e as views do pacote vêm depois dela (o texto do pacote vence o da 075/076)', async () => {
    const last = FILES[FILES.length - 1]
    applied = FILES.slice(0, -1).map(f => ({ version: f.version, name: f.name }))
    await runner.runMigrationsForSchema('setes_alpha')
    const statements = runner.splitStatements(fs.readFileSync(path.join(SQL_DIR, last.file), 'utf8'))
    const views = tenantViewStatements({ central: 'setes_central' })
    const lastOfMigration = executed.lastIndexOf(statements[statements.length - 1])
    expect(lastOfMigration).toBeGreaterThan(-1)
    expect(executed.slice(lastOfMigration + 1)).toEqual(views)
  })

  it('o central da suíte ao vivo (descartável) troca só o banco lido; nome fora da regra da auth-api é recusado ANTES de qualquer view', async () => {
    await runner.runMigrationsForSchema('setes_adv_e7p2_tv', { central: 'auth_api_adv_e7p2' })
    const views = executed.slice(-3)
    expect(views).toEqual(tenantViewStatements({ central: 'auth_api_adv_e7p2' }))
    expect(views.join('\n')).not.toMatch(/setes_central/)
    expect(views.join('\n')).toMatch(/`auth_api_adv_e7p2`\.`vw_user_link`/)
    executed.length = 0
    await expect(runner.runMigrationsForSchema('setes_alpha', { central: 'setes_setes' })).rejects.toThrow(/AUTH_CENTRAL_DB inválido/)
    expect(executed.filter(s => /VIEW/.test(s))).toEqual([])
    expect(conn.release).toHaveBeenCalled()
  })
})

describe('o boot confere as views por schema pelas colunas do CONTRATO da auth-api (T6)', () => {
  const query = (pool as unknown as { query: jest.Mock }).query
  const asked: string[] = []
  beforeEach(() => {
    asked.length = 0
    query.mockReset()
    query.mockImplementation(async (sql: string) => {
      asked.push(norm(sql))
      if (/FROM setes_central\.tb_institution/.test(sql)) return [[{ schema_name: 'setes_alpha' }]]
      if (/information_schema\.VIEWS/.test(sql)) return [[{ d: 'select ... where `g`.`tb_institution_id` = `r`.`tb_institution_id` ...' }]]
      return [[]]
    })
  })

  it('o SELECT de cada view é o das colunas de VIEW_COLUMNS, na ordem', async () => {
    await expect(assertAccessSchemaViews()).resolves.toBe('1 schema(s)')
    for (const view of ['vw_user_reach', 'vw_user_access']) {
      expect(asked).toContain(`SELECT ${VIEW_COLUMNS[view].join(', ')} FROM \`setes_alpha\`.${view} LIMIT 0`)
    }
  })

  it('a linha da D-GE3 (concessão pela institution) está no texto do pacote — a conferência do boot segue valendo', () => {
    const access = tenantViewStatements({ central: 'setes_central' }).find(s => /`vw_user_access`/.test(s))!
    // o texto-fonte (sem os parênteses e aliases que o MariaDB acrescenta ao guardar): g.`tb_institution_id` = r.`tb_institution_id`
    expect(access).toMatch(/g\.`tb_institution_id` = r\.`tb_institution_id`/)
    expect(GRANT_BY_INSTITUTION.test('`g`.`tb_institution_id` = `r`.`tb_institution_id`')).toBe(true)
  })

  it('a view faltando num schema reprova com a mensagem que aponta o runner e o pacote', async () => {
    query.mockImplementation(async (sql: string) => {
      if (/FROM setes_central\.tb_institution/.test(sql)) return [[{ schema_name: 'setes_alpha' }]]
      if (/vw_user_access LIMIT 0/.test(sql)) throw Object.assign(new Error('não existe'), { errno: 1146, code: 'ER_NO_SUCH_TABLE' })
      if (/information_schema\.VIEWS/.test(sql)) return [[{ d: '`g`.`tb_institution_id` = `r`.`tb_institution_id`' }]]
      return [[]]
    })
    await expect(assertAccessSchemaViews()).rejects.toThrow(/setes_alpha\.vw_user_access .*o runner não aplicou .*auth-api\/access-views/)
  })
})
