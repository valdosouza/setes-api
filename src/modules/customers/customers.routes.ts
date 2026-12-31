import { Router } from 'express'
import { privilegeAct } from '@shared/auth/module-privilege-gate'
import { PRIVILEGE_VISUALIZAR, PRIVILEGE_ALTERAR } from '@shared/auth/privileges'
import * as controller from './customers.controller'

const router = Router()

/**
 * @swagger
 * /api/customers/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de clientes
 *     description: >
 *       Pesquisa avançada (prompt_pesquisa_avancada.md, D-BA2) — lista branca
 *       declarada no módulo, sem expressão SQL. Com a carteira travada o
 *       critério "salesman" não é servido (D-BA15).
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { key, kind (text|number|money|date|lookup|options|bool|federalId — prefixo da inscrição federal, D-CJ9), labelKey, lookup?, options? }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/search-criteria', controller.searchCriteria)

/**
 * @swagger
 * /api/customers/salesman-lookup:
 *   get:
 *     summary: Lookup de vendedores (lista de apoio do form de cliente)
 *     description: Decisão 11 da Fase 3 — padrão countries/states; o cadastro completo de vendedor fica para a onda 2.
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, name }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/salesman-lookup', controller.salesmanLookup)

/**
 * @swagger
 * /api/customers/carrier-lookup:
 *   get:
 *     summary: Lookup de transportadoras (lista de apoio do form de cliente)
 *     description: Decisão 11 da Fase 3 — padrão countries/states; o cadastro completo de transportadora fica para a onda 2.
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, name }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/carrier-lookup', controller.carrierLookup)

/**
 * @swagger
 * /api/customers/collaborator-lookup:
 *   get:
 *     summary: Colaboradores da institution para a aba Parceria (lista de apoio — privilégio da interface partnerships)
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, nickTrade, nameCompany } (até 50)' }
 *       401: { description: Não autenticado }
 *       403: { description: Sem o privilégio VISUALIZAR da tela (ou tela não contratada) }
 */
// D-PV2: lista de apoio do PRÓPRIO módulo (antes a tela lia o /api de outra — a guarda por roteador exigiria o privilégio daquela tela); a aba Parceria é a interface 'R' `partnerships` (A-PV2) — declarada ANTES de GET /:id
router.get('/collaborator-lookup', privilegeAct(PRIVILEGE_VISUALIZAR, 'partnerships'), controller.collaboratorLookup)

