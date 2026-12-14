/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T3 (mudança 6 — D-AU26/D-AU27; P-2 (a), P-7 (a); PADROES §11 regra 15): a migration 091 e a conferência do boot.
// Sem banco (a prova no motor é a `auth-e7-p2-access-freeze.live.test.ts`, `npm run test:live`):
//   (1) os 6 gatilhos (licença e concessão × INSERT/UPDATE/DELETE), BEFORE, nomes do molde do central, pelo divisor REAL do runner;
//   (2) o corpo = o texto GÊMEO do central da auth-api com a lista FIXA (`auth_api`, `setes_migration`) — a do app fica de fora;
//   (3) a conferência do boot recusa gatilho ausente, de outra tabela/evento/momento, corpo diferente e a lista vazia (sem TRIGGER);
//   (4) o boot a roda DEPOIS das migrations e ANTES de subir a porta, dentro do try que derruba o processo, pela conta de migração.
jest.mock('../migrations/migration-pool', () => ({ __esModule: true, migrationPool: () => { throw new Error('sem banco aqui') } }))

import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'
import { normalizeTriggerBody } from '../migrations/f2a-freeze-triggers'
import {
  accessFreezeTriggerSpecs, accessFreezeFile, assertAccessFreezeTriggers, accessFreezeTriggersMissing,
  ACCESS_FREEZE_WRITERS, ACCESS_FROZEN_MESSAGE,
} from '../migrations/access-freeze-triggers'
import { APP_ACCOUNT_USER } from '../migrations/tenant-grant'
import { readGrantsFile } from '../migrations/grants-doc'

const SQL = path.resolve(__dirname, '..', 'migrations', 'sql')
const ROOT = path.resolve(__dirname, '..', '..')
const FILE = accessFreezeFile()!
const SPECS = accessFreezeTriggerSpecs()
const EVENTS = [['bi', 'INSERT'], ['bu', 'UPDATE'], ['bd', 'DELETE']] as const
// a licença e a concessão do schema de cliente (o código não carrega os nomes — cercas `auth-e7-p2-access-write-fence` e `privilege-catalog-fence`:
// a lista dos gatilhos é a própria migration)
const ACCESS_FREEZE_TABLES = ['tb_institution_has_interface', 'tb_user_has_privilege'] as const

/** O corpo do central da auth-api (`ops/access-freeze-central.sql`, o ramo SEM o sync) com o `__ALLOWED__` da lista daqui. */
const TWIN_BODY = normalizeTriggerBody(`BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END`)

