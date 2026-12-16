/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T3 (mudança 5, parte A — P-1, P-7, P-10): DOIS pools no processo. A conta de MIGRAÇÃO (`DB_MIGRATION_USER`) roda o
// runner (o `CREATE SCHEMA` e o GRANT do schema novo à conta do app), a conferência dos gatilhos da F2a e os scripts de banco; sem ela o
// setes-api NÃO sobe — nunca cai para `DB_USER`. Aqui: a conta conferida, o pool real recusado em teste de unidade, o GRANT do schema de
// cliente (texto e momento), e a cerca — os nomes `DB_MIGRATION_*` só em `src/migrations/`, só dois pools no `src`, o runner sem a conta
// do app e os quatro scripts de banco da ficha pela conta de migração.
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))

import fs from 'fs'
import path from 'path'
import { migrationAccount, migrationPool, assertMigrationAccount } from '../migrations/migration-pool'
import { tenantGrantStatement, TENANT_SCHEMA_PRIVILEGES, APP_ACCOUNT_USER, APP_ACCOUNT_EXISTS_SQL, planTenantGrants } from '../migrations/tenant-grant'

const SRC = path.resolve(__dirname, '..')
const ROOT = path.resolve(SRC, '..')
const rel = (p: string) => path.relative(SRC, p).split(path.sep).join('/')
function productionFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return ['__tests__', 'test-setup'].includes(rel(p)) || rel(p) === 'migrations/sql' ? [] : productionFiles(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}
const read = (p: string) => fs.readFileSync(p, 'utf8')

describe('a conta de migração (migrationAccount)', () => {
  const env = (o: Record<string, string>) => ({ DB_USER: 'setes_api', ...o }) as NodeJS.ProcessEnv
  it('presente, com senha e diferente da do app: passa', () => {
    expect(migrationAccount(env({ DB_MIGRATION_USER: 'setes_migration', DB_MIGRATION_PASSWORD: 'x' })))
      .toEqual({ user: 'setes_migration', password: 'x' })
  })
  it('sem usuário ou sem senha: o setes-api NÃO sobe — nunca cai para DB_USER', () => {
    for (const e of [env({}), env({ DB_MIGRATION_USER: 'setes_migration' }), env({ DB_MIGRATION_PASSWORD: 'x' }),
      env({ DB_MIGRATION_USER: '  ', DB_MIGRATION_PASSWORD: 'x' })]) {
      expect(() => migrationAccount(e)).toThrow(/DB_MIGRATION_USER\/DB_MIGRATION_PASSWORD ausentes.*nunca cai para DB_USER/)
    }
  })
  it('a MESMA conta nos dois papéis é recusada (são duas contas)', () => {
    expect(() => migrationAccount(env({ DB_MIGRATION_USER: 'setes_api', DB_MIGRATION_PASSWORD: 'x' }))).toThrow(/igual a DB_USER/)
  })
  it('o boot confere que conectou como ela mesma', async () => {
    const saved = { ...process.env }
    Object.assign(process.env, { DB_USER: 'setes', DB_MIGRATION_USER: 'setes_migration', DB_MIGRATION_PASSWORD: 'x' })
    try {
      const as = (me: string) => ({ query: jest.fn(async () => [[{ me }]]) }) as never
      await expect(assertMigrationAccount(as('setes_migration@%'))).resolves.toBe('setes_migration@%')
      await expect(assertMigrationAccount(as('setes@%'))).rejects.toThrow(/conectou como setes@%, não como setes_migration/)
    } finally { process.env = saved }
  })
  it('num teste de UNIDADE o pool real é recusado (o .env aponta o servidor do banco vivo)', () => {
    expect(() => migrationPool()).toThrow(/pool de MIGRAÇÃO real pedido num teste de unidade .*auth-e7-p2-migration-account\.test\.ts/)
  })
})

describe('o GRANT do schema de cliente à conta do app (tenant-grant)', () => {
  it('nome FIXO setes_api; leitura, DML e SHOW VIEW — nenhum DDL', () => {
    expect(APP_ACCOUNT_USER).toBe('setes_api')
    expect(tenantGrantStatement('setes_alpha'))
      .toBe("GRANT SELECT, INSERT, UPDATE, DELETE, SHOW VIEW ON `setes\\_alpha`.* TO 'setes_api'@'%'")
    // em GRANT de banco o `_` é curinga: sem o escape, `setes_a_b` casaria `setesXaYb`
    expect(tenantGrantStatement('setes_a_b')).toContain('ON `setes\\_a\\_b`.*')
    expect(TENANT_SCHEMA_PRIVILEGES.join(' ')).not.toMatch(/CREATE|ALTER|DROP|TRIGGER|INDEX|REFERENCES|ALL|GRANT OPTION|EXECUTE/)
  })
  it('nunca o central nem nome fora da forma', () => {
    for (const bad of ['setes_central', 'central', 'setes_a`b', 'setes_A', 'setes_', 'setes_x; DROP', 'setes_a\n', 'setes_%', `setes_${'a'.repeat(60)}`]) {
      expect(() => tenantGrantStatement(bad)).toThrow(/schema de cliente inválido/)
    }
  })
})

