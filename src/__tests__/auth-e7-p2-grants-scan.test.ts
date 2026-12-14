/// <reference types="jest" />
// setes-api:AUTH.E7.P2.T3 (mudança 5, parte B — P-1, P-2, P-10; ficha §6 item 5): o GRANT documentado da conta do app (`ops/grants.sql`)
// = a VARREDURA do SQL do `src`. Sem banco: lê os arquivos.
//   (1) §central = o que o `src` faz no central fora do `/auth/*`, tabela a tabela e verbo a verbo (nem a menos, nem a mais);
//   (2) §ate-a-janela = o que SÓ o `/auth/*` (`src/modules/auth/`) faz — marcado, sai com o módulo na janela;
//   (3) nenhuma escrita no REGISTRO nem no VÍNCULO fora do §ate-a-janela; a leitura do registro inclui o alarme do boot;
//   (4) os nomes DINÂMICOS do central (listas daqui, conferidas no arquivo de origem) e o nome do central como VALOR (lista nomeada);
//   (5) §por-schema = `tenantGrantStatement` (o mesmo texto do onboarding) e o `src` só faz DML nos clientes; nenhum DDL fora de
//       `src/migrations/`; (6) §conta e §migracao na forma, a conta de migração = a do `.env.example`, nenhuma senha real.
// O `src/migrations/` fica FORA da varredura da conta do app: roda pela conta de migração (cerca `auth-e7-p2-migration-account`).
import fs from 'fs'
import path from 'path'
import { readGrantsFile, grantedByTable, renderStatement, parseGrantsFile, GRANTS_FILE } from '../migrations/grants-doc'
import { tenantGrantStatement, TENANT_SCHEMA_PRIVILEGES, APP_ACCOUNT_USER } from '../migrations/tenant-grant'

const SRC = path.resolve(__dirname, '..')
const ROOT = path.resolve(SRC, '..')
const rel = (p: string) => path.relative(SRC, p).split(path.sep).join('/')
function productionFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return ['__tests__', 'test-setup', 'migrations'].includes(rel(p)) ? [] : productionFiles(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}
/** Comentários fora (o de bloco que começa numa fronteira e o `//` depois de espaço — a forma da cerca da mudança 3); linhas mantidas. */
function withoutComments(text: string): string {
  return text
    .replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, (m, lead: string) => lead + m.slice(lead.length).replace(/[^\n]/g, ''))
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}
const FILES = productionFiles().map(f => ({ rel: rel(f), text: withoutComments(fs.readFileSync(f, 'utf8')) }))
const textOf = (f: string) => FILES.find(x => x.rel === f)!.text

// ---------------------------------------------------------------------------------------------------------------------------------
// O nome do central como VALOR: arquivos que guardam 'setes_central' numa variável e escrevem `${var}.tb_x` (a varredura os lê como
// central). Fora destes, o literal 'setes_central' sozinho não aparece no código (a não ser no `information_schema`, por parâmetro).
const CENTRAL_NAME_VARS: Record<string, string> = {
  'shared/ibscbs-catalog/apply.ts': 'C',
  'shared/ibscbs-classification/index.ts': 'central',
  'shared/ibscbs-rate/index.ts': 'central',
  'shared/auth/catalog-unique.ts': 'schema',
  'shared/fiscal/company-cnpj-form.ts': 'schema',
}
/** `'setes_central'` em `information_schema` (… = 'setes_central'), por arquivo: metadado, nenhum GRANT. */
const INFO_SCHEMA_LITERALS: Record<string, number> = { 'shared/catalog-owner/index.ts': 3, 'shared/user/invite.ts': 2 }
/** O nome QUALIFICADO como valor (fora de SQL): só o nome da trava nomeada do catálogo central (GET_LOCK — nenhum GRANT). */
const QUALIFIED_NAME_VALUES: Record<string, number> = { 'shared/central-catalog/index.ts': 1 }

