/// <reference types="jest" />
// setes-api:AUTH.E7.P4.T1 (PM-57; ficha projetos/setes-api/SUBJECT/ENTIDADE_UNICA/ficha-auth-e7-p4-sondas-do-central.md §5): as sondas do
// boot que leem METADADO do `setes_central` vão pela conta de MIGRAÇÃO. No MariaDB 10.4 o `information_schema.CHECK_CONSTRAINTS` só mostra
// o banco a quem tem privilégio NO BANCO, e no central a conta do app (`setes_api`) só tem privilégio por tabela (`ops/grants.sql`
// §central): pela conta do app ela vê 0 CHECKs, e o boot não sobe (o fato do PM-57, medido no dev em 2026-12-18: 0 de 33). Sem banco: lê
// os arquivos.
//   (1) no `server.ts`, toda função `assert*` importada de um módulo da lista do CENTRAL do item 3 é chamada com `migrationPool()` —
//       nunca sem conta (o padrão das sondas era o pool do app) nem com `pool`;
//   (2) a conferência da conta de migração vem ANTES da 1ª sonda do central (sem a conta, a mensagem seria a da sonda, e enganosa);
//   (3) os arquivos de produção que leem `FROM information_schema.CHECK_CONSTRAINTS` estão todos CLASSIFICADOS: os do central (lidos pela
//       conta de migração, item 1) e os por schema de cliente (a conta do app tem GRANT por schema e vê os CHECKs: 37 de 37 no dev).
//       Arquivo novo fora das duas listas reprova até ser classificado.
// Limite escolhido (ficha §5): a cerca trava só o `CHECK_CONSTRAINTS`, a única view que a medição mostrou sumir por inteiro. Uma sonda
// que leia `COLUMNS` ou `STATISTICS` de uma tabela do central SEM GRANT à `setes_api` também cairia pela conta do app, com mensagem
// enganosa ("a migration não rodou"); isso está no PADROES_BANCO, item (f), conhecimento negativo (4), sem trava aqui.
import fs from 'fs'
import path from 'path'

const SRC = path.resolve(__dirname, '..')
const rel = (p: string) => path.relative(SRC, p).split(path.sep).join('/')
// a varredura do molde `auth-e7-p2-migration-account.test.ts`: só `.ts`, sem `__tests__`, `test-setup` e `migrations/sql`
function productionFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return ['__tests__', 'test-setup'].includes(rel(p)) || rel(p) === 'migrations/sql' ? [] : productionFiles(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}
/** Comentários fora (a forma do `auth-e7-p2-grants-scan`); linhas mantidas. */
function withoutComments(text: string): string {
  return text
    .replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, (m, lead: string) => lead + m.slice(lead.length).replace(/[^\n]/g, ''))
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** Lê os CHECKs do `setes_central` — no boot, pela conta de migração. */
const CENTRAL_CHECK_READERS = [
  'shared/catalog-owner/index.ts',
  'shared/catalog/vendor-only.ts',   // MENU.E3.P6 (PM-42): a marca "tela só da Setes" (script central 89)
  'shared/fiscal/company-cnpj-form.ts',
  'shared/user/invite.ts',
] as const
/** Lê os CHECKs de cada schema de cliente — a conta do app tem GRANT por schema e os vê. */
const TENANT_CHECK_READERS = [
  'shared/ibscbs-assessment/index.ts',
  'shared/ibscbs-regular/index.ts',
  'shared/ibscbs-simples-rate/index.ts',
  'shared/invoice-sequence-control/sequence-checks.ts',
  'shared/invoice/invoice-cancel-waiver-check.ts',
  'shared/product-kind/index.ts',
  'shared/taxes-ibscbs/index.ts',
] as const

/** O especificador de import de um arquivo de `src/shared` (`shared/x/index.ts` → `@shared/x`). */
const moduleOf = (file: string) => '@' + file.replace(/(\/index)?\.ts$/, '')

const SERVER = withoutComments(fs.readFileSync(path.join(SRC, 'server.ts'), 'utf8'))

/** As funções `assert*` que o `server.ts` importa dos módulos do central. */
function centralProbes(server: string): string[] {
  const modules = new Set(CENTRAL_CHECK_READERS.map(moduleOf))
  const names: string[] = []
  for (const m of server.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
    if (!modules.has(m[2])) continue
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop()!.trim()
      if (/^assert\w*$/.test(name)) names.push(name)
    }
  }
  return names.sort()
}

/** Cada chamada `nome(...)` no texto, com o argumento (parênteses balanceados) e a posição. */
function callsOf(text: string, name: string): Array<{ at: number; args: string }> {
  const out: Array<{ at: number; args: string }> = []
  for (const m of text.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))) {
    const open = m.index! + m[0].length
    let depth = 1, i = open
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '(') depth++
      else if (text[i] === ')') depth--
    }
    out.push({ at: m.index!, args: text.slice(open, i - 1).replace(/\s+/g, ' ').trim() })
  }
  return out
}

describe('AUTH.E7.P4: as sondas do central leem pela conta de migração (PM-57)', () => {
  it('(1) no server.ts, toda sonda importada de um módulo do central é chamada com migrationPool() — nunca sem conta nem com pool', () => {
    const probes = centralProbes(SERVER)
    // as quatro de hoje (ficha §5); um módulo novo na lista do central entra aqui sem mudar a cerca
    expect(probes).toEqual(expect.arrayContaining([
      'assertCompanyCnpjFormCheck', 'assertInstitutionSourceKindSchema', 'assertInviteSchema', 'assertPasswordAuthorSchema',
    ]))
    const wrong: string[] = []
    for (const name of probes) {
      const calls = callsOf(SERVER, name)
      if (calls.length === 0) wrong.push(`${name}: importada e nunca chamada`)
      for (const c of calls) if (c.args !== 'migrationPool()') wrong.push(`${name}(${c.args})`)
    }
    expect(wrong).toEqual([])
  })

  it('(2) a conta de migração é conferida ANTES da 1ª sonda do central', () => {
    const account = callsOf(SERVER, 'assertMigrationAccount').filter(c => /\bawait\s*$/.test(SERVER.slice(0, c.at)))
    expect(account).toHaveLength(1)
    const first = Math.min(...centralProbes(SERVER).flatMap(n => callsOf(SERVER, n).map(c => c.at)))
    expect(Number.isFinite(first)).toBe(true)
    expect(account[0].at < first).toBe(true)
  })

  it('(3) quem lê FROM information_schema.CHECK_CONSTRAINTS está classificado: central (conta de migração) ou por schema de cliente', () => {
    const readers = productionFiles()
      .filter(f => /\bFROM\s+information_schema\.CHECK_CONSTRAINTS\b/i.test(withoutComments(fs.readFileSync(f, 'utf8'))))
      .map(rel)
      .sort()
    expect(CENTRAL_CHECK_READERS.filter(f => (TENANT_CHECK_READERS as readonly string[]).includes(f))).toEqual([])
    expect(readers).toEqual([...CENTRAL_CHECK_READERS, ...TENANT_CHECK_READERS].sort())
  })
})