describe('a migration 091 (access_write_freeze)', () => {
  it('(1) existe com o nome do passo, em LF, e o runner a corta em 6 pares DROP/CREATE dos 6 gatilhos BEFORE', () => {
    expect(FILE).toBe('091_access_write_freeze.sql')
    const text = fs.readFileSync(path.join(SQL, FILE), 'utf8')
    expect(text.includes('\r')).toBe(false)   // `.gitattributes`: *.sql eol=lf (o runner e os testes leem o texto)
    const statements = splitStatements(text)
    expect(statements).toHaveLength(12)
    const expected = ACCESS_FREEZE_TABLES.flatMap(t => EVENTS.map(([s, ev]) => ({ name: `tg_auth_a2_${t}_${s}`, table: t, event: ev })))
    expect(SPECS.map(({ name, table, event }) => ({ name, table, event }))).toEqual(expected)
    for (let i = 0; i < 6; i++) {
      expect(statements[2 * i]).toBe(`DROP TRIGGER IF EXISTS \`${expected[i].name}\``)
      expect(statements[2 * i + 1].startsWith(`CREATE TRIGGER \`${expected[i].name}\` BEFORE ${expected[i].event} ON \`${expected[i].table}\``)).toBe(true)
    }
    // nada além dos gatilhos (nenhum DML, nenhum DDL de tabela) e nenhum DELIMITER
    expect(statements.filter(s => !/^(DROP TRIGGER IF EXISTS|CREATE TRIGGER) `tg_auth_a2_/.test(s))).toEqual([])
    expect(/^\s*DELIMITER\b/im.test(text)).toBe(false)
  })

  it('(2) o corpo dos 6 = o gêmeo do central com a lista fixa; a conta do app e a do sync ficam de fora; a mensagem é ASCII curta', () => {
    for (const s of SPECS) expect([s.name, s.body]).toEqual([s.name, TWIN_BODY])
    expect([...ACCESS_FREEZE_WRITERS]).toEqual(['auth_api', 'setes_migration'])
    expect(TWIN_BODY).toContain(`NOT IN (${ACCESS_FREEZE_WRITERS.map(w => `'${w}'`).join(', ')})`)
    expect(TWIN_BODY).toContain(`MESSAGE_TEXT = '${ACCESS_FROZEN_MESSAGE}'`)
    expect(ACCESS_FREEZE_WRITERS as readonly string[]).not.toContain(APP_ACCOUNT_USER)
    expect(ACCESS_FREEZE_WRITERS as readonly string[]).not.toContain('setes_sync')
    expect(/^[\x20-\x7e]{1,128}$/.test(ACCESS_FROZEN_MESSAGE)).toBe(true)
    // a conta de migração da lista é a mesma do `.env.example` e do `ops/grants.sql`
    expect(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8')).toMatch(/^DB_MIGRATION_USER=setes_migration$/m)
    expect(readGrantsFile().migracao[0]).toContain("'setes_migration'@'%'")
    // as duas tabelas são as do schema de cliente que a cerca da mudança 3 guarda (o central é dos gatilhos da auth-api)
    const fence = fs.readFileSync(path.join(__dirname, 'auth-e7-p2-access-write-fence.test.ts'), 'utf8')
    for (const t of ACCESS_FREEZE_TABLES) expect([t, fence.includes(`'${t}'`)]).toEqual([t, true])
  })
})

describe('a conferência do boot (assertAccessFreezeTriggers)', () => {
  const rowsOf = (over: (r: any) => any = r => r) =>
    SPECS.map(s => over({ name: s.name, tbl: s.table, ev: s.event, timing: 'BEFORE', body: s.body.replace(/ (THEN|END IF;)/g, '\n    $1') }))
  const db = (rows: any[], schemas = ['setes_setes', 'setes_alpha']) => ({
    query: jest.fn(async (sql: string) => (/tb_institution/.test(sql) ? [schemas.map(s => ({ schema_name: s }))] : [rows])),
  })

  it('(3a) tudo no lugar (o corpo guardado normaliza igual ao do arquivo): passa e diz quantos', async () => {
    await expect(assertAccessFreezeTriggers(db(rowsOf()))).resolves.toBe('6 gatilho(s) em 2 schema(s)')
  })
  it('(3b) recusa: ausente, outro evento, AFTER, outra tabela, corpo com outra lista, e a lista VAZIA de quem não tem TRIGGER', async () => {
    const cases: [string, any[], RegExp][] = [
      ['ausente', rowsOf().slice(1), /tg_auth_a2_tb_institution_has_interface_bi ausente/],
      ['evento', rowsOf(r => (r.name.endsWith('_bu') ? { ...r, ev: 'INSERT' } : r)), /_bu diferente \(BEFORE INSERT/],
      ['AFTER', rowsOf(r => (r.name.endsWith('_bd') ? { ...r, timing: 'AFTER' } : r)), /_bd diferente \(AFTER DELETE/],
      ['tabela', rowsOf(r => (r.tbl === 'tb_user_has_privilege' ? r : { ...r, tbl: 'tb_outra' })), /diferente \(BEFORE INSERT em tb_outra\)/],
      ['lista', rowsOf(r => ({ ...r, body: r.body.replace("'setes_migration'", "'setes_migration', 'setes_api'") })), /corpo não é o da migration/],
      ['sem TRIGGER', [], /_bi ausente; .*_bd ausente/],
    ]
    for (const [what, rows, re] of cases) {
      const err = await assertAccessFreezeTriggers(db(rows)).then(() => null, e => String(e.message))
      expect([what, err !== null && re.test(err)]).toEqual([what, true])
      expect(err).toMatch(/setes_setes: .*\| setes_alpha: /)
    }
  })
  it('(3c) por schema, o nome validado (nunca vai cru ao SQL)', async () => {
    await expect(accessFreezeTriggersMissing(db(rowsOf()), 'setes_x; DROP')).rejects.toThrow()
  })
  it('(3d) sem a migration na árvore, o boot NÃO sobe (a escrita ficaria aberta)', async () => {
    const real = fs.readdirSync
    const spy = jest.spyOn(fs, 'readdirSync').mockImplementation(((d: any, o?: any) =>
      path.resolve(String(d)) === SQL ? (real as any)(d, o).filter((f: string) => f !== FILE) : (real as any)(d, o)) as any)
    try {
      await expect(assertAccessFreezeTriggers(db(rowsOf()))).rejects.toThrow(/access_write_freeze não está nesta árvore/)
    } finally { spy.mockRestore() }
  })
})

describe('o boot', () => {
  it('(4) confere DEPOIS das migrations e da F2a, ANTES de subir a porta, dentro do try, pela conta de migração', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const CALL = 'await assertAccessFreezeTriggers(migrationPool())'
    const mig = src.indexOf('await runMigrationsForAllInstitutions()'), f2a = src.indexOf('await assertF2aFreezeTriggers(migrationPool())')
    const chk = src.indexOf(CALL), listen = src.indexOf('app.listen(')
    expect(mig).toBeGreaterThan(0); expect(f2a).toBeGreaterThan(mig); expect(chk).toBeGreaterThan(f2a); expect(listen).toBeGreaterThan(chk)
    expect(src.slice(src.indexOf('try {'), src.indexOf('} catch (err)'))).toContain(CALL)
  })
})
