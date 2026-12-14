/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T3 (mudança 6 — ficha §6 item 6; D-AU26/D-AU27; P-2 (a), P-7 (a), P-9 (b) corrigida em 2026-12-14; "vai" do
// Valdo de 2026-12-14): os gatilhos da migration 091 NO MOTOR. AO VIVO — `npm run test:live -- src/__tests__/auth-e7-p2-access-freeze.live.test.ts`
// (o jest padrão ignora `*.live.test.ts`). O servidor do `.env` é o MESMO que guarda o banco vivo: tudo aqui é DESCARTÁVEL, criado e
// apagado pela suíte pela conta de MIGRAÇÃO — o schema `setes_adv_e7p2_af` (as duas tabelas por `CREATE TABLE … LIKE setes_setes.<t>`:
// só a definição é lida) e a conta de teste `setes_adv_e7p2_app` (a classe da `setes_api`: o §conta e o §por-schema do `ops/grants.sql`).
// A conta `auth_api` é a DE VERDADE (a senha lida do `.env` da auth-api, só leitura — nada é escrito naquele repositório): recebe um GRANT
// TEMPORÁRIO de SELECT/INSERT/UPDATE/DELETE só no schema descartável, tirado no fim; o SHOW GRANTS dela e o da `setes_api` são os mesmos
// antes e depois. O SELECT vai junto porque o GRANT de BANCO não soma (provado aqui, MariaDB 10.4.20): a linha do `mysql.db` mais
// específica (o nome exato) esconde o `SELECT ON setes\_%.*` que a conta já tem — sem ele, o UPDATE/DELETE com WHERE é recusado (1143). Suposição marcada: o GRANT temporário não afeta a auth-api (é só no schema da suíte, que nenhum código dela conhece).
//   (1) a 091 aplicada pelo divisor do runner (o texto do arquivo), e a conferência do boot: pela conta de migração, nada falta; pela
//       conta do app (sem TRIGGER) a lista vem VAZIA e a conferência RECUSA (falha fechada — P-7);
//   (2) a conta fora da lista: INSERT, UPDATE, DELETE, REPLACE e INSERT … ON DUPLICATE KEY UPDATE nas duas tabelas → errno 1644
//       'AUTH_A2_ACCESS_FROZEN', e as linhas ficam como estavam; o TRUNCATE (que pula gatilho) e o DROP TRIGGER são recusados pelo GRANT;
//   (3) dentro de uma procedure SQL SECURITY DEFINER cujo dono ESTÁ na lista, quem conta é quem CHAMOU (`USER()`, não o DEFINER);
//   (4) a conta de migração e a `auth_api` escrevem nas duas tabelas.
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { migrationPool, endMigrationPool } from '../migrations/migration-pool'
import { splitStatements } from '../migrations/runner'
import { accessFreezeFile, accessFreezeTriggerSpecs, accessFreezeTriggersMissing, ACCESS_FROZEN_MESSAGE } from '../migrations/access-freeze-triggers'
import { readGrantsFile, renderStatement } from '../migrations/grants-doc'
import { escapeGrantDbName } from '../migrations/tenant-grant'

jest.setTimeout(120_000)

const SCHEMA = 'setes_adv_e7p2_af'
const ACCOUNT = 'setes_adv_e7p2_app'
const PASSWORD = crypto.randomBytes(24).toString('hex')
const AUTH_API_ENV = 'D:/projetos/auth-api/.env'
const TABLES = ['tb_institution_has_interface', 'tb_user_has_privilege'] as const

// os nomes são da suíte (prefixos reservados — ficha §6): nada fora deles é criado nem apagado
for (const [n, re] of [[SCHEMA, /^setes_adv_e7p2_/], [ACCOUNT, /^setes_adv_e7p2_app$/]] as const) {
  if (!re.test(n)) throw new Error(`nome fora do prefixo descartável: ${n}`)
}
const AUTH_API_TEMP_GRANT = `GRANT SELECT, INSERT, UPDATE, DELETE ON \`${escapeGrantDbName(SCHEMA)}\`.* TO 'auth_api'@'%'`
const AUTH_API_TEMP_REVOKE = `REVOKE SELECT, INSERT, UPDATE, DELETE ON \`${escapeGrantDbName(SCHEMA)}\`.* FROM 'auth_api'@'%'`

let admin: mysql.Pool
let app: mysql.Connection | null = null
let authApi: mysql.Connection | null = null
const before: Record<string, string[]> = {}

type Res = { errno: number; msg: string }
const outcome = async (p: Promise<unknown>): Promise<Res> =>
  p.then(() => ({ errno: 0, msg: '' }), (e: any) => ({ errno: Number(e?.errno ?? -1), msg: String(e?.sqlMessage ?? e?.message) }))
const FROZEN: Res = { errno: 1644, msg: ACCESS_FROZEN_MESSAGE }
const DENIED = [1142, 1143, 1044]

async function grantsOf(user: string): Promise<string[]> {
  const [rows] = await admin.query<any[]>(`SHOW GRANTS FOR '${user}'@'%'`)
  return rows.map(r => String(Object.values(r)[0])).sort()
}
/** Desfaz o que a suíte cria (também a sobra de uma rodada que caiu): o GRANT temporário da `auth_api`, a conta de teste, o schema. */
async function undoAll(): Promise<void> {
  if ((await grantsOf('auth_api')).some(l => l.includes(`\`${escapeGrantDbName(SCHEMA)}\`.*`))) await admin.query(AUTH_API_TEMP_REVOKE)
  await admin.query(`DROP USER IF EXISTS '${ACCOUNT}'@'%'`)
  await admin.query(`DROP DATABASE IF EXISTS \`${SCHEMA}\``)
}
/** As linhas das duas tabelas, para provar que a escrita recusada não mudou nada. */
async function snapshot(): Promise<string> {
  const out: unknown[] = []
  for (const t of TABLES) out.push((await admin.query(`SELECT * FROM \`${SCHEMA}\`.\`${t}\` ORDER BY 1, 2, 3`))[0])
  return JSON.stringify(out)
}
/** As 5 formas de escrita numa tabela, sobre a linha `k` já gravada (UPDATE/DELETE só disparam o gatilho se acharem a linha). */
function writes(t: (typeof TABLES)[number], k: number, fresh: number): [string, string][] {
  const ins = t === 'tb_institution_has_interface'
    ? (iface: number) => `(tb_institution_id, tb_interface_id, active, deleted) VALUES (1, ${iface}, 'S', 'N')`
    : (iface: number) => `(tb_institution_id, tb_user_id, tb_interface_id, tb_privilege_id, active, deleted) VALUES (1, 7, ${iface}, 3, 'S', 'N')`
  const key = `tb_institution_id = 1 AND tb_interface_id = ${k}`
  return [
    [`${t} INSERT`, `INSERT INTO \`${SCHEMA}\`.\`${t}\` ${ins(fresh)}`],
    [`${t} UPDATE`, `UPDATE \`${SCHEMA}\`.\`${t}\` SET active = 'N' WHERE ${key}`],
    [`${t} DELETE`, `DELETE FROM \`${SCHEMA}\`.\`${t}\` WHERE ${key}`],
    [`${t} REPLACE`, `REPLACE INTO \`${SCHEMA}\`.\`${t}\` ${ins(k)}`],
    [`${t} ODKU`, `INSERT INTO \`${SCHEMA}\`.\`${t}\` ${ins(k)} ON DUPLICATE KEY UPDATE active = 'N'`],
  ]
}

beforeAll(async () => {
  admin = migrationPool()
  await undoAll()
  for (const u of ['setes_api', 'auth_api']) before[u] = await grantsOf(u)
  await admin.query(`CREATE DATABASE \`${SCHEMA}\``)
  for (const t of TABLES) await admin.query(`CREATE TABLE \`${SCHEMA}\`.\`${t}\` LIKE \`setes_setes\`.\`${t}\``)
  // a 091 como o runner a aplica: UMA conexão, `USE` do schema, as instruções do arquivo pelo divisor do runner
  const conn = await admin.getConnection()
  try {
    await conn.query(`USE \`${SCHEMA}\``)
    for (const s of splitStatements(fs.readFileSync(path.resolve(__dirname, '..', 'migrations', 'sql', accessFreezeFile()!), 'utf8'))) await conn.query(s)
  } finally { conn.release() }
  // as linhas que os UPDATE/DELETE acham (gravadas pela conta de migração, que está na lista): interfaces 10..12 nas duas tabelas
  for (const iface of [10, 11, 12]) {
    await admin.query(`INSERT INTO \`${SCHEMA}\`.tb_institution_has_interface (tb_institution_id, tb_interface_id, active, deleted) VALUES (1, ?, 'S', 'N')`, [iface])
    await admin.query(`INSERT INTO \`${SCHEMA}\`.tb_user_has_privilege (tb_institution_id, tb_user_id, tb_interface_id, tb_privilege_id, active, deleted) VALUES (1, 7, ?, 3, 'S', 'N')`, [iface])
  }
  // a conta de teste, na forma do documento (§conta com senha, §por-schema no schema descartável)
  const DOC = readGrantsFile()
  for (const s of [...DOC.conta, ...DOC['por-schema']]) {
    const sql = renderStatement(s, { central: 'setes_central', account: ACCOUNT, schema: SCHEMA })
    await admin.query(sql, sql.includes('?') ? [PASSWORD] : [])
  }
  // a procedure DEFINER cujo dono (a conta de migração) está na lista — a conta de teste só a EXECUTA
  await admin.query(`CREATE DEFINER = 'setes_migration'@'%' PROCEDURE \`${SCHEMA}\`.\`p_af_probe\`(IN p_iface INT) SQL SECURITY DEFINER
    INSERT INTO \`${SCHEMA}\`.tb_institution_has_interface (tb_institution_id, tb_interface_id, active, deleted) VALUES (2, p_iface, 'S', 'N')`)
  await admin.query(`GRANT EXECUTE ON PROCEDURE \`${SCHEMA}\`.\`p_af_probe\` TO '${ACCOUNT}'@'%'`)
  await admin.query(AUTH_API_TEMP_GRANT)
  const authApiPassword = dotenv.parse(fs.readFileSync(AUTH_API_ENV)).DB_PASSWORD
  if (!authApiPassword) throw new Error(`sem DB_PASSWORD no ${AUTH_API_ENV} — a prova da auth_api pede a conta real (P-9 (b) corrigida)`)
  const at = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), multipleStatements: false }
  app = await mysql.createConnection({ ...at, user: ACCOUNT, password: PASSWORD })
  authApi = await mysql.createConnection({ ...at, user: 'auth_api', password: authApiPassword })
})

