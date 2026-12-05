import type { SequenceSituationName } from '@shared/invoice-sequence-control'

/** Um número da sequência pedida, com o que o fisco registrou para ele — ou `missing` (faltando: não há registro guardado). */
export interface SequenceItem {
  number: number
  situation: SequenceSituationName | 'missing'
  /** O pedido (= a nota) dono do número; nulo no número que falta e no inutilizado. */
  orderId: number | null
  accessKey: string | null
  /** Quando o fisco registrou a situação, na hora do ESTABELECIMENTO (Q-TZ1). */
  dtRecord: string | null
  note: string | null
  /**
   * Só no número que FALTA: o pedido cuja nota está usando o número sem registro do fisco (rejeitada, sem resposta) — S8 da ficha do
   * P6 —, também a nota cancelada só no ERP enquanto o pedido estiver vivo e aberto (NFE.E1.P9, D-NE308).
   */
  pendingOrderId: number | null
}
