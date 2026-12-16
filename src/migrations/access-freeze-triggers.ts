import fs from 'fs'
import path from 'path'
import { migrationPool } from './migration-pool'
import { splitStatements } from './runner'
import { FreezeTriggerSpec, normalizeTriggerBody, f2aFreezeTriggersMissing } from './f2a-freeze-triggers'

/**
 * Os gatilhos de LISTA POSITIVA da escrita de acesso por schema (setes-api:AUTH.E7.P2.T3 — migration `NNN_access_write_freeze`;
 * D-AU26/D-AU27; P-2 (a), P-7 (a); PADROES §11 regra 15): a licença (`tb_institution_has_interface`) e a concessão
 * (`tb_user_has_privilege`) só aceitam escrita da conta de serviço da auth-api e da conta de migração. O BOOT confere, em cada schema
 * ativo e DEPOIS do runner, que os 6 gatilhos estão lá com o CORPO da migration (normalizado — a mesma conferência da F2a, D-F135:
 * tabela, BEFORE, evento e corpo); faltando ou diferente, o setes-api NÃO sobe — o `_migrations` prova que a migration rodou, não que os
 * gatilhos continuam lá (DROP TRIGGER por quem tem ALL, dump sem gatilhos, restauração). Pela conta de MIGRAÇÃO (P-7): o
 * `information_schema.TRIGGERS` só mostra o gatilho a quem tem TRIGGER na tabela — a conta do app vê lista vazia e a conferência
 * RECUSA (falha fechada, nunca "conferido").
 */

const SQL_DIR = path.resolve(__dirname, 'sql')
const FREEZE_FILE = /^(\d{3})_access_write_freeze\.sql$/

/** As contas que escrevem (P-2 (a): nomes FIXOS — a de serviço da auth-api e a de migração; a do app, `setes_api`, fica de fora). */
export const ACCESS_FREEZE_WRITERS = Object.freeze(['auth_api', 'setes_migration'] as const)
export const ACCESS_FROZEN_MESSAGE = 'AUTH_A2_ACCESS_FROZEN'

/** O arquivo da migration nesta árvore (null = antes da AUTH.E7.P2). */
export function accessFreezeFile(dir = SQL_DIR): string | null {
  return fs.readdirSync(dir).find(f => FREEZE_FILE.test(f)) ?? null
}

/** Os gatilhos que a migration CRIA (a lista é a própria migration, pelo divisor do runner — uma fonte só). */
export function accessFreezeTriggerSpecs(dir = SQL_DIR): FreezeTriggerSpec[] {
  const file = accessFreezeFile(dir)
  if (!file) return []
  return splitStatements(fs.readFileSync(path.join(dir, file), 'utf8'))
    .map(s => /^CREATE TRIGGER `(tg_\w+)` BEFORE (INSERT|UPDATE|DELETE) ON `(\w+)`\s+FOR EACH ROW\s+([\s\S]+)$/.exec(s))
    .filter((m): m is RegExpExecArray => !!m)
    .map(m => Object.freeze({ name: m[1], table: m[3], event: m[2] as FreezeTriggerSpec['event'], body: normalizeTriggerBody(m[4]) }))
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<any> }

/** O que FALTA (ou está diferente) no schema — pelo nome no `information_schema.TRIGGERS` (a conferência da F2a, com a lista da 091). */
export async function accessFreezeTriggersMissing(q: Q, schemaName: string, specs = accessFreezeTriggerSpecs()): Promise<string[]> {
  return f2aFreezeTriggersMissing(q, schemaName, specs)
}

/** Conferência do BOOT: todo schema ATIVO (os mesmos do runner) com os gatilhos da migration; senão o boot falha alto. */
export async function assertAccessFreezeTriggers(q: Q = migrationPool()): Promise<string> {
  const specs = accessFreezeTriggerSpecs()
  if (!specs.length) throw new Error('a migration access_write_freeze não está nesta árvore — a escrita de acesso por schema ficaria aberta')
  const [institutions] = await q.query("SELECT schema_name FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N'")
  const bad: string[] = []
  for (const i of institutions as any[]) {
    const missing = await accessFreezeTriggersMissing(q, String(i.schema_name), specs)
    if (missing.length) bad.push(`${i.schema_name}: ${missing.join('; ')}`)
  }
  if (bad.length) {
    throw new Error(`AUTH.E7.P2: gatilhos da escrita de ACESSO faltando ou diferentes — ${bad.join(' | ')} — a licença e a concessão do `
      + `schema ficariam abertas à conta do app; reaplique no schema os DROP/CREATE TRIGGER de src/migrations/sql/${accessFreezeFile()} `
      + 'pela conta de migração (uma conexão, com USE) — ou confira o privilégio TRIGGER da conta de migração')
  }
  return `${specs.length} gatilho(s) em ${(institutions as any[]).length} schema(s)`
}
