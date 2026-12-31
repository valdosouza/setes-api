import { z } from 'zod'
import { orderItemQuantity } from '@shared/validation'

export const openReturnDto = z.object({
  /** pedido de VENDA faturado contra o qual a devolução corre */
  saleOrderId: z.number().int().positive(),
})

/** A quantidade que a edição da devolução grava em `tb_order_item` — o mesmo teto e as mesmas casas do item (NFE.E3.P1). */
export const returnItemQuantityDto = z.object({
  quantity: orderItemQuantity,
})

export type OpenReturnDto = z.infer<typeof openReturnDto>
export type ReturnItemQuantityDto = z.infer<typeof returnItemQuantityDto>
