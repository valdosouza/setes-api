/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T3 (mudança 5, parte C — ficha §6 item 5 e §11, "vai" do Valdo de 2026-12-14): o `ops/grants.sql` APLICADO.
// AO VIVO — `npm run test:grants` (o jest padrão ignora `*.live.test.ts`). O servidor do `.env` é o MESMO que guarda o banco vivo: tudo
// aqui é DESCARTÁVEL e criado/apagado pela suíte, pela conta de MIGRAÇÃO — a conta de teste `setes_adv_e7p2_app` (mesma classe da
// `setes_api`, que não é tocada: o SHOW GRANTS dela é o mesmo antes e depois), o central descartável `auth_api_adv_e7p2` (as tabelas do
// documento por `CREATE TABLE … LIKE setes_central.<t>` — só a definição é lida; as views como esboço, o GRANT só pede o objeto), o
// schema de cliente `setes_adv_e7p2_t_1` e o GÊMEO do curinga `setes_adv_e7p2_tx1` (o `_` sem escape casaria os dois).
//   (1) SHOW GRANTS da conta de teste = o documento renderizado (§conta, §central, §por-schema — a forma da janela);
//   (2) o que o documento recusa o motor recusa (escrita no registro e no vínculo, DDL no cliente, o gêmeo do curinga, o `setes_central`);
//   (3) o que ele dá funciona (DML no cliente, leitura do central, e o `SELECT … FOR UPDATE` em tabela SEM UPDATE — o MariaDB só pede SELECT).
import crypto from 'crypto'
import mysql from 'mysql2/promise'
import { migrationPool, endMigrationPool } from '../migrations/migration-pool'
import { readGrantsFile, renderStatement } from '../migrations/grants-doc'

jest.setTimeout(120_000)

const CENTRAL = 'auth_api_adv_e7p2'
const TENANT = 'setes_adv_e7p2_t_1'
const TWIN = 'setes_adv_e7p2_tx1'   // o que `setes_adv_e7p2_t_1` SEM escape também casaria
const ACCOUNT = 'setes_adv_e7p2_app'
const PASSWORD = crypto.randomBytes(24).toString('hex')
const target = { central: CENTRAL, account: ACCOUNT, schema: TENANT }

// os nomes são da suíte (prefixos reservados — ficha §6): nada fora deles é criado nem apagado
for (const [n, re] of [[CENTRAL, /^auth_api_adv_e7p2$/], [TENANT, /^setes_adv_e7p2_/], [TWIN, /^setes_adv_e7p2_/], [ACCOUNT, /^setes_adv_e7p2_app$/]] as const) {
  if (!re.test(n)) throw new Error(`nome fora do prefixo descartável: ${n}`)
}

const DOC = readGrantsFile()
const tableOf = (s: string) => /`__CENTRAL__`\.`((?:tb|vw)_\w+)`/.exec(s)?.[1]
const CENTRAL_OBJECTS = [...new Set(DOC.central.map(tableOf).filter((t): t is string => !!t))]

let admin: mysql.Pool
let app: mysql.Connection | null = null
let setesApiGrantsBefore: string[] = []

const errno = async (p: Promise<unknown>) => p.then(() => 0, (e: any) => Number(e?.errno ?? -1))
const DENIED = [1142, 1143, 1044]   // ER_TABLEACCESS_DENIED / ER_COLUMNACCESS_DENIED / ER_DBACCESS_DENIED
async function dropAll(): Promise<void> {
  await admin.query(`DROP USER IF EXISTS '${ACCOUNT}'@'%'`)
  for (const db of [CENTRAL, TENANT, TWIN]) await admin.query(`DROP DATABASE IF EXISTS \`${db}\``)
}
async function grantsOf(user: string): Promise<string[]> {
  const [rows] = await admin.query<any[]>(`SHOW GRANTS FOR '${user}'@'%'`)
  return rows.map(r => String(Object.values(r)[0]))
}
/** Uma linha de GRANT numa forma comparável: conta entre aspas simples, privilégios em ordem, sem o hash da senha. */
function normalize(line: string): string {
  const m = /^GRANT (.+?) ON (\S+) TO [`']([^`']+)[`']@[`']([^`']+)[`']/.exec(line.replace(/\s+/g, ' ').trim())
  if (!m) throw new Error(`GRANT fora da forma: ${line}`)
  const privs = m[1].split(',').map(p => p.trim()).sort().join(', ')
  return `GRANT ${privs} ON ${m[2]} TO '${m[3]}'@'${m[4]}'`
}

beforeAll(async () => {
  admin = migrationPool()
  setesApiGrantsBefore = await grantsOf('setes_api')
  await dropAll()   // sobra de uma rodada que caiu (os nomes são da suíte)
  await admin.query(`CREATE DATABASE \`${CENTRAL}\``)
  for (const t of CENTRAL_OBJECTS) {
    if (t.startsWith('vw_')) await admin.query(`CREATE VIEW \`${CENTRAL}\`.\`${t}\` AS SELECT 1 AS x`)
    else await admin.query(`CREATE TABLE \`${CENTRAL}\`.\`${t}\` LIKE \`setes_central\`.\`${t}\``)
  }
  for (const db of [TENANT, TWIN]) {
    await admin.query(`CREATE DATABASE \`${db}\``)
    await admin.query(`CREATE TABLE \`${db}\`.tb_probe (id INT PRIMARY KEY, v INT NOT NULL)`)
  }
  for (const s of [...DOC.conta, ...DOC.central, ...DOC['por-schema']]) {
    const sql = renderStatement(s, target)
    await admin.query(sql, sql.includes('?') ? [PASSWORD] : [])
  }
  app = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: ACCOUNT, password: PASSWORD, multipleStatements: false,
  })
})

