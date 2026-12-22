/// <reference types="jest" />
// F2a, etapa A2 (D-NE77 + gate socrático da A2, achado 10 — prompt_apis_fiscais_isoladas.md §22.9): o setes-api depende
// da biblioteca do núcleo (pelo pacote `vendor/fiscal-api-X.Y.Z.tgz` — D-F221), mas só pode importar a SUPERFÍCIE DE LEITURA `fiscal-api/reading`. O
// `exports` do pacote publica também a raiz (o barrel com o lado de ESCRITA — descritor da família, `withInvoiceTx`, emitente,
// A1); a cerca do núcleo (`ne1a-superficie.test.ts`) vigia daqui de fora, esta vigia de DENTRO, na suíte do próprio setes-api.
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const ROOTS = ['src', 'scripts'].map(d => path.join(__dirname, '..', '..', d))

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? (d.name === 'node_modules' ? [] : walk(path.join(dir, d.name))) : /\.(?:ts|js)$/.test(d.name) ? [path.join(dir, d.name)] : [])
}

// D-CJ2 (frente do CNPJ alfanumérico, 2026-10-15): o 2º subpath permitido é a inscrição federal `fiscal-api/federal-id` — peça PURA
// (sem banco, sem I/O), a regra única do CPF/CNPJ que o `@shared/validation` reexporta. Nada do lado de escrita.
// D-IB129 (fase IBS/CBS, Valdo 2026-11-18 — prompt_fase_ibs_cbs.md §17.7): o 4º subpath é a opção de apuração do IBS/CBS
// `fiscal-api/ibscbs-assessment` — peça PURA (sem banco, sem I/O) com a regra ÚNICA da vigente (D-IB128) e o contrato da view; aceita
// em qualquer arquivo, como o `federal-id`.
// D-NE215 (NF-e, 2026-11-21; setes-api:NFE.E1.P1.T2): o 4º subpath permitido é `fiscal-api/merchandise-total` — peça PURA (sem banco,
// sem I/O) com a fórmula oficial do vNF, lida pelo ERP (que cunha o total do ramo de mercadoria) e pela nfe-api (que confere).
// CAMPO.E10.P1 (D-CF6 e D-CF10; S3 da ficha do fiscal-api:CAMPOS.E1.P1): `fiscal-api/fields` — a regra PURA do motor de campos (catálogo ×
// ajuste do cliente e a conferência do salvar; sem banco, sem HTTP, sem tipo de token), aceita em qualquer arquivo como as outras peças
// puras; o adaptador `@shared/field-config` guarda a leitura, o cache e o 400.
// AUTH.E7.P1 (D-CF10, D-AU25 — a A2): o motor passou a `auth-api/fields`; `fiscal-api/fields` SAI do aceito (recusado em qualquer arquivo)
// e a cerca olha também o pacote da auth-api, onde só `auth-api/fields` é aceito. Os outros subpaths publicados pela v0.4.0
// (`auth-api/access-views`, `auth-api/registry-declaration.json`) ficam recusados até o `setes-api:AUTH.E7.P2` os usar (T6, T7).
// AUTH.E7.P2.T7 (D-AU38, D-AU41): `auth-api/registry-declaration.json` (a declaração do que o código opera) é lido por UM arquivo só,
// `src/shared/auth/registry-declaration.ts`, que o congela e o entrega ao catálogo; em qualquer outro arquivo segue recusado.
// AUTH.E7.P2.T6 (D-AU35, D-AU41): `auth-api/access-views` (o TEXTO das views do veredito) só no runner das migrations (aplica as views
// por schema a cada execução) e no adaptador `@shared/access` (confere as colunas no boot); ele e o vetor `auth-api/access-views-vector.json`
// também nas duas provas da T6, a sem banco e a ao vivo em descartáveis (molde das provas da `fiscal-api/access`).
const ALLOWED = new Set(['fiscal-api/reading', 'fiscal-api/federal-id', 'fiscal-api/ibscbs-assessment', 'fiscal-api/merchandise-total'])
const AUTH_API_ALLOWED = new Set(['auth-api/fields'])
const AUTH_API_ALLOWED_ONLY_IN: Readonly<Record<string, readonly string[]>> = {
  'auth-api/registry-declaration.json': ['src/shared/auth/registry-declaration.ts'],
  'auth-api/access-views': ['src/migrations/runner.ts', 'src/shared/access/index.ts', 'src/__tests__/auth-e7-p2-tenant-views.test.ts',
    'src/__tests__/auth-e7-p2-tenant-views.live.test.ts'],
  'auth-api/access-views-vector.json': ['src/__tests__/auth-e7-p2-tenant-views.test.ts', 'src/__tests__/auth-e7-p2-tenant-views.live.test.ts'],
  // IBS.E9.P2 (P-IBS-23, D-AU40, D-AU43): o leitor do veredito de acesso saiu do núcleo no 8.0.0 e mora em `auth-api/access`, com o mesmo
  // contrato; os mesmos cinco arquivos que liam `fiscal-api/access` (o adaptador e as provas em banco descartável) o leem agora.
  'auth-api/access': ['src/shared/access/index.ts', 'scripts/prove-user-access-views.ts', 'scripts/adv-a1-probe.ts',
    'scripts/adv-a1-delta-probe.ts', 'scripts/measure-access-reads.ts'],
}
// Costura A1 da auth-api (D-AU6, Valdo 2026-10-31): o LEITOR do veredito de acesso era `fiscal-api/access`, só no adaptador e nas provas.
// IBS.E9.P2 (P-IBS-23): o núcleo 8.x não o publica mais (D-AU43) e ele passou a `auth-api/access` (AUTH_API_ALLOWED_ONLY_IN); nenhum
// subpath do núcleo fica restrito a arquivo, e `fiscal-api/access` é recusado em todo arquivo.
const ALLOWED_ONLY_IN: Readonly<Record<string, readonly string[]>> = {}