/**
 * @swagger
 * /api/customers:
 *   get:
 *     summary: Listar clientes da institution do usuário logado
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra por nome fantasia ou razão social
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
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET /search-criteria; texto = contém, faixa = { from, to }, lookup = id, options = [valores], bool = true|false. Soma em E com filter. Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID; valor inválido = 422 SEARCH_CRITERION_INVALID com fields[]'
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (code, nickTrade, nameCompany). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro'
 *     responses:
 *       200: { description: 'Envelope paginado { ok, data, page, pageSize, total, sort (aplicada; null = padrão), sortOptions [{ key, labelKey, initialDirection }] } — data lista { id, nickTrade, nameCompany, active }' }
 *       400: { description: 'criteria malformado ou com chave desconhecida' }
 *       401: { description: Não autenticado }
 *       422: { description: 'Valor inválido em critério (fields[])' }
 *       500: { description: Erro interno }
 *   post:
 *     summary: Criar cliente (cadeia de entidade fiscal com REUSO por documento)
 *     description: >
 *       Fase 3 Entidade Única — o app NUNCA envia entityId (decisão 9): a API
 *       resolve pelo CPF/CNPJ dentro da transação; documento já conhecido
 *       REAPROVEITA a entity e atualiza a cadeia (last-write-wins, decisão 1).
 *       personType 'N' (sem documento) gera tb_no_doc com external_id UUID.
 *       Papel já existente nesta institution → 409 com o id no payload
 *       (decisão 2).
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             description: >
 *               Cadeia fiscal (entity, personType F/J/N, person|company,
 *               addresses, phones, socialMedia) + campos do cliente
 *               (tbSalesmanId, tbCarrierId, creditStatus L|B, creditValue,
 *               wallet S|N — 'S' grava a forma de pagamento "Carteira"
 *               autocreate, multiplier, active) + aba Tributação aninhada em
 *               `tax` (consumer, taxRegime, byPassSt, indIeDest,
 *               issExigibilidade 01..07, issProcessNr, issRetido,
 *               issIndIncFiscal, autoSendInvoice, autoSendInvoiceJustXml —
 *               salva na MESMA transação; omitida = não tocar)
 *     responses:
 *       201: { description: 'Envelope { ok, data: { id, reused } }' }
 *       400: { description: Validação (erro por campo) }
 *       401: { description: Não autenticado }
 *       409: { description: 'Papel duplicado nesta institution (fields[0] = id) ou conflito de corrida' }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)
router.post('/', controller.create)

/**
 * @swagger
 * /api/customers/{id}:
 *   get:
 *     summary: Obter cliente completo (cadeia fiscal + campos do papel)
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — CustomerFull (cadeia + salesmanName/carrierName)' }
 *       401: { description: Não autenticado }
 *       404: { description: Cliente não encontrado nesta institution }
 *       500: { description: Erro interno }
 *   put:
 *     summary: Atualizar cliente (cadeia + campos do papel)
 *     description: Upgrade N→F/J permitido quando o documento é inédito; documento de outra entity → 409 (decisão 6 — sem merge).
 *     tags: [Customers]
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
 *           schema: { type: object }
 *     responses:
 *       200: { description: 'Envelope { ok }' }
 *       400: { description: Validação }
 *       401: { description: Não autenticado }
 *       404: { description: Cliente não encontrado }
 *       409: { description: Documento pertence a outra entity }
 *       500: { description: Erro interno }
 *   delete:
 *     summary: Excluir cliente (soft delete do PAPEL — a entity permanece)
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok }' }
 *       401: { description: Não autenticado }
 *       404: { description: Cliente não encontrado }
 *       500: { description: Erro interno }
 */
router.get('/:id', controller.getById)
router.put('/:id', controller.update)
router.delete('/:id', controller.remove)

/**
 * @swagger
 * /api/customers/{id}/partnership:
 *   get:
 *     summary: Parceria do cliente (aba Parceria — angariação, Parceria v2)
 *     description: >
 *       tb_partnership FLAT — 1 linha por colaborador envolvido no
 *       cliente. A baixa de recebimento lê esta tabela para gerar as
 *       ordens/títulos PA (% × pago). Aba vendável (interface 18 kind 'R').
 *     tags: [Customers]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data: { partners: [{ collaboratorId, collaboratorName, rate, active }] } }' }
 *       401: { description: Não autenticado }
 *       404: { description: Cliente não encontrado }
 *       500: { description: Erro interno }
 *   put:
 *     summary: Grava a parceria do cliente (lista completa — sync por colaborador)
 *     description: >
 *       Lista VAZIA remove a parceria. Σ dos percentuais ATIVOS ≤ 90 (os
 *       10% da Setes são fixos); colaborador único; papéis validados na
 *       transação.
 *     tags: [Customers]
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
 *             required: [partners]
 *             properties:
 *               partners:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [collaboratorId, rate]
 *                   properties:
 *                     collaboratorId: { type: integer }
 *                     rate: { type: number, description: 'Percentual do parceiro (> 0, ≤ 90)' }
 *                     active: { type: string, enum: [S, N], description: 'Suspende o parceiro sem excluir (D7)' }
 *     responses:
 *       200: { description: 'Envelope { ok }' }
 *       400: { description: 'Validação / colaborador inexistente / soma > 90%' }
 *       401: { description: Não autenticado }
 *       404: { description: Cliente não encontrado }
 *       500: { description: Erro interno }
 */
// A-PV2: a aba Parceria é a interface kind 'R' `partnerships` — VISUALIZAR/ALTERAR DELA (não os de Clientes)
router.get('/:id/partnership', privilegeAct(PRIVILEGE_VISUALIZAR, 'partnerships'), controller.getPartnership)
router.put('/:id/partnership', privilegeAct(PRIVILEGE_ALTERAR, 'partnerships'), controller.putPartnership)

export default router
