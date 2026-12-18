/// <reference types="jest" />
// setes-api:AUTH.E7.P4.T1 (PM-57; ficha projetos/setes-api/SUBJECT/ENTIDADE_UNICA/ficha-auth-e7-p4-sondas-do-central.md §5 e §6, mudança
// 3; A-6 e A-7). AO VIVO — `npm run test:live -- src/__tests__/auth-e7-p4-central-checks.live.test.ts` (o jest padrão ignora
// `*.live.test.ts`). O servidor do `.env` é o MESMO que guarda o banco vivo: tudo aqui é DESCARTÁVEL e criado/apagado pela suíte, pela conta
// de MIGRAÇÃO — o central descartável `auth_api_adv_e7p4` (o `tb_company` por `CREATE TABLE … LIKE setes_central.tb_company`) e a conta de
// teste `setes_adv_e7p4_app`, com a linha do `tb_company` do `ops/grants.sql` §central (a mesma classe da `setes_api`, que não é tocada:
// o SHOW GRANTS dela é o mesmo conjunto antes e depois). Molde: `auth-e7-p2-grants.live.test.ts`.
//   (a) o fato do PM-57 no MariaDB 10.4: a conta com GRANT só por TABELA vê 0 CHECKs no `information_schema.CHECK_CONSTRAINTS` e a sonda
//       recusa; a conta de migração vê o CHECK e a sonda passa;
//   (b) no `setes_central` real, só lendo, as três sondas de leitura do central passam pela conta de migração — a que o boot passa
//       (a da origem W/D grava em transação desfeita e fica para o boot da T2).
import crypto from 'crypto'
import mysql from 'mysql2/promise'
import { migrationPool, endMigrationPool } from '../migrations/migration-pool'
import { readGrantsFile, renderStatement } from '../migrations/grants-doc'
import { assertCompanyCnpjFormCheck, CK_COMPANY_CNPJ_FORM, COMPANY_CNPJ_FORM_CLAUSE } from '../shared/fiscal/company-cnpj-form'
import { assertInviteSchema, assertPasswordAuthorSchema } from '../shared/user/invite'

jest.setTimeout(120_000)

const CENTRAL = 'auth_api_adv_e7p4'
const ACCOUNT = 'setes_adv_e7p4_app'
const PASSWORD = crypto.randomBytes(24).toString('hex')
const target = { central: CENTRAL, account: ACCOUNT }

// os nomes são da suíte (prefixos reservados — ficha §5): nada fora deles é criado nem apagado
for (const [n, re] of [[CENTRAL, /^auth_api_adv_e7p4$/], [ACCOUNT, /^setes_adv_e7p4_app$/]] as const) {
  if (!re.test(n)) throw new Error(`nome fora do prefixo descartável: ${n}`)
}

const DOC = readGrantsFile()
const COMPANY_GRANT = DOC.central.filter(s => /`__CENTRAL__`\.`tb_company`/.test(s))

let admin: mysql.Pool
let app: mysql.Connection | null = null
let setesApiGrantsBefore: string[] = []

async function dropAll(): Promise<void> {
  await admin.query(`DROP USER IF EXISTS '${ACCOUNT}'@'%'`)
  await admin.query(`DROP DATABASE IF EXISTS \`${CENTRAL}\``)
}
async function grantsOf(user: string): Promise<string[]> {
  const [rows] = await admin.query<any[]>(`SHOW GRANTS FOR '${user}'@'%'`)
  return rows.map(r => String(Object.values(r)[0]))
}
const CHECKS_SQL = `SELECT CONSTRAINT_NAME AS name FROM information_schema.CHECK_CONSTRAINTS
                     WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_company'`
let copiedCheck = false

