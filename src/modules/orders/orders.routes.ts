import { Router } from 'express'
import { privilegeAct } from '@shared/auth/module-privilege-gate'
import { PRIVILEGE_ALTERAR } from '@shared/auth/privileges'
import * as controller from './orders.controller'

/**
 * Rotas do módulo orders — montadas em /api/orders. TELA DE PROCESSO
 * (grupo Vendas; sem superGuard — escopo por institution do JWT); gate
 * técnico = flag 'orders'. Faturamento NÃO é ação deste módulo — a tela
 * chama /api/billing/validate + /api/billing/invoice.
 * Espelho no app: apps/web/lib/app/modules/orders/.
 */
const router = Router()

/**
 * @swagger
 * /api/orders:
 *   get:
 *     summary: Lista os pedidos de venda da institution (filtro por status e cliente)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [A, F] }
 *         description: A = abertos, F = faturados (omitido = todos)
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra pelo nome do cliente
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *         description: Página (1-based)
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer, enum: [10, 25, 50, 100], default: 25 }
 *         description: Itens por página (omitido = config page_size do usuário; teto 200)
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET /search-criteria; texto = contém, faixa = { from, to }, lookup = id, options = [valores], bool = true|false. Soma em E com filter e com a aba (status). Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID; valor inválido = 422 SEARCH_CRITERION_INVALID com fields[]'
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (number, customerName, salesman, dtRecord, totalValue, invoiceNumber). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro'
 *     responses:
 *       200: { description: 'Envelope paginado { ok, data, page, pageSize, total, sort (aplicada; null = padrão), sortOptions [{ key, labelKey, initialDirection }] } — data lista { id, number, customerId, customerName, salesmanId, salesmanName, status, dtRecord, hasService, itemsCount, totalValue, invoiceModel (string|null), invoiceNumber (string|null — nulo sem nota e no 55 ainda sem número) }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/orders/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada dos pedidos de venda
 *     description: >
 *       Pesquisa avançada (prompt_pesquisa_avancada.md §13, Onda 3) — lista branca sem expressão SQL; a aba segue em status.
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200: { description: 'Envelope { ok, data }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/search-criteria', controller.searchCriteria)

/**
 * @swagger
 * /api/orders/customer-lookup:
 *   get:
 *     summary: Lookup de clientes do critério "cliente" (carteira do vendedor respeitada — D-BA34)
 *     description: >
 *       Lista de apoio { id, name } do painel da pesquisa avançada.
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra por nome
 *     responses:
 *       200: { description: 'Envelope { ok, data }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/customer-lookup', controller.customerLookup)

/**
 * @swagger
 * /api/orders/salesman-lookup:
 *   get:
 *     summary: Lookup de vendedores do critério "vendedor" (ativos e inativos — D-BA42)
 *     description: >
 *       Lista de apoio { id, name }; inativo vem com "(inativo)" no nome.
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra por nome
 *     responses:
 *       200: { description: 'Envelope { ok, data }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/salesman-lookup', controller.salesmanLookup)

/**
 * @swagger
 * /api/orders/active-salesman-lookup:
 *   get:
 *     summary: Vendedores ATIVOS para o vendedor do pedido (lista de apoio do formulário)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, name } (até 50)' }
 *       401: { description: Não autenticado }
 *       403: { description: Sem o privilégio VISUALIZAR da tela (ou tela não contratada) }
 */
// D-PV2: lista de apoio do PRÓPRIO módulo (antes a tela lia o /api de outra — a guarda por roteador exigiria o privilégio daquela tela) — o formulário lia /api/customers/salesman-lookup (só ATIVOS); o /salesman-lookup daqui é o da pesquisa
// avançada (ativos E inativos — D-BA42) e não muda
router.get('/active-salesman-lookup', controller.activeSalesmanLookup)

