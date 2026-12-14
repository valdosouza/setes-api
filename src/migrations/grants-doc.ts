/**
 * O documento das contas do setes-api no banco (`ops/grants.sql` — setes-api:AUTH.E7.P2.T3; P-1, P-2, P-10; molde setes-sync
 * `src/shared/db/grants-plan.ts` e auth-api `ops/grants.sql`): ler as seções e RENDERIZAR um comando para um central, uma conta e um
 * schema de cliente. Puro (sem banco): quem lê é a varredura (`auth-e7-p2-grants-scan.test.ts`), o teste ao vivo
 * (`auth-e7-p2-grants.live.test.ts`) e o aplicador dos schemas que já existem (`scripts/grant-tenant-schemas.ts`).
 */
import fs from 'fs'
import path from 'path'
import { APP_ACCOUNT_USER, escapeGrantDbName } from './tenant-grant'

export const GRANTS_FILE = path.resolve(__dirname, '../../ops/grants.sql')
export const CENTRAL_MARK = '__CENTRAL__'
export const SCHEMA_MARK = '__SCHEMA__'
export const APP_PASSWORD_MARK = '<SENHA_SETES_API>'
export const MIGRATION_PASSWORD_MARK = '<SENHA_SETES_MIGRATION>'

export const GRANTS_SECTIONS = ['conta', 'central', 'ate-a-janela', 'por-schema', 'migracao'] as const
export type GrantsSection = typeof GRANTS_SECTIONS[number]

/** As seções do documento (marcadas por `-- @@<nome>`), cada uma com os comandos sem comentário, numa linha, sem o `;`. */
export function parseGrantsFile(text: string): Record<GrantsSection, string[]> {
  const out = Object.fromEntries(GRANTS_SECTIONS.map(s => [s, [] as string[]])) as Record<GrantsSection, string[]>
  let current: GrantsSection | null = null
  let buf = ''
  for (const raw of text.split(/\r?\n/)) {
    const mark = /^--\s*@@([a-z-]+)\s*$/.exec(raw.trim())
    if (mark) {
      if (buf) throw new Error(`comando sem ";" antes da seção ${mark[1]}`)
      if (!(GRANTS_SECTIONS as readonly string[]).includes(mark[1])) throw new Error(`seção desconhecida no grants.sql: ${mark[1]}`)
      current = mark[1] as GrantsSection
      continue
    }
    const line = raw.trim()
    if (!line || line.startsWith('--')) continue
    if (!current) throw new Error(`comando fora de seção no grants.sql: ${line}`)
    buf += (buf ? ' ' : '') + line
    if (line.endsWith(';')) { out[current].push(buf.slice(0, -1).replace(/\s+/g, ' ').trim()); buf = '' }
  }
  if (buf) throw new Error('grants.sql termina sem ";"')
  return out
}

export function readGrantsFile(file = GRANTS_FILE): Record<GrantsSection, string[]> {
  return parseGrantsFile(fs.readFileSync(file, 'utf8'))
}

/** O central de verdade ou a cópia descartável da suíte (o mesmo validador do pacote da auth-api: `assertCentralDbName`). */
const CENTRAL_NAME = /^(setes_central|auth_api_adv[a-z0-9_]*)$/
const ACCOUNT_NAME = /^[a-z][a-z0-9_]{0,31}$/

export interface RenderTarget { central: string; account?: string; schema?: string }

/**
 * Um comando do documento para um alvo: `__CENTRAL__` → o central, `'setes_api'@'%'` → a conta, `__SCHEMA__` → o schema de cliente
 * (escapado: em GRANT de banco o `_` é curinga). A senha NÃO entra: o comando com a marca da senha sai com `?` (parâmetro).
 */
export function renderStatement(stmt: string, t: RenderTarget): string {
  if (!CENTRAL_NAME.test(t.central)) throw new Error(`central inválido para o documento: ${JSON.stringify(t.central)}`)
  const account = t.account ?? APP_ACCOUNT_USER
  if (!ACCOUNT_NAME.test(account)) throw new Error(`conta inválida para o documento: ${JSON.stringify(account)}`)
  let out = stmt.split(`\`${CENTRAL_MARK}\``).join(`\`${t.central}\``)
  out = out.split(`'${APP_ACCOUNT_USER}'@'%'`).join(`'${account}'@'%'`)
  out = out.split(`'${APP_PASSWORD_MARK}'`).join('?').split(`'${MIGRATION_PASSWORD_MARK}'`).join('?')
  if (out.includes(SCHEMA_MARK)) {
    if (!t.schema) throw new Error(`comando por schema sem o schema: ${stmt}`)
    out = out.split(`\`${SCHEMA_MARK}\``).join(`\`${escapeGrantDbName(t.schema)}\``)
  }
  if (out.includes(CENTRAL_MARK) || out.includes(SCHEMA_MARK)) throw new Error(`marca fora da forma \`__X__\` no comando: ${stmt}`)
  return out
}

/** Os privilégios de TABELA de uma lista de GRANT do central: tabela → privilégios (sem a lista de colunas, que o documento não usa). */
export function grantedByTable(stmts: string[], account = APP_ACCOUNT_USER): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const s of stmts) {
    const m = new RegExp(`^GRANT ([A-Z, ]+) ON \`${CENTRAL_MARK}\`\\.\`((?:tb|vw)_[a-z0-9_]+)\` TO '${account}'@'%'$`).exec(s)
    if (!m) throw new Error(`GRANT do central fora da forma (privilégios de tabela, marca __CENTRAL__, conta ${account}): ${s}`)
    const set = out.get(m[2]) ?? new Set<string>()
    for (const p of m[1].split(',').map(x => x.trim())) set.add(p)
    out.set(m[2], set)
  }
  return out
}
