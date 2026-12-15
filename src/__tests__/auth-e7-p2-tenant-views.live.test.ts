/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T6 (mudança 9 — ficha §6 item 9; D-AU35, D-AU41; P-5): as views do veredito POR SCHEMA pelo TEXTO da auth-api,
// aplicadas pelo RUNNER no motor. AO VIVO — `npm run test:live -- src/__tests__/auth-e7-p2-tenant-views.live.test.ts` (o jest padrão
// ignora `*.live.test.ts`). O servidor do `.env` é o MESMO que guarda o banco vivo: tudo aqui é DESCARTÁVEL, criado e apagado pela suíte
// pela conta de MIGRAÇÃO ("vai" do Valdo de 2026-12-14, ficha §11 itens 2–4):
//   - o central `auth_api_adv_e7p2` (a regra `assertCentralDbName` da auth-api só aceita `setes_central` ou `auth_api_adv*`), com as
//     tabelas que as views leem por `CREATE TABLE … LIKE setes_central.<t>` (só a definição é lida), o `sql/70` com o nome trocado e as
//     etapas `additive` e `window` do pacote (`centralViewStatements`). O MESMO banco faz o papel do `auth`: a `tb_user_credential` com as
//     três colunas que a `vw_user_link` lê (o banco `auth_api` da auth-api do dev não é lido nem tocado);
//   - o schema `setes_adv_e7p2_tv`: as duas tabelas de acesso por `CREATE TABLE … LIKE setes_setes.<t>` e o `_migrations` com TODAS as
//     migrations marcadas como aplicadas — o runner roda sem nada pendente e aplica as views do pacote (a prova do "a cada execução");
//   - o gêmeo `setes_adv_e7p2_tw`: as mesmas tabelas e o texto do VETOR do pacote 0.6.0 (`auth-api/access-views-vector.json`, nomes de
//     produção) com o central trocado — o `information_schema.VIEWS` dos dois, normalizado pelo nome do schema, tem de ser IGUAL.
import fs from 'fs'
import path from 'path'
import mysql from 'mysql2/promise'
import { centralViewStatements, VIEW_COLUMNS } from 'auth-api/access-views'
import vector from 'auth-api/access-views-vector.json'
import { migrationPool, endMigrationPool, migrationAccount } from '../migrations/migration-pool'
import { runMigrationsForSchema, splitStatements } from '../migrations/runner'
import { GRANT_BY_INSTITUTION } from '../shared/access'

jest.setTimeout(180_000)

const CENTRAL = 'auth_api_adv_e7p2'
const TENANT = 'setes_adv_e7p2_tv'
const TWIN = 'setes_adv_e7p2_tw'
const CENTRAL_TABLES = ['tb_institution', 'tb_institution_has_user', 'tb_user', 'tb_interface', 'tb_privilege', 'tb_interface_has_privilege',
  'tb_interface_has_config', 'tb_interface_has_field'] as const
const TENANT_TABLES = ['tb_institution_has_interface', 'tb_user_has_privilege'] as const
const CENTRAL_VIEWS = ['vw_interface_catalog', 'vw_user_link', 'vw_interface_privilege'] as const
const TENANT_VIEWS = ['vw_user_reach', 'vw_user_access'] as const
const SQL_DIR = process.env.SQL_DIR ?? path.resolve(__dirname, '../../../sql')
const MIGRATIONS = fs.readdirSync(path.resolve(__dirname, '..', 'migrations', 'sql')).filter(f => f.endsWith('.sql')).sort().map(file => {
  const [version, ...rest] = file.replace('.sql', '').split('_')
  return { version, name: rest.join('_') }
})

// os nomes são da suíte (prefixos reservados — ficha §6): nada fora deles é criado nem apagado
for (const [n, re] of [[CENTRAL, /^auth_api_adv_e7p2$/], [TENANT, /^setes_adv_e7p2_/], [TWIN, /^setes_adv_e7p2_/]] as const) {
  if (!re.test(n)) throw new Error(`nome fora do prefixo descartável: ${n}`)
}

