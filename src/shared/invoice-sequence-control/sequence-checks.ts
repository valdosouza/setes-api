import { SEQUENCE_CHECKS, SEQUENCE_TABLE } from './invoice-sequence-control'

/** O que a sonda precisa do banco (a peça declara o seu — sem importar o pool). */
export type ChecksQueryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

/**
 * Boot (PADROES §11 regras 11 e 16), depois das migrations: em cada schema de cliente vivo, os CHECK da 088 existem em
 * `tb_invoice_sequence_control`, pelo NOME. Faltando um, o setes-api NÃO sobe: sem eles um SQL direto gravaria uma situação, um
 * ambiente ou um número fora do domínio, e a consulta da sequência mostraria o que o fisco nunca registrou. Molde:
 * `assertProductKindChecks` (`@shared/product-kind`).
 */
export async function assertInvoiceSequenceControlChecks(q: ChecksQueryable): Promise<string> {
  const [schemas] = await q.query(
    "SELECT DISTINCT schema_name AS s FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
  const bad: string[] = []
  for (const { s } of schemas as any[]) {
    const [rows] = await q.query(
      `SELECT CONSTRAINT_NAME AS n FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ?`, [String(s), SEQUENCE_TABLE])
    const found = new Set((rows as any[]).map(r => String(r.n)))
    for (const name of SEQUENCE_CHECKS) {
      if (!found.has(name)) bad.push(`${s}: ${SEQUENCE_TABLE}.${name} ausente`)
    }
  }
  if (bad.length) {
    throw new Error(`NFE.E1.P6: guarda da tabela de controle de sequência de notas ausente — ${bad.join(' | ')} — confira a migration 088`)
  }
  return `${SEQUENCE_CHECKS.length} CHECK em ${(schemas as any[]).length} schema(s)`
}
