import { Router } from 'express'
import * as controller from './invoice-sequence-control.controller'

/**
 * Tela "Controle de sequência de notas" (NFE.E1.P6 — D-NE250, D-NE258, D-NE300 a D-NE302). Montada no gateway sob a guarda por
 * roteador (`gatedModule('invoice-sequence-control', …)`): GET → VISUALIZAR da interface `invoice-sequence-control`.
 */
const router = Router()

/**
 * @swagger
 * /api/invoice-sequence-control:
 *   get:
 *     summary: Sequência de notas — o que o fisco registrou para cada número de um intervalo
 *     description: >-
 *       NFE.E1.P6. Um item por número do intervalo pedido (até 1.000), de um modelo, série e ambiente (homologação e produção
 *       são sequências separadas). Situações: authorized · cancelled · denied · voided (inutilizado) · missing (faltando: não
 *       há registro do fisco guardado para o número — nada é gravado para ele). Antes de responder o ERP CONFERE com o banco
 *       fiscal, só pelas leituras publicadas: relê as autorizadas do intervalo (podem ter sido canceladas) e copia as notas
 *       ainda sem número (até 200, das mais novas para as mais velhas) — por isso este GET pode gravar. O número que falta e
 *       tem nota usando (rejeitada, sem resposta do fisco) traz o pedido em `pendingOrderId`. NFE.E1.P9 (D-NE308): confere também
 *       as notas canceladas só no ERP cujo pedido está aberto (até 200) — o fato registrado ganha a linha e o número recusado ou
 *       sem resposta delas sai com o pedido ao lado. `dtRecord` na hora do estabelecimento.
 *     tags: [InvoiceSequenceControl]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: model, required: true, schema: { type: string, enum: ['55'] } }
 *       - { in: query, name: serie, required: true, schema: { type: integer, minimum: 0, maximum: 999 } }
 *       - { in: query, name: environment, required: true, schema: { type: string, enum: [H, P] }, description: "H homologação · P produção" }
 *       - { in: query, name: from, required: true, schema: { type: integer, minimum: 1 } }
 *       - { in: query, name: to, required: true, schema: { type: integer, minimum: 1 }, description: "from ≤ to, no máximo 1.000 números" }
 *     responses:
 *       200: { description: "{ ok, data: [{ number, situation: authorized|cancelled|denied|voided|missing, orderId, accessKey, dtRecord, note, pendingOrderId }] } — em ordem de número" }
 *       400: { description: Parâmetros inválidos (VALIDATION_FAILED com fields) }
 *       401: { description: Sem JWT }
 *       403: { description: Interface não contratada (INTERFACE_NOT_ALLOWED) ou sem o privilégio VISUALIZAR (PRIVILEGE_REQUIRED) }
 *       409: { description: RESOURCE_BUSY (uma nota da conferência está travada) }
 *       503: { description: "O banco do serviço fiscal ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme; a lista NÃO sai sem conferir" }
 */
router.get('/', controller.list)

export default router