let admin: mysql.Pool
const swapCentral = (sql: string) => sql.split('`setes_central`').join(`\`${CENTRAL}\``)

async function dropAll(): Promise<void> {
  for (const db of [TENANT, TWIN, CENTRAL]) await admin.query(`DROP DATABASE IF EXISTS \`${db}\``)
}
async function charsetOf(schema: string): Promise<string> {
  const [r] = await admin.query<any[]>(
    'SELECT DEFAULT_CHARACTER_SET_NAME AS c, DEFAULT_COLLATION_NAME AS k FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [schema])
  return `CHARACTER SET ${r[0].c} COLLATE ${r[0].k}`
}
async function columnsOf(schema: string, view: string): Promise<string[]> {
  const [rows] = await admin.query<any[]>(`SELECT c.COLUMN_NAME AS c FROM information_schema.COLUMNS c
    JOIN information_schema.VIEWS v ON v.TABLE_SCHEMA = c.TABLE_SCHEMA AND v.TABLE_NAME = c.TABLE_NAME
    WHERE c.TABLE_SCHEMA = ? AND c.TABLE_NAME = ? ORDER BY c.ORDINAL_POSITION`, [schema, view])
  return rows.map(r => String(r.c))
}
/** A linha de `information_schema.VIEWS`, com o nome do schema de cliente trocado por um marcador (o resto tem de ser igual). */
async function viewRow(schema: string, view: string): Promise<Record<string, string>> {
  const [rows] = await admin.query<any[]>(`SELECT VIEW_DEFINITION AS def, SECURITY_TYPE AS sec, DEFINER AS definer,
      CHARACTER_SET_CLIENT AS cs, COLLATION_CONNECTION AS coll, CHECK_OPTION AS chk, IS_UPDATABLE AS upd, ALGORITHM AS alg
    FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`, [schema, view])
  if (rows.length !== 1) throw new Error(`${schema}.${view}: ${rows.length} linha(s) em information_schema.VIEWS`)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(rows[0])) out[k] = String(v).split(`\`${schema}\``).join('`__T__`')
  return out
}
async function tenantWithTables(db: string): Promise<void> {
  await admin.query(`CREATE DATABASE \`${db}\` ${await charsetOf('setes_setes')}`)
  for (const t of TENANT_TABLES) await admin.query(`CREATE TABLE \`${db}\`.\`${t}\` LIKE \`setes_setes\`.\`${t}\``)
}

beforeAll(async () => {
  admin = migrationPool()
  await dropAll()   // sobra de uma rodada que caiu (os nomes são da suíte)
  // o central descartável (e o papel do `auth`)
  await admin.query(`CREATE DATABASE \`${CENTRAL}\` ${await charsetOf('setes_central')}`)
  for (const t of CENTRAL_TABLES) await admin.query(`CREATE TABLE \`${CENTRAL}\`.\`${t}\` LIKE \`setes_central\`.\`${t}\``)
  await admin.query(`CREATE TABLE \`${CENTRAL}\`.\`tb_user_credential\` (tb_user_id INT NOT NULL PRIMARY KEY,
    password_set_at DATETIME NULL DEFAULT NULL, deleted CHAR(1) NOT NULL DEFAULT 'N')`)
  const conn = await admin.getConnection()
  try {
    // a ordem da produção: o sql/70 (a vw_interface_catalog que a additive lê) → additive → window
    for (const s of splitStatements(swapCentral(fs.readFileSync(path.join(SQL_DIR, '70_user_access_central_views.sql'), 'utf8')))) await conn.query(s)
    for (const s of centralViewStatements({ central: CENTRAL, stage: 'additive' })) await conn.query(s)
    for (const s of centralViewStatements({ central: CENTRAL, auth: CENTRAL, stage: 'window' })) await conn.query(s)
  } finally {
    conn.release()
  }
  // o schema do runner: tudo aplicado no `_migrations` (nada pendente) — o runner só aplica as views do pacote
  await tenantWithTables(TENANT)
  await admin.query(`CREATE TABLE \`${TENANT}\`._migrations (id INT AUTO_INCREMENT PRIMARY KEY, version VARCHAR(10) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`)
  await admin.query(`INSERT INTO \`${TENANT}\`._migrations (version, name) VALUES ?`, [MIGRATIONS.map(m => [m.version, m.name])])
  await runMigrationsForSchema(TENANT, { central: CENTRAL })
  // o gêmeo: o texto do VETOR (nomes de produção) com o central trocado, dentro do schema (sem qualificador, como o runner)
  await tenantWithTables(TWIN)
  const twin = await admin.getConnection()
  try {
    await twin.query(`USE \`${TWIN}\``)
    for (const t of (vector as unknown as { tenant: { sql: string }[] }).tenant) await twin.query(swapCentral(t.sql))
  } finally {
    twin.release()
  }
})