afterAll(async () => {
  try {
    if (app) await app.end()
    if (admin) {
      await dropAll()
      const [left] = await admin.query<any[]>(
        `SELECT (SELECT COUNT(*) FROM mysql.user WHERE User = ?) AS u,
                (SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (?, ?, ?)) AS s`, [ACCOUNT, CENTRAL, TENANT, TWIN])
      if (Number(left[0].u) || Number(left[0].s)) throw new Error(`a suíte deixou sobra: ${JSON.stringify(left[0])}`)
      // a conta de verdade NÃO foi tocada: o MESMO conjunto de linhas. A ordem do SHOW GRANTS muda entre duas leituras (visto no dev
      // em 2026-12-16, no ato da janela, com as 59 linhas da `setes_api`), então a comparação é sem ordem.
      expect((await grantsOf('setes_api')).sort()).toEqual([...setesApiGrantsBefore].sort())
    }
  } finally {
    await endMigrationPool()
  }
})

describe('o ops/grants.sql aplicado a uma conta de teste (descartáveis)', () => {
  it('(1) SHOW GRANTS = o documento renderizado (§conta → USAGE COM senha; §central por tabela; §por-schema com o `_` escapado)', async () => {
    const raw = await grantsOf(ACCOUNT)
    // a conta de teste TEM senha (o §conta a põe — o ALTER USER também na conta que já existisse)
    expect(raw.filter(l => /^GRANT USAGE ON \*\.\* TO /.test(l) && /IDENTIFIED BY PASSWORD '\*[0-9A-F]{40}'/.test(l))).toHaveLength(1)
    const shown = raw.map(normalize).sort()
    const documented = [...DOC.central, ...DOC['por-schema']].map(s => normalize(renderStatement(s, target)))
    expect(shown).toEqual([`GRANT USAGE ON *.* TO '${ACCOUNT}'@'%'`, ...documented].sort())
    expect(shown.some(l => l.includes('`setes\\_adv\\_e7p2\\_t\\_1`.*'))).toBe(true)
    expect(CENTRAL_OBJECTS.length).toBeGreaterThan(50)
  })

  it('(2) o motor recusa o que o documento não dá: escrita no registro e no vínculo, DDL no cliente, o gêmeo do curinga, o central real', async () => {
    const c = app!
    for (const [what, sql] of [
      ['INSERT no registro', `INSERT INTO \`${CENTRAL}\`.tb_interface (id) VALUES (999999)`],
      ['UPDATE no registro', `UPDATE \`${CENTRAL}\`.tb_privilege SET deleted = 'S' WHERE id = -1`],
      ['UPDATE no par', `UPDATE \`${CENTRAL}\`.tb_interface_has_privilege SET deleted = 'S' WHERE tb_interface_id = -1`],
      ['UPDATE no vínculo', `UPDATE \`${CENTRAL}\`.tb_institution_has_user SET deleted = 'S' WHERE tb_user_id = -1`],
      ['INSERT no vínculo', `INSERT INTO \`${CENTRAL}\`.tb_institution_has_user (tb_institution_id, tb_user_id) VALUES (-1, -1)`],
      ['DELETE no central', `DELETE FROM \`${CENTRAL}\`.tb_entity WHERE id = -1`],
      ['DDL no cliente', `CREATE TABLE \`${TENANT}\`.tb_novo (id INT)`],
      ['DDL no cliente (ALTER)', `ALTER TABLE \`${TENANT}\`.tb_probe ADD COLUMN w INT`],
      ['o gêmeo do curinga', `SELECT id FROM \`${TWIN}\`.tb_probe`],
      ['o setes_central real', 'SELECT id FROM setes_central.tb_entity LIMIT 1'],
      ['o schema de cliente real', 'SELECT 1 FROM setes_setes.tb_probe_inexistente'],
      ['CREATE DATABASE', 'CREATE DATABASE setes_adv_e7p2_nao'],
    ] as const) {
      expect([what, DENIED.includes(await errno(c.query(sql)))]).toEqual([what, true])
    }
  })

  it('(3) o que ele dá funciona: DML no cliente, leitura e escrita do central por tabela, FOR UPDATE em tabela sem UPDATE', async () => {
    const c = app!
    await c.query(`INSERT INTO \`${TENANT}\`.tb_probe (id, v) VALUES (1, 1)`)
    await c.query(`UPDATE \`${TENANT}\`.tb_probe SET v = 2 WHERE id = 1`)
    const [rows] = await c.query<any[]>(`SELECT v FROM \`${TENANT}\`.tb_probe WHERE id = 1`)
    expect(rows[0].v).toBe(2)
    await c.query(`DELETE FROM \`${TENANT}\`.tb_probe WHERE id = 1`)
    await c.query(`SELECT COUNT(*) FROM \`${CENTRAL}\`.tb_interface`)
    await c.query(`SELECT * FROM \`${CENTRAL}\`.vw_user_link`)
    // o padrão do catálogo central (`central-catalog`, D-PR…): MAX(id)+1 FOR UPDATE numa tabela com SELECT e INSERT, sem UPDATE
    await c.beginTransaction()
    try {
      await c.query(`SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM \`${CENTRAL}\`.tb_brand FOR UPDATE`)
    } finally { await c.rollback() }
    // INSERT … ON DUPLICATE KEY UPDATE pede UPDATE (por isso o documento o dá às duas tabelas que o usam): sem ele, recusado
    expect(DENIED).toContain(await errno(c.query(`INSERT INTO \`${CENTRAL}\`.tb_crashlytics () VALUES () ON DUPLICATE KEY UPDATE id = id`)))
  })
})
