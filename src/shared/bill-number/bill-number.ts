/**
 * O TEXTO do número do título (`tb_financial_bills.number`) — peça única de quem o escreve no faturamento e de quem o troca quando
 * o número da nota chega (NFE.E1.P6).
 *
 * Formato da web (D-NE266, Valdo 2026-11-23, "Como no Desktop" — FIN-07 do ERP Desktop): `pedido/nota-parcela`. A nota faturada SEM
 * número fiscal (modelo numerado na transmissão — D-NE257) leva o pedido no lugar da nota: `pedido/pedido-parcela`, o nome de
 * NASCIMENTO do título.
 */
export function billNumberOf(orderId: number, invoiceNumber: string | null, parcel: number): string {
  return `${orderId}/${invoiceNumber ?? orderId}-${parcel}`
}

type Query = { query: (sql: string, params?: any[]) => Promise<any> }

/**
 * TROCA do número do título quando o número da nota chega (NFE.E1.P6 — D-NE303, Valdo 2026-12-03: "Troca como o ERP desktop faz";
 * fecha a pendência da D-NE266). Todos os títulos VIVOS do pedido que ainda estão com o nome de NASCIMENTO
 * (`pedido/pedido-parcela`) passam a `pedido/nota-parcela`. Como no ERP Desktop (`AtualizaFIN_Numero`), SEM condição: não olha
 * baixa nem boleto (o boleto guarda número próprio nos dois sistemas; caixa e comissão ligam pela chave do título, não pelo texto).
 *
 * Só toca o título cujo `number` é EXATAMENTE o de nascimento da parcela dele (S10 da ficha): o título de cheque (`…/CH-1`) e o de
 * compensação (`…/PA-…`) moram na mesma tabela, em outros pedidos e com outro texto, e não casam. Repetir não muda nada (o título
 * já trocado não tem mais o nome de nascimento). Devolve quantos títulos trocaram. Roda na transação de quem chama (a nota travada).
 */
export async function renumberInvoiceBills(
  conn: Query, s: string, institutionId: number, orderId: number, invoiceNumber: string,
): Promise<number> {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(`schema inválido: ${s}`)
  if (!/^[1-9]\d{0,8}$/.test(invoiceNumber)) throw new Error(`número de nota fora do domínio: "${invoiceNumber}"`)
  const [rows] = await conn.query(
    `SELECT parcel, number FROM \`${s}\`.tb_financial_bills
      WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND deleted = 'N' FOR UPDATE`,
    [institutionId, orderId]
  )
  let changed = 0
  for (const r of rows as any[]) {
    const parcel = Number(r.parcel)
    const birth = billNumberOf(orderId, null, parcel)
    const next = billNumberOf(orderId, invoiceNumber, parcel)
    if (String(r.number ?? '') !== birth || birth === next) continue
    await conn.query(
      `UPDATE \`${s}\`.tb_financial_bills SET number = ?, updated_at = NOW()
        WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND parcel = ? AND deleted = 'N' AND number = ?`,
      [next, institutionId, orderId, parcel, birth]
    )
    changed++
  }
  return changed
}