afterAll(async () => {
  try {
    for (const c of [app, authApi]) if (c) await c.end()
    if (admin) {
      await undoAll()
      const [left] = await admin.query<any[]>(
        `SELECT (SELECT COUNT(*) FROM mysql.user WHERE User = ?) AS u,
                (SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?) AS s`, [ACCOUNT, SCHEMA])
      if (Number(left[0].u) || Number(left[0].s)) throw new Error(`a suíte deixou sobra: ${JSON.stringify(left[0])}`)
      // as contas de verdade saem como entraram (o GRANT temporário da `auth_api` foi tirado)
      for (const u of ['setes_api', 'auth_api']) expect([u, await grantsOf(u)]).toEqual([u, before[u]])
    }
  } finally {
    await endMigrationPool()
  }
})

describe('a 091 no motor (schema descartável)', () => {
  it('(1) aplicada pelo runner; a conferência do boot: pela conta de migração nada falta, pela do app (sem TRIGGER) RECUSA', async () => {
    expect(await accessFreezeTriggersMissing(admin, SCHEMA)).toEqual([])
    const specs = accessFreezeTriggerSpecs()
    expect(specs).toHaveLength(6)
    expect(await accessFreezeTriggersMissing(app!, SCHEMA)).toEqual(specs.map(s => `${s.name} ausente`))
  })

  it('(2) a conta fora da lista: as 5 formas de escrita nas duas tabelas → 1644 AUTH_A2_ACCESS_FROZEN, nada muda; TRUNCATE e DROP TRIGGER pelo GRANT', async () => {
    const c = app!
    const rows = await snapshot()
    for (const t of TABLES) {
      for (const [what, sql] of writes(t, 10, 90)) expect([what, await outcome(c.query(sql))]).toEqual([what, FROZEN])
      expect((await c.query<any[]>(`SELECT COUNT(*) AS n FROM \`${SCHEMA}\`.\`${t}\``))[0][0].n).toBe(3)   // a leitura segue livre
      const tr = await outcome(c.query(`TRUNCATE TABLE \`${SCHEMA}\`.\`${t}\``))
      expect([`${t} TRUNCATE`, DENIED.includes(tr.errno)]).toEqual([`${t} TRUNCATE`, true])
    }
    const dt = await outcome(c.query(`DROP TRIGGER \`${SCHEMA}\`.\`tg_auth_a2_tb_user_has_privilege_bd\``))
    expect(['DROP TRIGGER', DENIED.includes(dt.errno)]).toEqual(['DROP TRIGGER', true])
    expect(await snapshot()).toBe(rows)
  })

  it('(3) dentro da procedure DEFINER (dono NA lista), quem conta é quem chamou: o app recebe 1644, a conta de migração passa', async () => {
    expect(await outcome(app!.query(`CALL \`${SCHEMA}\`.\`p_af_probe\`(50)`))).toEqual(FROZEN)
    await admin.query(`CALL \`${SCHEMA}\`.\`p_af_probe\`(51)`)
    const [r] = await admin.query<any[]>(`SELECT tb_interface_id AS i FROM \`${SCHEMA}\`.tb_institution_has_interface WHERE tb_institution_id = 2`)
    expect(r.map(x => x.i)).toEqual([51])
  })

  it('(4) as contas da lista escrevem: a de migração e a `auth_api` (a conta real), as 5 formas nas duas tabelas', async () => {
    const [[who]] = await authApi!.query<any[]>('SELECT CURRENT_USER() AS u')
    expect(who.u).toBe('auth_api@%')
    for (const [label, q, k, fresh] of [['setes_migration', admin, 11, 91], ['auth_api', authApi!, 12, 92]] as const) {
      for (const t of TABLES) {
        for (const [what, sql] of writes(t, k, fresh)) {
          const step = `${label}: ${what}`
          expect([step, await outcome((q as any).query(sql))]).toEqual([step, { errno: 0, msg: '' }])
        }
      }
    }
    // o efeito: as linhas novas das duas contas estão lá; a 11 e a 12 foram apagadas e regravadas (REPLACE) e depois tocadas (ODKU)
    for (const t of TABLES) {
      const [r] = await admin.query<any[]>(`SELECT tb_interface_id AS i, active AS a FROM \`${SCHEMA}\`.\`${t}\` WHERE tb_institution_id = 1 ORDER BY 1`)
      expect([t, r.map(x => `${x.i}${x.a}`)]).toEqual([t, ['10S', '11N', '12N', '91S', '92S']])
    }
  })
})
