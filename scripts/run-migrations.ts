// =====================================================================
// Aplica as migrations pendentes em TODOS os schemas de cliente ativos
// (mesma engine do boot da API — runMigrationsForSchema/_migrations).
// Uso: npx tsx --require tsconfig-paths/register scripts/run-migrations.ts
// =====================================================================
import dotenv from 'dotenv'
dotenv.config()

import { runMigrationsForAllInstitutions } from '../src/migrations/runner'
import { endMigrationPool } from '../src/migrations/migration-pool'

// AUTH.E7.P2.T3: pela conta de MIGRAÇÃO (DB_MIGRATION_USER) — o runner não usa a conta do app
async function main() {
  await runMigrationsForAllInstitutions()
  await endMigrationPool()
}

main().catch(err => {
  console.error('[run-migrations] FALHA:', err.message ?? err)
  process.exit(1)
})