/**
 * Os nomes de módulo que um fonte importa: `import`/`export … from`, `import x = require()`, `typeof import()`, `require()` e `import()`,
 * com o nome entre aspas OU entre crases sem substituição (gate adversarial do fiscal-api:CAMPOS.E1.P1, 2026-12-02 — o leitor antigo só via
 * a forma entre aspas de `import`/`export`/`require`/`import()`; molde `ne1a-superficie.test.ts` do núcleo).
 */
function moduleSpecs(fileName: string, code: string): string[] {
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const fixed = (e: ts.Node | undefined): string | null =>
    e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null
  const specs: string[] = []
  const visit = (n: ts.Node): void => {
    const spec = (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier ? fixed(n.moduleSpecifier)
      : ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) ? fixed(n.moduleReference.expression)
      : ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) ? fixed(n.argument.literal)
      : ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))
        ? fixed(n.arguments[0]) : null
    if (spec !== null) specs.push(spec)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return specs
}

/** O predicado da cerca: `rel` é o caminho do arquivo a partir da raiz do setes-api, com barras. */
function refused(rel: string, spec: string): boolean {
  if (/^auth-api(?:\/|$)/.test(spec)) {
    if (AUTH_API_ALLOWED.has(spec)) return false
    const authOnlyIn = AUTH_API_ALLOWED_ONLY_IN[spec]
    return !(authOnlyIn && authOnlyIn.includes(rel))
  }
  if (!/^fiscal-api(?:\/|$)/.test(spec) || ALLOWED.has(spec)) return false
  const onlyIn = ALLOWED_ONLY_IN[spec]
  return !(onlyIn && onlyIn.includes(rel))
}