// Os nomes DINÂMICOS do central (`setes_central.${x}`): por arquivo, as tabelas que o `${x}` recebe e os verbos.
const DYNAMIC: { file: string; tables: string[]; verbs: string[] }[] = [
  { file: 'shared/central-catalog/index.ts', tables: ['tb_brand', 'tb_measure', 'tb_package'], verbs: ['SELECT', 'INSERT'] },
  { file: 'shared/ibscbs-catalog/apply.ts', tables: ['tb_tax_ibscbs_classification_applicability', 'tb_ibscbs_place_indicator_applicability'],
    verbs: ['SELECT', 'INSERT', 'UPDATE'] },
  { file: 'shared/fiscal/fiscal.repository.ts', tables: ['tb_person', 'tb_company', 'tb_no_doc'], verbs: ['UPDATE'] },
  { file: 'modules/auth/auth.repository.ts',
    tables: ['tb_user_password_reset', 'tb_user_password_reset_notice', 'tb_user_login_failure', 'tb_user_login_block_notice'], verbs: ['SELECT'] },
  { file: 'modules/tax-rules/tax-rules.repository.ts', tables: ['tb_tax_icms_nr', 'tb_tax_icms_sn', 'tb_deter_base_tax_icms',
    'tb_deter_base_tax_icms_st', 'tb_discharge_icms', 'tb_tax_ipi', 'tb_tax_pis', 'tb_tax_cofins'], verbs: ['SELECT'] },
  { file: 'shared/tax-rule/pieces.ts', tables: ['tb_tax_icms_nr', 'tb_tax_icms_sn', 'tb_deter_base_tax_icms', 'tb_deter_base_tax_icms_st',
    'tb_tax_ipi'], verbs: ['SELECT'] },
  { file: 'shared/access/index.ts', tables: ['vw_user_link', 'vw_interface_catalog'], verbs: ['SELECT'] },
]

const REGISTRY = ['tb_interface', 'tb_privilege', 'tb_interface_has_privilege']
const LINK = 'tb_institution_has_user'
const BOOT_ALARM = 'shared/auth/assert-privilege-catalog.ts'
const AUTH_MODULE = 'modules/auth/'
const VERBS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const

// ---------------------------------------------------------------------------------------------------------------------------------
// A varredura: `<verbo> <alvo>` no texto; o alvo é `[qualificador.]nome`, com crase (escapada ou não no TS) e `${…}`.
const BT = '\\\\?`'
const PART = `(?:${BT})?(?:\\$\\{[^}]+\\}|\\w+)(?:${BT})?`
const VERB_RE = new RegExp(
  `\\b(INSERT\\s+(?:IGNORE\\s+)?INTO|REPLACE\\s+INTO|DELETE\\s+FROM|(?<!KEY\\s)(?<!FOR\\s)UPDATE(?:\\s+IGNORE)?|FROM|JOIN)\\s+(${PART}(?:\\s*\\.\\s*${PART})?)`, 'g')

type Site = { file: string; table: string; verb: string }
function scan(): { central: Site[]; dynamic: Site[]; tenantVerbs: Set<string> } {
  const central: Site[] = [], dynamic: Site[] = [], tenantVerbs = new Set<string>()
  for (const f of FILES) {
    const centralVar = CENTRAL_NAME_VARS[f.rel]
    for (const m of f.text.matchAll(VERB_RE)) {
      const raw = m[1].replace(/\s+/g, ' ').toUpperCase()
      const verb = raw.startsWith('INSERT') ? 'INSERT' : raw.startsWith('REPLACE') ? 'REPLACE'
        : raw.startsWith('DELETE') ? 'DELETE' : raw.startsWith('UPDATE') ? 'UPDATE' : 'SELECT'
      const target = m[2].replace(/\\?`/g, '').replace(/\s+/g, '')
      const q = /^(\$\{[^}]+\}|\w+)\.(.+)$/.exec(target)
      const [qualifier, name] = q ? [q[1], q[2]] : ['', target]
      const isCentral = qualifier === 'setes_central' || (centralVar !== undefined && qualifier === `\${${centralVar}}`)
        || (qualifier === '' && /^(tb|vw)_\w+$/.test(name))   // o pool do app abre no `DB_NAME` = o central
      if (isCentral) {
        if (/^(tb|vw)_[a-z0-9_]+$/.test(name)) central.push({ file: f.rel, table: name, verb })
        else dynamic.push({ file: f.rel, table: name, verb })
        // INSERT … ON DUPLICATE KEY UPDATE pede também UPDATE (o trecho até o fim do texto do comando)
        if (verb === 'INSERT') {
          const end = f.text.indexOf('`', m.index! + m[0].length)
          if (/ON\s+DUPLICATE\s+KEY\s+UPDATE/.test(f.text.slice(m.index!, end < 0 ? undefined : end))) {
            ;(/^(tb|vw)_/.test(name) ? central : dynamic).push({ file: f.rel, table: name, verb: 'UPDATE' })
          }
        }
      } else if (/^\$\{|^\w+$/.test(qualifier) && qualifier !== 'information_schema' && qualifier !== '') {
        tenantVerbs.add(verb)
      }
    }
  }
  return { central, dynamic, tenantVerbs }
}
const SCAN = scan()

