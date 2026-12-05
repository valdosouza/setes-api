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

/**
 * NFE.E1.P9.T3 (D-NE308; S4 e S5 da ficha): as notas CANCELADAS só no ERP (excluídas, `deleted = 'S'`) de modelo numerado na
 * transmissão, ainda sem número (a cópia não dá número à nota cancelada), cujo PEDIDO está vivo e aberto (`tb_order.status = 'A'`) —
 * das mais novas para as mais velhas, até `limit`. São as candidatas à cópia da vida que acabou quando a consulta abre: o número que a
 * tentativa recusada ou sem resposta usa sai com o pedido ao lado. Pedido refaturado (a nota volta viva) ou excluído não entra.
 * Leitura sem trava: cada nota é travada depois, na transação dela (e a nota refaturada no intervalo é pulada sob a trava).
 */
export async function listCancelledUnnumberedInvoiceIds(q: Query, s: string, institutionId: number, limit: number): Promise<number[]> {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(`schema inválido: ${s}`)
  const models = [...MODELS_NUMBERED_AT_TRANSMISSION]
  const [rows] = await q.query(
    `SELECT i.id FROM \`${s}\`.tb_invoice i
      WHERE i.tb_institution_id = ? AND i.terminal = 0 AND i.deleted = 'S' AND i.number IS NULL
        AND i.model IN (${models.map(() => '?').join(', ')})
        AND EXISTS (SELECT 1 FROM \`${s}\`.tb_order o
                     WHERE o.id = i.id AND o.tb_institution_id = i.tb_institution_id AND o.terminal = i.terminal
                       AND o.status = 'A' AND o.deleted = 'N')
      ORDER BY i.id DESC LIMIT ?`,
    [institutionId, ...models, limit]
  )
  return (rows as any[]).map(r => Number(r.id))
}
