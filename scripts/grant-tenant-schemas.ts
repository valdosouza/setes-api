/**
 * O GRANT por schema da conta do app (`setes_api`) aos schemas de cliente que JÁ existem (setes-api:AUTH.E7.P2.T3; `ops/grants.sql`
 * §por-schema; ficha §6 item 5). Roda no ATO DA JANELA, depois do §conta e do §central do documento; o schema NOVO recebe o mesmo GRANT
 * no onboarding (`runMigrationsForSchema(…, { grantApp: true })`). O boot NÃO dá GRANT.
 *
 * USO (na pasta do projeto):
 *   npm run grants:tenants              ensaio: mostra os comandos e não grava nada
 *   npm run grants:tenants -- --vai     aplica
 *
 * Pela conta de MIGRAÇÃO (`DB_MIGRATION_USER` — tem GRANT OPTION). Para antes de gravar se a conta do app não existir (GRANT a conta
 * inexistente a criaria sem senha) ou se houver conta que tomaria a conexão antes da `setes_api@%` (anônima ou `setes_api@localhost`).
 * Rodar de novo é seguro (o GRANT só soma).
 */
import dotenv from 'dotenv'
import { migrationPool, endMigrationPool } from '../src/migrations/migration-pool'
import { APP_ACCOUNT_USER, assertAppAccountExists, planTenantGrants } from '../src/migrations/tenant-grant'

dotenv.config()

export function parseArgs(argv: string[]): { apply: boolean } {
  const unknown = argv.filter(a => a !== '--vai')
  if (unknown.length) throw new Error(`Argumento desconhecido: ${unknown.join(' ')} (use --vai para aplicar)`)
  return { apply: argv.includes('--vai') }
}

async function main(): Promise<number> {
  const { apply } = parseArgs(process.argv.slice(2))
  const pool = migrationPool()
  try {
    await assertAppAccountExists(pool)
    const [accounts] = await pool.query<any[]>(
      "SELECT User AS user, Host AS host FROM mysql.user WHERE User IN (?, '')", [APP_ACCOUNT_USER])
    const blocking = accounts.filter(a => a.user === '' || a.host !== '%')
    if (blocking.length) {
      console.error(`PARE: há conta que tomaria a conexão antes da ${APP_ACCOUNT_USER}@%:`,
        blocking.map(a => `'${a.user}'@'${a.host}'`).join(', '))
      return 2
    }
    const [institutions] = await pool.query<any[]>(
      "SELECT schema_name AS name FROM setes_central.tb_institution WHERE deleted = 'N' ORDER BY id")
    const [schemata] = await pool.query<any[]>('SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA')
    const plan = planTenantGrants(institutions.map(r => r.name), schemata.map(r => String(r.name)))

    for (const s of plan.skipped) console.log(`  pulado: ${JSON.stringify(s.name)} — ${s.reason}`)
    console.log(`${plan.statements.length} schema(s) de cliente${apply ? '' : ' — ENSAIO, nada é gravado'}`)
    for (const st of plan.statements) console.log(`${st};`)
    if (!apply) { console.log('\nEnsaio. Para aplicar: npm run grants:tenants -- --vai'); return 0 }
    for (const st of plan.statements) await pool.query(st)
    console.log(`\nAplicado: ${plan.statements.length} GRANT(s).`)
    return 0
  } finally {
    await endMigrationPool()
  }
}

if (require.main === module) {
  main().then(code => process.exit(code)).catch(err => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