/** O que o `src` pede: tabela → privilégios, separado em "fora do /auth/*" e "só do /auth/*". UPDATE/DELETE pedem SELECT (o WHERE). */
function expected(): { main: Map<string, Set<string>>; window: Map<string, Set<string>> } {
  const sites: Site[] = [...SCAN.central]
  for (const d of DYNAMIC) for (const t of d.tables) for (const v of d.verbs) sites.push({ file: d.file, table: t, verb: v })
  const byTableVerb = new Map<string, Set<string>>()
  for (const s of sites) {
    const k = `${s.table}|${s.verb}`
    byTableVerb.set(k, (byTableVerb.get(k) ?? new Set()).add(s.file))
  }
  const main = new Map<string, Set<string>>(), window = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, t: string, v: string) => m.set(t, (m.get(t) ?? new Set()).add(v))
  for (const [k, files] of byTableVerb) {
    const [t, v] = k.split('|')
    if ([...files].some(f => !f.startsWith(AUTH_MODULE))) add(main, t, v)
  }
  for (const [t, vs] of main) if (vs.has('UPDATE') || vs.has('DELETE')) vs.add('SELECT')
  for (const [k] of byTableVerb) {
    const [t, v] = k.split('|')
    if (!main.get(t)?.has(v)) add(window, t, v)
  }
  for (const [t, vs] of window) if ((vs.has('UPDATE') || vs.has('DELETE')) && !main.get(t)?.has('SELECT')) vs.add('SELECT')
  return { main, window }
}
const flat = (m: Map<string, Set<string>>) =>
  [...m].map(([t, vs]) => `${t}: ${VERBS.filter(v => vs.has(v)).join(', ')}${[...vs].filter(v => !(VERBS as readonly string[]).includes(v)).join(', ')}`).sort()

const DOC = readGrantsFile()
const DOC_TEXT = fs.readFileSync(GRANTS_FILE, 'utf8')