describe('o aplicador dos schemas que já existem (planTenantGrants — scripts/grant-tenant-schemas.ts)', () => {
  it('um GRANT por schema de estabelecimento que existe; nome torto, central, ausente ou repetido: pulado com o motivo', () => {
    const plan = planTenantGrants(['setes_setes', 'setes_alpha', 'setes_setes', 'setes_central', 'setes_X', null, 'setes_ausente'],
      ['setes_central', 'setes_setes', 'setes_alpha', 'fiscal_api'])
    expect(plan.statements).toEqual([tenantGrantStatement('setes_setes'), tenantGrantStatement('setes_alpha')])
    expect(plan.skipped).toEqual([
      { name: 'setes_central', reason: 'nome fora da forma setes_[a-z0-9_] (ou o central)' },
      { name: 'setes_X', reason: 'nome fora da forma setes_[a-z0-9_] (ou o central)' },
      { name: 'null', reason: 'nome fora da forma setes_[a-z0-9_] (ou o central)' },
      { name: 'setes_ausente', reason: 'o schema não existe no servidor' },
    ])
  })
})

describe('o runner pela conta de migração, com o GRANT logo depois do CREATE SCHEMA', () => {
  const executed: string[] = []
  let appAccounts = 1
  const conn = {
    query: jest.fn(async (sql: string) => {
      executed.push(sql.replace(/\s+/g, ' ').trim())
      if (sql === APP_ACCOUNT_EXISTS_SQL) return [[{ n: appAccounts }]]
      return [[]]
    }),
    release: jest.fn(),
  }
  const fakePool = { getConnection: jest.fn(async () => conn), query: jest.fn(async () => [[{ schema_name: 'setes_beta' }]]) }
  let runner: typeof import('../migrations/runner')
  beforeAll(() => {
    jest.isolateModules(() => {
      jest.doMock('../migrations/migration-pool', () => ({ __esModule: true, migrationPool: () => fakePool }))
      jest.doMock('../migrations/repository', () => ({
        __esModule: true, getAppliedMigrationRows: jest.fn(async () => { throw new Error('parar depois do preâmbulo') }), recordMigration: jest.fn(),
      }))
      runner = require('../migrations/runner')
    })
  })
  beforeEach(() => { executed.length = 0; appAccounts = 1; jest.clearAllMocks() })

  it('onboarding (grantApp): CREATE SCHEMA → a conta do app existe? → GRANT → USE, nessa ordem', async () => {
    await expect(runner.runMigrationsForSchema('setes_alpha', { grantApp: true })).rejects.toThrow(/parar depois do preâmbulo/)
    expect(executed.slice(0, 4)).toEqual([
      'CREATE SCHEMA IF NOT EXISTS `setes_alpha`',
      APP_ACCOUNT_EXISTS_SQL,
      "GRANT SELECT, INSERT, UPDATE, DELETE, SHOW VIEW ON `setes\\_alpha`.* TO 'setes_api'@'%'",
      'USE `setes_alpha`',
    ])
    expect(fakePool.getConnection).toHaveBeenCalledTimes(1)
  })
  it('sem a conta do app, o GRANT NÃO roda (ele criaria a conta sem senha): falha alto e nada migra', async () => {
    appAccounts = 0
    await expect(runner.runMigrationsForSchema('setes_alpha', { grantApp: true }))
      .rejects.toThrow(/'setes_api'@'%' não existe .*criaria sem senha/)
    expect(executed).toEqual(['CREATE SCHEMA IF NOT EXISTS `setes_alpha`', APP_ACCOUNT_EXISTS_SQL])
  })
  it('boot e run-migrations (sem grantApp): nenhum GRANT', async () => {
    await expect(runner.runMigrationsForSchema('setes_alpha')).rejects.toThrow(/parar depois do preâmbulo/)
    await expect(runner.runMigrationsForAllInstitutions()).rejects.toThrow(/parar depois do preâmbulo/)
    expect(fakePool.query).toHaveBeenCalledWith(expect.stringMatching(/FROM setes_central\.tb_institution WHERE active = 'S'/))
    expect(executed.filter(s => /\bGRANT\b/.test(s))).toEqual([])
  })
})

describe('cerca da conta de migração', () => {
  const files = productionFiles()
  it('os nomes DB_MIGRATION_* só em src/migrations/migration-pool.ts (o resto pede migrationAccount/migrationPool)', () => {
    expect(files.filter(f => /DB_MIGRATION_/.test(read(f))).map(rel)).toEqual(['migrations/migration-pool.ts'])
  })
  it('só DOIS pools no src: o do app (connection.ts) e o de migração — ninguém mais abre conexão', () => {
    expect(files.filter(f => /\b(createPool|createConnection)\s*\(/.test(read(f))).map(rel).sort())
      .toEqual(['migrations/migration-pool.ts', 'shared/db/connection.ts'])
  })
  it('o pool de migração só é pedido por src/migrations/ e pelo boot (server.ts)', () => {
    const users = files.filter(f => /from '(\.\.?\/)*(migrations\/)?migration-pool'|from '\.\/migrations\/migration-pool'/.test(read(f))).map(rel)
    expect(users.filter(f => !f.startsWith('migrations/')).sort()).toEqual(['server.ts'])
  })
  it('o runner não usa a conta do app (nenhum import de @shared/db/connection)', () => {
    expect(read(path.join(SRC, 'migrations', 'runner.ts'))).not.toMatch(/@shared\/db\/connection|shared\/db\/connection/)
  })
  it('os scripts de banco (os 4 da ficha, os 2 geradores que gravam no central e o aplicador dos schemas) vão pela conta de migração', () => {
    for (const s of ['run-migrations', 'reset-dev-data', 'bootstrap-db', 'apply-seed', 'gerar-error-catalog', 'gerar-interface-fields',
      'grant-tenant-schemas']) {
      const text = read(path.join(ROOT, 'scripts', `${s}.ts`))
      expect([s, /from '\.\.\/src\/migrations\/migration-pool'/.test(text)]).toEqual([s, true])
      expect([s, /process\.env\.DB_(USER|PASSWORD)\b|@shared\/db\/connection/.test(text)]).toEqual([s, false])
    }
  })
})