/**
 * @swagger
 * /api/orders:
 *   post:
 *     summary: Abre um pedido de venda (cliente + vendedor)
 *     description: >-
 *       Vendedor é SEMPRE escolha explícita ou default da carteira do
 *       cliente (tb_customer.tb_salesman_id) — 400 SALESMAN_REQUIRED se
 *       nenhum dos dois existir. Conjugada (mercadoria+serviço) nasce
 *       depois, por PRESENÇA, ao incluir o 1º item de serviço.
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [customerId]
 *             properties:
 *               customerId: { type: integer }
 *               salesmanId: { type: integer, nullable: true }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { id } }' }
 *       400: { description: 'Cliente inexistente (ROLE_MISSING) ou sem vendedor (SALESMAN_REQUIRED)' }
 *       401: { description: Não autenticado }
 */
router.post('/', controller.create)

/**
 * @swagger
 * /api/orders/merchandise-lookup:
 *   get:
 *     summary: Lookup de mercadorias ativas (tb_product.kind IN P,M,C) pro seletor de itens
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data: [{ id, description, kind }] }' }
 *       401: { description: Não autenticado }
 */
router.get('/merchandise-lookup', controller.merchandiseLookup)

/**
 * @swagger
 * /api/orders/service-lookup:
 *   get:
 *     summary: Lookup de serviços ativos (tb_product.kind = S) pro seletor de itens
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data: [{ id, description, kind }] }' }
 *       401: { description: Não autenticado }
 */
router.get('/service-lookup', controller.serviceLookup)

/**
 * @swagger
 * /api/orders/payment-types-lookup:
 *   get:
 *     summary: Lookup das formas de pagamento vinculadas/habilitadas (negociação — cabeçalho e forma por parcela)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data: [{ id, description, kind, maxParcels }] }' }
 *       401: { description: Não autenticado }
 */
router.get('/payment-types-lookup', controller.paymentTypesLookup)

/**
 * @swagger
 * /api/orders/banks-lookup:
 *   get:
 *     summary: Lookup dos bancos do catálogo central (cheques do faturamento — mesmo shape de /api/checks/banks)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data: [{ id, number, description }] }' }
 *       401: { description: Não autenticado }
 */
router.get('/banks-lookup', controller.banksLookup)

/**
 * @swagger
 * /api/orders/{id}:
 *   get:
 *     summary: Detalhe do pedido (cabeçalho + itens + total)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data: OrderFull } — inclui invoiceDtEmission (string AAAA-MM-DD|null: a data do faturamento da nota viva; nula sem nota — o aviso dos 7 dias, D-NE279)' }
 *       401: { description: Não autenticado }
 *       404: { description: Pedido não encontrado }
 */
router.get('/:id', controller.getOne)

/**
 * @swagger
 * /api/orders/{id}:
 *   delete:
 *     summary: Cancela o pedido ABERTO (soft delete)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok: true }' }
 *       401: { description: Não autenticado }
 *       404: { description: Pedido não encontrado }
 *       409: { description: 'Pedido já faturado (ORDER_INVOICED)' }
 */
router.delete('/:id', controller.remove)

/**
 * @swagger
 * /api/orders/{id}/items:
 *   post:
 *     summary: Inclui item — a natureza do produto decide o ramo (mercadoria = Sale, serviço = Service)
 *     description: >-
 *       Item de serviço cria automaticamente o ramo tb_order_service
 *       (conjugada, por PRESENÇA) se ainda não existir. Preço é sempre
 *       DIGITADO (mesmo padrão de service-orders — sem tabela de preço
 *       automática nesta rodada).
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [productId, unitValue]
 *             properties:
 *               productId: { type: integer }
 *               quantity: { type: number, default: 1 }
 *               unitValue: { type: number }
 *               discountValue: { type: number, nullable: true }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { id } }' }
 *       400: { description: Produto inexistente }
 *       401: { description: Não autenticado }
 *       404: { description: Pedido não encontrado }
 *       409: { description: 'Pedido já faturado (ORDER_INVOICED)' }
 */
// D-PV21 (Valdo 2026-10-20, fecha a Q-PV10 = (b)): todo ato sobre o DOCUMENTO ABERTO é ALTERAR — item novo, item mudado, item
// tirado, negociação. INSERIR = abrir o pedido; EXCLUIR = apagar o pedido aberto (D-PV7). Um verbo, um sentido, sobre o documento.
router.post('/:id/items', privilegeAct(PRIVILEGE_ALTERAR), controller.addOrderItem)