afterAll(async () => {
  try {
    if (admin) {
      await dropAll()
      const [left] = await admin.query<any[]>('SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?, ?, ?)', [CENTRAL, TENANT, TWIN])
      if (Number(left[0].n)) throw new Error(`a suíte deixou sobra: ${left[0].n} banco(s)`)
    }
  } finally {
    await endMigrationPool()
  }
})

describe('T6 — as views por schema pelo texto da auth-api, aplicadas pelo runner (descartáveis)', () => {
  it('o central descartável tem as três views do pacote com as colunas do CONTRATO', async () => {
    for (const v of CENTRAL_VIEWS) expect([v, await columnsOf(CENTRAL, v)]).toEqual([v, [...VIEW_COLUMNS[v]]])
  })

  it('o runner, SEM migration pendente, criou as duas views no schema com as colunas do CONTRATO, na ordem', async () => {
    const [pending] = await admin.query<any[]>(`SELECT COUNT(*) AS n FROM \`${TENANT}\`._migrations`)
    expect(Number(pending[0].n)).toBe(MIGRATIONS.length)
    for (const v of TENANT_VIEWS) expect([v, await columnsOf(TENANT, v)]).toEqual([v, [...VIEW_COLUMNS[v]]])
  })

  it('as views do runner leem o central PASSADO (o descartável), nunca o setes_central; a linha da D-GE3 está na vw_user_access', async () => {
    for (const v of TENANT_VIEWS) {
      const def = (await viewRow(TENANT, v)).def
      expect([v, def.includes(`\`${CENTRAL}\`.`), def.includes('`setes_central`')]).toEqual([v, true, false])
    }
    expect(GRANT_BY_INSTITUTION.test((await viewRow(TENANT, 'vw_user_access')).def)).toBe(true)
  })

  it('information_schema.VIEWS do runner = o do VETOR do pacote 0.6.0 (normalizado pelo nome do schema): definição, DEFINER, segurança e charset', async () => {
    for (const v of TENANT_VIEWS) expect([v, await viewRow(TENANT, v)]).toEqual([v, await viewRow(TWIN, v)])
    const row = await viewRow(TENANT, 'vw_user_access')
    expect(row.sec).toBe('DEFINER')
    expect(row.definer).toBe(`${migrationAccount().user}@%`)   // sem DEFINER no texto: o dono é a conta que executa (a de migração)
    expect([row.cs, row.coll.startsWith('utf8mb4_')]).toEqual(['utf8mb4', true])
  })

  it('a view é LIDA de verdade (sem erro de objeto inválido) e o runner é re-executável: rodar de novo deixa tudo igual', async () => {
    const before = await Promise.all(TENANT_VIEWS.map(v => viewRow(TENANT, v)))
    for (const v of TENANT_VIEWS) await admin.query(`SELECT ${VIEW_COLUMNS[v].join(', ')} FROM \`${TENANT}\`.\`${v}\` LIMIT 1`)
    await runMigrationsForSchema(TENANT, { central: CENTRAL })
    expect(await Promise.all(TENANT_VIEWS.map(v => viewRow(TENANT, v)))).toEqual(before)
  })
})
