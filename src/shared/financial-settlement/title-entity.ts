import { PoolConnection } from 'mysql2/promise'

/**
 * DE QUEM É O TÍTULO — peça ÚNICA (FIN.E5.P6; a regra é a DP10: a entidade deriva da CADEIA DA ORDEM).
 * É quem deve o título a receber e o credor do título a pagar: cliente, fornecedor ou colaborador.
 *
 * Contrato:
 * - `TITLE_ENTITY_JOINS_SQL` e `TITLE_ENTITY_ID_SQL` andam JUNTAS: a expressão lê os aliases que as
 *   junções criam. Quem consome tem o título (tb_financial) em `fAlias` e não usa osv, ofn, oaj, opu.
 * - Nenhuma das duas junta `tb_entity`: quem quer o nome escreve esse JOIN com a expressão no ON.
 * - No máximo UMA linha por título. A VENDA entra por subconsulta de um valor só, NUNCA por JOIN: a
 *   chave de tb_order_sale tem o vendedor, e um pedido com duas linhas repetiria o título.
 * - Origem apagada não é filtrada: o título vivo continua mostrando de quem é.
 */
const ORDER_BRANCHES = [
  ['tb_order_service', 'osv'], ['tb_order_financial', 'ofn'],
  ['tb_order_stock_adjust', 'oaj'], ['tb_order_purchase', 'opu'],
] as const

export const TITLE_ENTITY_JOINS_SQL = (schema: string, fAlias = 'f') =>
  ORDER_BRANCHES.map(([table, alias]) => `
     LEFT JOIN \`${schema}\`.${table} ${alias}
        ON ${alias}.id = ${fAlias}.tb_order_id AND ${alias}.tb_institution_id = ${fAlias}.tb_institution_id
       AND ${alias}.terminal = ${fAlias}.terminal`).join('')

export const TITLE_ENTITY_ID_SQL = (schema: string, fAlias = 'f') =>
  `COALESCE(osv.tb_customer_id, ofn.tb_entity_id,
          (SELECT MIN(osl.tb_customer_id) FROM \`${schema}\`.tb_order_sale osl
            WHERE osl.id = ${fAlias}.tb_order_id AND osl.tb_institution_id = ${fAlias}.tb_institution_id
              AND osl.terminal = ${fAlias}.terminal),
          oaj.tb_entity_id, opu.tb_provider_id)`

/**
 * A entidade de UM título, na transação de quem chama (leitura simples, sem trava). `null` quando
 * nenhuma origem a informa. A entidade é da ORDEM; a parcela só completa a chave do título.
 */
export async function getTitleEntityIdTx(
  conn: Pick<PoolConnection, 'query'>, schema: string, institutionId: number, orderId: number, parcel: number
): Promise<number | null> {
  const [rows] = await conn.query<any[]>(
    `SELECT ${TITLE_ENTITY_ID_SQL(schema)} AS entityId
       FROM \`${schema}\`.tb_financial f${TITLE_ENTITY_JOINS_SQL(schema)}
      WHERE f.tb_institution_id = ? AND f.tb_order_id = ? AND f.terminal = 0 AND f.parcel = ?`,
    [institutionId, orderId, parcel]
  )
  return rows[0]?.entityId == null ? null : Number(rows[0].entityId)
}