/**
 * @swagger
 * /api/orders/{id}/items/{itemId}:
 *   put:
 *     summary: Edita item (quantidade/valor/desconto/produto)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [productId, unitValue]
 *             properties:
 *               productId: { type: integer }
 *               quantity: { type: number, default: 1 }
 *               unitValue: { type: number }
 *               discountValue: { type: number, nullable: true }
 *     responses:
 *       200: { description: 'Envelope { ok: true }' }
 *       401: { description: Não autenticado }
 *       404: { description: Item não encontrado }
 *       409: { description: 'Pedido já faturado (ORDER_INVOICED)' }
 */
router.put('/:id/items/:itemId', controller.updateOrderItem)

/**
 * @swagger
 * /api/orders/{id}/items/{itemId}:
 *   delete:
 *     summary: Remove item (soft delete)
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok: true }' }
 *       401: { description: Não autenticado }
 *       404: { description: Item não encontrado }
 *       409: { description: 'Pedido já faturado (ORDER_INVOICED)' }
 */
router.delete('/:id/items/:itemId', privilegeAct(PRIVILEGE_ALTERAR), controller.removeOrderItem)     // D-PV21

/**
 * @swagger
 * /api/orders/{id}/negotiation:
 *   get:
 *     summary: Negociação do pedido — prazo (via simples) × parcelamento elaborado
 *     description: >
 *       Cabeçalho = tb_order_billing (forma + prazo string '028/056/084'); grade =
 *       tb_order_installment (presença = elaborado — decisão 25). `preview` = parcelas
 *       GERADAS do prazo sobre a base do PEDIDO (itens + frete, sem impostos), nunca
 *       gravadas; `mode` é derivado. `paymentTypeKind` 'Q' = a parcela exigirá cheques
 *       no faturamento (bloco `checks` do POST /api/billing/invoice).
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data: { orderId, status, mode, billing, base, installments[], preview[] } }' }
 *       401: { description: Não autenticado }
 *       404: { description: 'Pedido não encontrado (ORDER_NOT_FOUND)' }
 *   put:
 *     summary: Grava a negociação (transação única) e devolve a negociação recomposta
 *     description: >
 *       `installments` presente e não vazio = via ELABORADA (substitui a grade; parcelas
 *       1..n contíguas; soma = base do PEDIDO — 422 INSTALLMENT_MISMATCH; forma por parcela
 *       opcional, NULL herda a do cabeçalho); ausente/vazio = "voltar ao prazo". Prazo é
 *       normalizado para '028/056/084' (lixo → 422 INVALID_DEADLINE). Formas precisam
 *       estar vinculadas/habilitadas (400 PAYMENT_TYPE_UNAVAILABLE) e o nº de parcelas
 *       respeita max_parcels do vínculo (422 MAX_PARCELS_EXCEEDED).
 *     tags: [Orders]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [paymentTypeId]
 *             properties:
 *               paymentTypeId: { type: integer }
 *               deadline: { type: string, nullable: true, example: '028/056/084' }
 *               installments:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [parcel, dueDate, amount]
 *                   properties:
 *                     parcel: { type: integer }
 *                     dueDate: { type: string, example: '2026-10-05' }
 *                     amount: { type: number }
 *                     paymentTypeId: { type: integer, nullable: true }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — mesma forma do GET' }
 *       400: { description: 'Validação / forma indisponível (PAYMENT_TYPE_UNAVAILABLE)' }
 *       401: { description: Não autenticado }
 *       404: { description: 'Pedido não encontrado (ORDER_NOT_FOUND)' }
 *       409: { description: 'Pedido já faturado (ORDER_INVOICED)' }
 *       422: { description: 'INVALID_DEADLINE | INSTALLMENT_INVALID | INSTALLMENT_MISMATCH | MAX_PARCELS_EXCEEDED' }
 */
router.get('/:id/negotiation', controller.getNegotiation)
router.put('/:id/negotiation', controller.putNegotiation)

export default router
