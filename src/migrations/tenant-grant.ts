/**
 * O GRANT da conta do app em cada schema de CLIENTE (setes-api:AUTH.E7.P2.T3 — P-2, P-10; ficha §6 item 5; `ops/grants.sql` §2).
 *
 * - A conta do app tem nome FIXO `setes_api` (P-2: o gatilho de lista positiva da D-AU27 e o GRANT falam do mesmo nome).
 * - O que ela recebe por schema é o que o SQL do `src/` faz nos schemas de cliente — a varredura confere (`auth-e7-p2-grants-scan`):
 *   leitura e DML (sem DDL: as migrations são da conta de migração) e SHOW VIEW (o boot lê o corpo da `vw_user_access` de cada schema —
 *   `assertAccessSchemaViews`). O escritor das tabelas de acesso do schema é recusado pelo gatilho por schema (mudança 6), não aqui: o
 *   MariaDB 10.4 não revoga uma tabela de dentro de um GRANT de schema.
 * - Dado pela conta de MIGRAÇÃO no ONBOARDING (logo depois do `CREATE SCHEMA` — `runMigrationsForSchema(…, { grantApp: true })`) e na
 *   reativação pela edição (o mesmo provisionamento); aos schemas que já existem, por `scripts/grant-tenant-schemas.ts` no ato da janela.
 *   O boot NÃO dá GRANT.
 */
export const APP_ACCOUNT_USER = 'setes_api'
export const TENANT_SCHEMA_PRIVILEGES = Object.freeze(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SHOW VIEW'] as const)

/** No JS o `$` sem a flag `m` só casa no fim do texto (PADROES §11 regra 16): `setes_a\n` é recusado. */
const TENANT_SCHEMA = /^setes_[a-z0-9_]+$/

/** Schema de cliente aceito: `setes_` + [a-z0-9_], até 64, nunca `setes_central` (molde setes-sync `grants-plan.ts`). */
export function isValidTenantSchema(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 64 && name !== 'setes_central' && TENANT_SCHEMA.test(name)
}

/** Em GRANT de BANCO o `_` é curinga (`setes_a_b` casaria `setesXaYb`): o nome sai com `\_` (o `%` não passa no validador). */
export function escapeGrantDbName(name: string): string {
  if (!isValidTenantSchema(name)) throw new Error(`schema de cliente inválido para o GRANT da conta do app: ${JSON.stringify(name)}`)
  return name.replace(/_/g, '\\_')
}

/**
 * Antes do GRANT, a conta do app TEM de existir: num MariaDB sem `NO_AUTO_CREATE_USER` no `sql_mode`, GRANT a conta inexistente CRIA a
 * conta SEM senha (molde auth-api `ops/grants.sql` §4). A conta de migração lê o `mysql.user` (ALL ON *.*).
 */
export const APP_ACCOUNT_EXISTS_SQL = "SELECT COUNT(*) AS n FROM mysql.user WHERE User = ? AND Host = '%'"
export async function assertAppAccountExists(q: { query: (sql: string, params?: unknown[]) => Promise<unknown> }): Promise<void> {
  const [rows] = await q.query(APP_ACCOUNT_EXISTS_SQL, [APP_ACCOUNT_USER]) as [Array<{ n: number | string }>]
  if (Number(rows?.[0]?.n ?? 0) !== 1) {
    throw new Error(`a conta do app '${APP_ACCOUNT_USER}'@'%' não existe — crie-a pelo ops/grants.sql (§conta) antes do GRANT do schema `
      + '(GRANT a conta inexistente a criaria sem senha)')
  }
}

/** O comando do GRANT de um schema de cliente à conta do app (o nome conferido e escapado: nunca `setes_central`). */
export function tenantGrantStatement(schemaName: string): string {
  return `GRANT ${TENANT_SCHEMA_PRIVILEGES.join(', ')} ON \`${escapeGrantDbName(schemaName)}\`.* TO '${APP_ACCOUNT_USER}'@'%'`
}

/**
 * O plano do aplicador dos schemas que JÁ existem (`scripts/grant-tenant-schemas.ts`, no ato da janela): um GRANT por schema de
 * estabelecimento não apagado (ativo ou não — o inativo volta pela reativação, que também dá o GRANT; dar antes não abre nada) cujo
 * schema existe no servidor. Nome fora da forma ou schema ausente: pulado, com o motivo (nunca um GRANT torto).
 */
export function planTenantGrants(institutionSchemas: unknown[], existingSchemas: string[]): {
  statements: string[]; skipped: { name: string; reason: string }[]
} {
  const exists = new Set(existingSchemas)
  const statements: string[] = [], skipped: { name: string; reason: string }[] = [], seen = new Set<string>()
  for (const raw of institutionSchemas) {
    const name = String(raw)
    if (seen.has(name)) continue
    seen.add(name)
    if (!isValidTenantSchema(raw)) skipped.push({ name, reason: 'nome fora da forma setes_[a-z0-9_] (ou o central)' })
    else if (!exists.has(name)) skipped.push({ name, reason: 'o schema não existe no servidor' })
    else statements.push(tenantGrantStatement(name))
  }
  return { statements, skipped }
}
