import { MODELS_NUMBERED_AT_TRANSMISSION } from '@shared/invoice'

type Query = { query: (sql: string, params?: any[]) => Promise<any> }

/**
 * As notas VIVAS de modelo numerado na transmissão que ainda estão SEM número, das mais novas para as mais velhas (S6 da ficha): são
 * as candidatas à cópia quando a consulta abre. Leitura sem trava — cada nota é travada depois, na transação dela.
 */
export async function listUnnumberedInvoiceIds(q: Query, s: string, institutionId: number, limit: number): Promise<number[]> {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(`schema inválido: ${s}`)
  const models = [...MODELS_NUMBERED_AT_TRANSMISSION]
  const [rows] = await q.query(
    `SELECT id FROM \`${s}\`.tb_invoice
      WHERE tb_institution_id = ? AND terminal = 0 AND deleted = 'N' AND number IS NULL
        AND model IN (${models.map(() => '?').join(', ')})
      ORDER BY id DESC LIMIT ?`,
    [institutionId, ...models, limit]
  )
  return (rows as any[]).map(r => Number(r.id))
}
