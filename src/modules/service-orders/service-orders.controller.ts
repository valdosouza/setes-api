import { Request, Response } from 'express'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { parseListQuery, pagedEnvelope } from '@shared/list'
import { assertClientRequired } from '@shared/field-config'
import {
  openOrderDto, orderItemDto, monthlyRunDto, invoiceDto, batchInvoiceDto,
} from './service-orders.dto'
import {
  ServiceOrderScope, fetchOrders, fetchOrder, createOrder, createItem,
  editItem, deleteItem, removeOrder, runMonthly, invoiceOrder,
  invoiceOrderBatch, expirationSuggestion, fetchProductsLookup,
  SERVICE_ORDER_SEARCH_CRITERIA, SERVICE_ORDER_LIST_SORTING, fetchServiceOrderSearchCriteria, fetchCustomerLookup,
} from './service-orders.service'
import { fetchPaymentTypesLookup } from './service-orders.service'

/** Escopo SEMPRE do JWT (institution + usuário que assina a tb_order). */
function scopeOf(req: Request): ServiceOrderScope {
  const { schemaName, institutionId, userId, role } = req.institution!
  return { schemaName, institutionId, userId, role }
}

/** :itemId validado no mesmo espírito do parseId. */
function parseItemId(req: Request, res: Response): number | null {
  const id = Number(req.params.itemId)
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ ok: false, error: 'itemId inválido' })
    return null
  }
  return id
}

export async function list(req: Request, res: Response): Promise<void> {
  try {
    const status = String(req.query.status ?? '')
    const parsed = status === 'A' || status === 'F' ? status : ''
    const query = await parseListQuery(req, 'service-orders', SERVICE_ORDER_SEARCH_CRITERIA, SERVICE_ORDER_LIST_SORTING)
    res.json(pagedEnvelope(query, await fetchOrders(parsed, query, scopeOf(req))))
  } catch (err) {
    handleError(res, err, 'service-orders GET')
  }
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    res.json({ ok: true, data: await fetchOrder(id, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'service-orders/:id GET')
  }
}

export async function create(req: Request, res: Response): Promise<void> {
  const body = parseBody(openOrderDto, req, res)
  if (body === null) return
  try {
    const id = await createOrder(body, scopeOf(req))
    logger.info('OS aberta', { institutionId: req.institution!.institutionId, id })
    res.status(201).json({ ok: true, data: { id } })
  } catch (err) {
    handleError(res, err, 'service-orders POST')
  }
}

export async function remove(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  try {
    await removeOrder(id, scopeOf(req))
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'service-orders/:id DELETE')
  }
}

export async function addOrderItem(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(orderItemDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'service-orders', body)
    const itemId = await createItem(id, body, scopeOf(req))
    res.status(201).json({ ok: true, data: { id: itemId } })
  } catch (err) {
    handleError(res, err, 'service-orders/:id/items POST')
  }
}

export async function updateOrderItem(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const itemId = parseItemId(req, res)
  if (itemId === null) return
  const body = parseBody(orderItemDto, req, res)
  if (body === null) return
  try {
    await assertClientRequired(req.institution!, 'service-orders', body)
    await editItem(id, itemId, body, scopeOf(req))
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'service-orders/:id/items/:itemId PUT')
  }
}

export async function removeOrderItem(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const itemId = parseItemId(req, res)
  if (itemId === null) return
  try {
    await deleteItem(id, itemId, scopeOf(req))
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'service-orders/:id/items/:itemId DELETE')
  }
}

export async function monthly(req: Request, res: Response): Promise<void> {
  const body = parseBody(monthlyRunDto, req, res)
  if (body === null) return
  try {
    const report = await runMonthly(body, scopeOf(req))
    logger.info('Rotina mensal executada', {
      institutionId: req.institution!.institutionId, ...body,
      processed: report.processed, injected: report.injected,
    })
    res.json({ ok: true, data: report })
  } catch (err) {
    handleError(res, err, 'service-orders/monthly-run POST')
  }
}