beforeAll(async () => {
  expect(COMPANY_GRANT).toHaveLength(1)   // a linha do `tb_company` no §central (ops/grants.sql)
  admin = migrationPool()
  setesApiGrantsBefore = await grantsOf('setes_api')
  await dropAll()   // sobra de uma rodada que caiu (os nomes são da suíte)
  await admin.query(`CREATE DATABASE \`${CENTRAL}\``)
  await admin.query(`CREATE TABLE \`${CENTRAL}\`.\`tb_company\` LIKE \`setes_central\`.\`tb_company\``)
  // A-6: o LIKE copia o CHECK? Conferido aqui; se não veio, a suíte o cria com o corpo do script 85
  const [cks] = await admin.query<any[]>(CHECKS_SQL, [CENTRAL])
  copiedCheck = (cks as any[]).some(r => String(r.name) === CK_COMPANY_CNPJ_FORM)
  if (!copiedCheck) {
    await admin.query(`ALTER TABLE \`${CENTRAL}\`.\`tb_company\` ADD CONSTRAINT \`${CK_COMPANY_CNPJ_FORM}\` CHECK (${COMPANY_CNPJ_FORM_CLAUSE})`)
  }
  for (const s of [...DOC.conta, ...COMPANY_GRANT]) {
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
      const [dbs] = await admin.query<any[]>(`SHOW DATABASES LIKE 'auth\\_api\\_adv\\_e7p4'`)
      const [users] = await admin.query<any[]>(`SELECT user FROM mysql.user WHERE user = ?`, [ACCOUNT])
      if ((dbs as any[]).length || (users as any[]).length) {
        throw new Error(`a suíte deixou sobra: ${JSON.stringify({ dbs: (dbs as any[]).length, users: (users as any[]).length })}`)
      }
      // a conta de verdade NÃO foi tocada: o MESMO conjunto de linhas, sem ordem (a ordem do SHOW GRANTS muda entre duas leituras —
      // auth-e7-p2-grants.live.test.ts)
      expect((await grantsOf('setes_api')).sort()).toEqual([...setesApiGrantsBefore].sort())
    }
  } finally {
    await endMigrationPool()
  }
})

describe('AUTH.E7.P4: os CHECKs do central só se leem pela conta de migração (MariaDB 10.4, PM-57)', () => {
  it('(a) a conta com GRANT só por tabela vê 0 CHECKs e a sonda recusa; a de migração vê o CHECK e a sonda passa', async () => {
    // a montagem: a conta de teste tem SÓ a linha do tb_company do §central (o mesmo privilégio por tabela da setes_api)
    const grants = await grantsOf(ACCOUNT)
    const table = grants.filter(l => !/^GRANT USAGE ON \*\.\* TO /.test(l))
    expect(table).toHaveLength(1)
    expect(table[0]).toMatch(new RegExp(`^GRANT SELECT, INSERT, UPDATE ON \`${CENTRAL}\`\\.\`tb_company\` TO [\`']${ACCOUNT}[\`']@[\`']%[\`']$`))
    // a conta de teste alcança a tabela, mas o information_schema.CHECK_CONSTRAINTS não lhe mostra o banco
    await expect(app!.query('SELECT cnpj FROM `' + CENTRAL + '`.`tb_company` LIMIT 0')).resolves.toBeDefined()
    const [seen] = await app!.query<any[]>(CHECKS_SQL, [CENTRAL])
    expect(seen).toEqual([])
    await expect(assertCompanyCnpjFormCheck(app!, CENTRAL))
      .rejects.toThrow(new RegExp(`${CENTRAL}\\.tb_company sem o CHECK ${CK_COMPANY_CNPJ_FORM}`))
    // pela conta de migração, o mesmo banco tem o CHECK com o corpo do script 85
    const [byMigration] = await admin.query<any[]>(CHECKS_SQL, [CENTRAL])
    expect((byMigration as any[]).map(r => String(r.name))).toContain(CK_COMPANY_CNPJ_FORM)
    await expect(assertCompanyCnpjFormCheck(admin, CENTRAL)).resolves.toBe(`${CK_COMPANY_CNPJ_FORM} ok`)
  })

  it('(b) no setes_central real, só lendo, as três sondas de leitura passam pela conta de migração (a que o boot passa)', async () => {
    await expect(assertInviteSchema(admin)).resolves.toBe('ok (4 colunas, 4 CHECKs)')
    await expect(assertPasswordAuthorSchema(admin)).resolves.toBe('ok (coluna e 2 CHECKs)')
    await expect(assertCompanyCnpjFormCheck(admin)).resolves.toBe(`${CK_COMPANY_CNPJ_FORM} ok`)
  })

  it('A-6 registrada: o CREATE TABLE … LIKE copiou o CHECK do central (senão a suíte o criou)', () => {
    // não reprova: diz no relatório qual caminho a montagem tomou
    console.info(`[AUTH.E7.P4] o LIKE ${copiedCheck ? 'COPIOU' : 'NÃO copiou'} o ${CK_COMPANY_CNPJ_FORM}`)
    expect(typeof copiedCheck).toBe('boolean')
  })
})
