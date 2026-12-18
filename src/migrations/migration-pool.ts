import mysql from 'mysql2/promise'
import dotenv from 'dotenv'
// caminho relativo: os scripts `errors:gen`/`fields:gen` rodam pelo tsx sem o `tsconfig-paths`
import logger from '../shared/logger/logger'
dotenv.config()

/**
 * A conta de MIGRAÇÃO (setes-api:AUTH.E7.P2.T3 — P-1, P-7, P-10; ficha §6 item 5; PADROES_BANCO §11 regra 5). Dois pools no processo:
 * o do app (`@shared/db/connection`, `DB_USER` — a conta própria `setes_api` depois da janela, só DML) e ESTE, que roda o que pede DDL,
 * gatilho e GRANT: o runner das migrations (o `CREATE SCHEMA` do onboarding e o GRANT do schema novo à conta do app), a conferência dos
 * gatilhos da F2a no boot (o `information_schema.TRIGGERS` só mostra o corpo a quem tem TRIGGER), as sondas de METADADO do central no
 * boot (o `information_schema.CHECK_CONSTRAINTS` do 10.4 só mostra o central a quem tem privilégio NO BANCO — AUTH.E7.P4, PM-57) e os
 * scripts de banco.
 *
 * - Sem `DB_MIGRATION_USER`/`DB_MIGRATION_PASSWORD` o setes-api NÃO sobe — nunca cai para `DB_USER` (a conta do app não tem DDL depois
 *   da janela; cair para ela esconderia a falta até a 1ª migration). A MESMA conta nos dois papéis também é recusada.
 * - Os nomes `DB_MIGRATION_*` só existem em `src/migrations/` e nos scripts de banco nomeados (cerca `auth-e7-p2-migration-account-fence`).
 * - Pool PREGUIÇOSO: importar o runner (os testes o importam) não lê o `.env` nem abre conexão; o 1º uso confere a conta.
 * - Num teste de UNIDADE (jest, arquivo fora de `*.live.test.ts`) o pool REAL é recusado: o teste que exercita o runner dubla este módulo.
 *   O `.env` da worktree aponta o servidor que guarda o banco vivo — um teste que esquecesse o dublê rodaria migrations de verdade nele.
 */

export interface MigrationAccount { user: string; password: string }

/** A conta de migração do `.env`, conferida: presente, com senha, e DIFERENTE da conta do app. */
export function migrationAccount(env: NodeJS.ProcessEnv = process.env): MigrationAccount {
  const user = (env.DB_MIGRATION_USER ?? '').trim()
  const password = env.DB_MIGRATION_PASSWORD ?? ''
  if (!user || !password) {
    throw new Error('DB_MIGRATION_USER/DB_MIGRATION_PASSWORD ausentes no .env — sem a conta de migração o setes-api NÃO sobe '
      + '(nunca cai para DB_USER: a conta do app não tem DDL nem GRANT; AUTH.E7.P2.T3)')
  }
  if (user === (env.DB_USER ?? '').trim()) {
    throw new Error(`DB_MIGRATION_USER igual a DB_USER (${user}) — a conta de migração e a do app são DUAS contas (AUTH.E7.P2.T3, P-1)`)
  }
  return { user, password }
}

/** Num teste de unidade, o arquivo em execução (o `expect` global do jest); fora do jest, nulo. */
function unitTestPath(): string | null {
  if (process.env.JEST_WORKER_ID === undefined) return null
  const state = (globalThis as { expect?: { getState?: () => { testPath?: string } } }).expect?.getState?.()
  const testPath = String(state?.testPath ?? '')
  return /\.live\.test\.ts$/.test(testPath) ? null : (testPath || '(teste sem caminho)')
}

let pool: mysql.Pool | null = null

/** O pool da conta de migração (criado no 1º uso; mesmas invariantes de sessão do pool do app: REPEATABLE READ e UTC). */
export function migrationPool(): mysql.Pool {
  if (pool) return pool
  const inUnitTest = unitTestPath()
  if (inUnitTest !== null) {
    throw new Error(`pool de MIGRAÇÃO real pedido num teste de unidade (${inUnitTest}) — dublar ../migrations/migration-pool; `
      + 'só um *.live.test.ts (npm run test:live) abre a conta de migração')
  }
  const { user, password } = migrationAccount()
  pool = mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user,
    password,
    waitForConnections: true,
    connectionLimit: 4,
    decimalNumbers: true,
    timezone: 'Z',
  })
  pool.on('connection', conn => {
    const raw = conn as unknown as { query: (sql: string, cb: (err: unknown) => void) => void }
    const onFail = (what: string) => (err: unknown) => { if (err) logger.error(`Conexão de migração sem ${what}`, { err }) }
    raw.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ', onFail('REPEATABLE READ (Q-G17)'))
    raw.query(`SET time_zone = '+00:00'`, onFail("time_zone '+00:00' (Q-TZ1)"))
  })
  return pool
}

/** Boot: a conta de migração conecta e é ela mesma (não a do app). Devolve o resumo para o log. */
export async function assertMigrationAccount(q: Pick<mysql.Pool, 'query'> = migrationPool()): Promise<string> {
  const { user } = migrationAccount()
  const [rows] = await q.query<mysql.RowDataPacket[]>('SELECT CURRENT_USER() AS me')
  const me = String(rows[0]?.me ?? '')
  if (me.split('@')[0] !== user) throw new Error(`a conta de migração conectou como ${me || 'desconhecida'}, não como ${user}`)
  return me
}

/** Scripts e testes ao vivo: fecha o pool (o próximo uso cria outro). */
export async function endMigrationPool(): Promise<void> {
  const p = pool
  pool = null
  if (p) await p.end()
}