export async function invoice(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res)
  if (id === null) return
  const body = parseBody(invoiceDto, req, res)
  if (body === null) return
  try {
    const result = await invoiceOrder(id, body, scopeOf(req))
    logger.info('OS faturada', {
      institutionId: req.institution!.institutionId, id, ...result,
    })
    res.status(201).json({ ok: true, data: result })
  } catch (err) {
    handleError(res, err, 'service-orders/:id/invoice POST')
  }
}

/**
 * LOTE da cobrança mensal (D6/D7). Responde 200 mesmo com falhas parciais: o
 * lote NÃO é uma operação única — é N faturamentos independentes, e o
 * relatório diz o que aconteceu com cada um. 4xx aqui só para o lote inteiro
 * inválido (corpo malformado, sem privilégio).
 *
 * D24 (Q-P2, Valdo 2026-09-19 — MANTER): `ok: true` e 200 MESMO com
 * `invoiced: 0, failed: N`. `ok` no envelope significa "a operação pedida
 * executou" (convenção do Framework de Mensagens), e a operação pedida foi
 * "tentar N faturamentos e relatar" — ela executou. Derivar `ok` de
 * `failed === 0` ou responder 207/422 faria a ponte do app tratar o relatório
 * como erro e descartá-lo; a tela já mostra ordem a ordem. Não "consertar".
 */
export async function batchInvoice(req: Request, res: Response): Promise<void> {
  const body = parseBody(batchInvoiceDto, req, res)
  if (body === null) return
  try {
    const report = await invoiceOrderBatch(body, scopeOf(req))
    logger.info('Lote de faturamento de OS', {
      institutionId: req.institution!.institutionId,
      requested: report.requested, invoiced: report.invoiced, failed: report.failed,
      retryable: report.retryable,   // COB.E5.P2: sem ele, o bloco que parou na trava da empresa parece N recusas
      unconfirmed: report.unconfirmed,   // COB.E5.P3: podem estar faturadas — não são recusas
    })
    res.json({ ok: true, data: report })
  } catch (err) {
    handleError(res, err, 'service-orders/batch-invoice POST')
  }
}

export async function suggestion(req: Request, res: Response): Promise<void> {
  try {
    const year  = Number(req.query.year)
    const month = Number(req.query.month)
    if (!Number.isInteger(year) || !Number.isInteger(month) ||
        month < 1 || month > 12) {
      res.status(400).json({ ok: false, error: 'Informe year e month válidos' })
      return
    }
    // D12: com a ordem em mãos, o default vem do dia do CONTRATO que a
    // alimentou; sem ela (ou com contratos divergentes), 5º dia útil.
    const orderId = req.query.orderId === undefined ? undefined : Number(req.query.orderId)
    if (orderId !== undefined && (!Number.isInteger(orderId) || orderId <= 0)) {
      res.status(400).json({ ok: false, error: 'orderId inválido' })
      return
    }
    res.json({ ok: true, data: {
      dtExpiration: await expirationSuggestion(year, month, scopeOf(req), orderId),
    } })
  } catch (err) {
    handleError(res, err, 'service-orders/expiration-suggestion GET')
  }
}

/** Critérios da pesquisa avançada da lista (D-BA2). */
export function searchCriteria(_req: Request, res: Response): void {
  res.json({ ok: true, data: fetchServiceOrderSearchCriteria() })
}

export async function customerLookup(req: Request, res: Response): Promise<void> {
  try {
    const filter = String(req.query.filter ?? '')
    res.json({ ok: true, data: await fetchCustomerLookup(filter, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'service-orders/customer-lookup GET')
  }
}

export async function productsLookup(req: Request, res: Response): Promise<void> {
  try {
    const filter = String(req.query.filter ?? '')
    res.json({ ok: true, data: await fetchProductsLookup(filter, scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'service-orders/products GET')
  }
}

export async function paymentTypesLookup(req: Request, res: Response): Promise<void> {
  try {
    res.json({ ok: true, data: await fetchPaymentTypesLookup(String(req.query.filter ?? ''), scopeOf(req)) })
  } catch (err) {
    handleError(res, err, 'service-orders/payment-types GET')
  }
}