describe('cerca F2a — o setes-api só importa `fiscal-api/reading`, `fiscal-api/federal-id`, `fiscal-api/ibscbs-assessment`, `fiscal-api/merchandise-total` e, da auth-api, `auth-api/fields`, (só no adaptador e nas provas) `auth-api/access`, (só no leitor da declaração) `auth-api/registry-declaration.json` e (só no runner, no adaptador e na prova) `auth-api/access-views`', () => {
  it('nenhum import/require/import() de `fiscal-api` (raiz) ou de outro subpath dele, nem de `auth-api` fora do `auth-api/fields` e dos subpaths nos seus arquivos', () => {
    const bad: string[] = []
    for (const f of ROOTS.flatMap(walk)) {
      if (f === __filename) continue
      const code = fs.readFileSync(f, 'utf8')
      if (!code.includes('fiscal-api') && !code.includes('auth-api')) continue
      const rel = path.relative(path.join(__dirname, '..', '..'), f).replace(/\\/g, '/')
      for (const spec of moduleSpecs(f, code)) if (refused(rel, spec)) bad.push(`${rel}: ${spec}`)
    }
    expect(bad).toEqual([])
  })
  it('o leitor da cerca, com fontes sintéticos: vê aspas e crases, `import x = require()` e `typeof import()`; `auth-api/fields` em qualquer arquivo e `fiscal-api/fields` em nenhum (AUTH.E7.P1), `auth-api/access` só no adaptador e `fiscal-api/access` em nenhum (IBS.E9.P2)', () => {
    const refusedIn = (rel: string, code: string): string[] => moduleSpecs('sintetico.ts', code).filter(s => refused(rel, s))
    const anyFile = 'src/modules/x/x.service.ts'
    // aceitos em qualquer arquivo
    expect(refusedIn(anyFile, "import { resolveFields } from 'auth-api/fields'")).toEqual([])
    expect(refusedIn(anyFile, "export { fieldNameToCamel } from 'auth-api/fields'")).toEqual([])
    expect(refusedIn(anyFile, "export type { ResolvedField } from 'auth-api/fields'")).toEqual([])
    expect(refusedIn(anyFile, 'const f = require(`auth-api/fields`)')).toEqual([])
    expect(refusedIn('src/shared/field-config/field-config.service.ts', "import { resolveFields } from 'auth-api/fields'")).toEqual([])
    expect(refusedIn(anyFile, "import { readInvoice } from 'fiscal-api/reading'")).toEqual([])
    // recusados: a raiz por toda forma de importar, e caminho que não é o subpath publicado
    expect(refusedIn(anyFile, "import x = require('fiscal-api')")).toEqual(['fiscal-api'])
    expect(refusedIn(anyFile, "type T = typeof import('fiscal-api')")).toEqual(['fiscal-api'])
    expect(refusedIn(anyFile, 'const n = require(`fiscal-api`)')).toEqual(['fiscal-api'])
    expect(refusedIn(anyFile, 'const n = import(`fiscal-api`)')).toEqual(['fiscal-api'])
    expect(refusedIn(anyFile, "import 'fiscal-api'")).toEqual(['fiscal-api'])
    expect(refusedIn(anyFile, "import { x } from 'fiscal-api/fields/fields'")).toEqual(['fiscal-api/fields/fields'])
    expect(refusedIn(anyFile, "import { x } from 'fiscal-api/dist/fields'")).toEqual(['fiscal-api/dist/fields'])
    expect(refusedIn(anyFile, "import { x } from 'fiscal-api/fieldsx'")).toEqual(['fiscal-api/fieldsx'])
    // AUTH.E7.P1: o motor de campos do núcleo saiu — `fiscal-api/fields` recusado em todo arquivo, por toda forma de importar
    expect(refusedIn(anyFile, "import { resolveFields } from 'fiscal-api/fields'")).toEqual(['fiscal-api/fields'])
    expect(refusedIn('src/shared/field-config/field-config.service.ts', "export { fieldNameToCamel } from 'fiscal-api/fields'")).toEqual(['fiscal-api/fields'])
    expect(refusedIn(anyFile, "export type { ResolvedField } from 'fiscal-api/fields'")).toEqual(['fiscal-api/fields'])
    expect(refusedIn(anyFile, 'const f = require(`fiscal-api/fields`)')).toEqual(['fiscal-api/fields'])
    // auth-api: a raiz, caminho interno, e os subpaths fora dos seus arquivos (T6: as views; T7: a declaração)
    expect(refusedIn(anyFile, "import x = require('auth-api')")).toEqual(['auth-api'])
    expect(refusedIn(anyFile, "type T = typeof import('auth-api')")).toEqual(['auth-api'])
    expect(refusedIn(anyFile, 'const n = import(`auth-api`)')).toEqual(['auth-api'])
    expect(refusedIn(anyFile, "import { x } from 'auth-api/fields/fields'")).toEqual(['auth-api/fields/fields'])
    expect(refusedIn(anyFile, "import { x } from 'auth-api/dist/fields'")).toEqual(['auth-api/dist/fields'])
    expect(refusedIn(anyFile, "import { x } from 'auth-api/fieldsx'")).toEqual(['auth-api/fieldsx'])
    expect(refusedIn(anyFile, "import { v } from 'auth-api/access-views'")).toEqual(['auth-api/access-views'])
    expect(refusedIn('src/migrations/runner.ts', "import { tenantViewStatements } from 'auth-api/access-views'")).toEqual([])
    expect(refusedIn('src/shared/access/index.ts', "import { VIEW_COLUMNS } from 'auth-api/access-views'")).toEqual([])
    expect(refusedIn('src/migrations/migration-pool.ts', "import { tenantViewStatements } from 'auth-api/access-views'"))
      .toEqual(['auth-api/access-views'])
    expect(refusedIn('src/migrations/runner.ts', "import v from 'auth-api/access-views-vector.json'")).toEqual(['auth-api/access-views-vector.json'])
    expect(refusedIn(anyFile, "import d from 'auth-api/registry-declaration.json'")).toEqual(['auth-api/registry-declaration.json'])
    expect(refusedIn('src/shared/auth/privilege-catalog.ts', 'const d = require(`auth-api/registry-declaration.json`)'))
      .toEqual(['auth-api/registry-declaration.json'])
    expect(refusedIn('src/shared/auth/registry-declaration.ts', "import declaration from 'auth-api/registry-declaration.json'")).toEqual([])
    expect(refusedIn('src/shared/auth/registry-declaration.ts', "import v from 'auth-api/access-views-vector.json'"))
      .toEqual(['auth-api/access-views-vector.json'])
    expect(refusedIn(anyFile, "import p from 'auth-api/package.json'")).toEqual(['auth-api/package.json'])
    // o leitor do veredito de acesso: `auth-api/access` só no adaptador e nas provas; `fiscal-api/access` saiu do núcleo (8.0.0) e é
    // recusado em todo arquivo, inclusive no adaptador (IBS.E9.P2, P-IBS-23)
    expect(refusedIn('src/shared/access/index.ts', "import * as lib from 'auth-api/access'")).toEqual([])
    expect(refusedIn('scripts/adv-a1-probe.ts', "import { accessVerdict } from 'auth-api/access'")).toEqual([])
    expect(refusedIn(anyFile, "import { a } from 'auth-api/access'")).toEqual(['auth-api/access'])
    expect(refusedIn('src/shared/access/index.ts', "import { a } from 'fiscal-api/access'")).toEqual(['fiscal-api/access'])
    expect(refusedIn(anyFile, "import { a } from 'fiscal-api/access'")).toEqual(['fiscal-api/access'])
  })
  it('a dependência existe e aponta para o PACOTE versionado do núcleo, guardado no repositório (D-F221/D-F222 — nunca a pasta irmã)', () => {
    const root = path.join(__dirname, '..', '..')
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const spec = String(pkg.dependencies['fiscal-api'])
    expect(spec).toMatch(/^file:vendor\/fiscal-api-\d+\.\d+\.\d+(?:-[0-9a-z]+(?:\.[0-9a-z]+)*)?\.tgz$/)   // rascunho só fora do main (D-F226 — fiscal-api-package-fence)
    expect(fs.existsSync(path.join(root, spec.slice('file:'.length)))).toBe(true)
  })
  it('o driver do banco do ERP é decisão do setes-api: `mysql2` em versão EXATA, nunca faixa (D-F227 — o núcleo não o move pelo dedupe)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'))
    expect(pkg.dependencies['mysql2']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