describe('o documento das contas (ops/grants.sql) = a varredura do src', () => {
  it('a varredura acha o central (sanidade: mais de 40 tabelas, o registro, o vínculo, o ator e o alarme do boot)', () => {
    const tables = new Set(SCAN.central.map(s => s.table))
    expect(tables.size).toBeGreaterThan(40)
    for (const t of [...REGISTRY, LINK, 'tb_user', 'tb_entity', 'tb_institution']) expect([t, tables.has(t)]).toEqual([t, true])
  })

  it('(1) §central = o que o src faz no central fora do /auth/* — nem a menos, nem a mais', () => {
    expect(flat(grantedByTable(DOC.central))).toEqual(flat(expected().main))
  })

  it('(2) §ate-a-janela = o que SÓ o /auth/* faz (marcado: sai com o módulo na janela)', () => {
    expect(flat(grantedByTable(DOC['ate-a-janela']))).toEqual(flat(expected().window))
    // quem escreve o que está nele é só o módulo
    const windowTables = new Set(grantedByTable(DOC['ate-a-janela']).keys())
    const writersOutside = SCAN.central.filter(s => windowTables.has(s.table) && s.verb !== 'SELECT' && !s.file.startsWith(AUTH_MODULE))
      .filter(s => !(s.table === LINK))
    expect(writersOutside).toEqual([])
  })

  it('(3) nenhuma escrita no REGISTRO nem no VÍNCULO no §central; a do vínculo é só o aceite do /auth/*; o alarme do boot lê o registro', () => {
    const central = grantedByTable(DOC.central)
    for (const t of [...REGISTRY, LINK]) expect([t, [...(central.get(t) ?? [])]]).toEqual([t, ['SELECT']])
    const linkWriters = SCAN.central.filter(s => s.table === LINK && s.verb !== 'SELECT').map(s => `${s.file} ${s.verb}`)
    expect([...new Set(linkWriters)]).toEqual(['modules/auth/auth.repository.ts UPDATE'])
    expect([...(grantedByTable(DOC['ate-a-janela']).get(LINK) ?? [])]).toEqual(['UPDATE'])
    for (const t of REGISTRY) {
      expect([t, SCAN.central.some(s => s.file === BOOT_ALARM && s.table === t && s.verb === 'SELECT')]).toEqual([t, true])
    }
    // nenhum DELETE no central, em seção nenhuma
    expect(SCAN.central.filter(s => s.verb === 'DELETE' || s.verb === 'REPLACE')).toEqual([])
  })

  it('(4a) os nomes dinâmicos do central: cada site está na lista, e cada tabela da lista está escrita no arquivo de origem', () => {
    const listed = new Set(DYNAMIC.map(d => d.file))
    expect([...new Set(SCAN.dynamic.map(s => s.file))].filter(f => !listed.has(f)).sort()).toEqual([])
    for (const d of DYNAMIC) {
      expect([d.file, SCAN.dynamic.some(s => s.file === d.file)]).toEqual([d.file, true])
      for (const t of d.tables) expect([d.file, t, textOf(d.file).includes(`'${t}'`)]).toEqual([d.file, t, true])
      const found = new Set(SCAN.dynamic.filter(s => s.file === d.file).map(s => s.verb))
      expect([d.file, [...found].sort()]).toEqual([d.file, [...d.verbs].sort()])
    }
  })

  it('(4b) o nome do central como VALOR só nos arquivos nomeados (e com a variável que a varredura lê como central)', () => {
    const asValue: Record<string, number> = {}, qualified: Record<string, number> = {}
    for (const f of FILES) {
      const n = [...f.text.matchAll(/(['"`])setes_central\1/g)].length
      if (n) asValue[f.rel] = n
      const q = [...f.text.matchAll(/(['"`])setes_central\.[^'"`\s]*\1/g)].length
      if (q) qualified[f.rel] = q
    }
    const expectedValues: Record<string, number> = { ...INFO_SCHEMA_LITERALS }
    for (const f of Object.keys(CENTRAL_NAME_VARS)) expectedValues[f] = (expectedValues[f] ?? 0) + 1
    expect(asValue).toEqual(expectedValues)
    expect(qualified).toEqual(QUALIFIED_NAME_VALUES)
    for (const [f, v] of Object.entries(CENTRAL_NAME_VARS)) {
      expect([f, new RegExp(`\\b${v}\\s*(?::\\s*\\w+\\s*)?=\\s*'setes_central'`).test(textOf(f))]).toEqual([f, true])
    }
    for (const [f, n] of Object.entries(INFO_SCHEMA_LITERALS)) {
      expect([f, [...textOf(f).matchAll(/_SCHEMA\s*=\s*'setes_central'/g)].length]).toEqual([f, n])
    }
  })

  it('(5) §por-schema = o GRANT do onboarding; o src só faz DML nos clientes; nenhum DDL fora de src/migrations/', () => {
    expect(DOC['por-schema']).toEqual([`GRANT ${TENANT_SCHEMA_PRIVILEGES.join(', ')} ON \`__SCHEMA__\`.* TO '${APP_ACCOUNT_USER}'@'%'`])
    expect(renderStatement(DOC['por-schema'][0], { central: 'setes_central', schema: 'setes_alpha' })).toBe(tenantGrantStatement('setes_alpha'))
    expect([...SCAN.tenantVerbs].filter(v => !(TENANT_SCHEMA_PRIVILEGES as readonly string[]).includes(v)).sort()).toEqual([])
    // o SHOW VIEW existe por causa do corpo da vw_user_access que o boot lê
    expect(FILES.some(f => /information_schema\.VIEWS/.test(f.text) && /vw_user_access/.test(f.text))).toBe(true)
    const ddl = /\b(CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMPORARY\s+)?(?:TABLE|DATABASE|SCHEMA|VIEW|TRIGGER|PROCEDURE|FUNCTION|USER|INDEX|EVENT)|ALTER\s+(?:TABLE|DATABASE|SCHEMA|USER|VIEW)|DROP\s+(?:TEMPORARY\s+)?(?:TABLE|DATABASE|SCHEMA|VIEW|TRIGGER|PROCEDURE|FUNCTION|USER|INDEX)|TRUNCATE\b|RENAME\s+TABLE|GRANT\s+[A-Z ,]+\s+ON|REVOKE\s+[A-Z]|LOCK\s+TABLES|LOAD\s+DATA|SET\s+GLOBAL)/g
    expect(FILES.flatMap(f => [...f.text.matchAll(ddl)].map(m => `${f.rel}: ${m[1].replace(/\s+/g, ' ')}`))).toEqual([])
  })

  it('(6) §conta e §migracao na forma; a conta de migração = a do .env.example; nenhuma senha real nem nome de central no documento', () => {
    // o ALTER USER põe a senha também na conta que já existe (no dev a `setes_api`@`%` existe SEM senha — o IF NOT EXISTS a pularia)
    expect(DOC.conta).toEqual([
      `CREATE USER IF NOT EXISTS '${APP_ACCOUNT_USER}'@'%' IDENTIFIED BY '<SENHA_SETES_API>'`,
      `ALTER USER '${APP_ACCOUNT_USER}'@'%' IDENTIFIED BY '<SENHA_SETES_API>'`,
    ])
    expect(DOC.migracao).toEqual([
      "CREATE USER IF NOT EXISTS 'setes_migration'@'%' IDENTIFIED BY '<SENHA_SETES_MIGRATION>'",
      "GRANT ALL PRIVILEGES ON *.* TO 'setes_migration'@'%' WITH GRANT OPTION",
    ])
    expect(/^DB_MIGRATION_USER=setes_migration$/m.test(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'))).toBe(true)
    const statements = Object.values(DOC).flat()
    expect(statements.filter(s => /IDENTIFIED BY '(?!<SENHA_)/.test(s))).toEqual([])
    expect(statements.filter(s => /setes_central/.test(s))).toEqual([])
    expect(statements.filter(s => / ON `?[a-z]/.test(s) && !/ON `(__CENTRAL__|__SCHEMA__)`/.test(s) && !/ON \*\.\*/.test(s))).toEqual([])
    // o leitor recusa forma torta: seção desconhecida, comando fora de seção, comando sem ";"
    expect(() => parseGrantsFile('-- @@outra\nGRANT X;')).toThrow(/seção desconhecida/)
    expect(() => parseGrantsFile('GRANT X;')).toThrow(/fora de seção/)
    expect(() => parseGrantsFile('-- @@central\nGRANT X')).toThrow(/sem ";"/)
    expect(DOC_TEXT).toMatch(/-- @@ate-a-janela/)
  })

  it('o renderizador: central de verdade ou descartável, conta trocada, senha como parâmetro, schema escapado', () => {
    const g = DOC.central.find(s => s.includes('`tb_entity`'))!
    expect(renderStatement(g, { central: 'auth_api_adv_e7p2', account: 'setes_adv_e7p2_app' }))
      .toBe("GRANT SELECT, INSERT, UPDATE ON `auth_api_adv_e7p2`.`tb_entity` TO 'setes_adv_e7p2_app'@'%'")
    expect(renderStatement(DOC.conta[0], { central: 'setes_central' }))
      .toBe("CREATE USER IF NOT EXISTS 'setes_api'@'%' IDENTIFIED BY ?")
    expect(renderStatement(DOC.conta[1], { central: 'setes_central', account: 'setes_adv_e7p2_app' }))
      .toBe("ALTER USER 'setes_adv_e7p2_app'@'%' IDENTIFIED BY ?")
    expect(() => renderStatement(g, { central: 'setes_setes' })).toThrow(/central inválido/)
    expect(() => renderStatement(g, { central: 'setes_central', account: "x'@'%" })).toThrow(/conta inválida/)
    expect(() => renderStatement(DOC['por-schema'][0], { central: 'setes_central' })).toThrow(/sem o schema/)
    expect(() => renderStatement(DOC['por-schema'][0], { central: 'setes_central', schema: 'setes_central' })).toThrow(/inválido/)
  })
})
