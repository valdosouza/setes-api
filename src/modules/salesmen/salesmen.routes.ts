import { Router } from 'express'
import * as controller from './salesmen.controller'

const router = Router()

/**
 * @swagger
 * /api/salesmen:
 *   get:
 *     summary: Listar vendedores da institution do usuário logado
 *     tags: [Salesmen]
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
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (code, nickTrade, nameCompany). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro. A resposta traz sort (a aplicada; null = padrão) e sortOptions [{ key, labelKey, initialDirection }]'
 *     responses:
 *       200: { description: 'Envelope paginado { ok, data, page, pageSize, total, sort, sortOptions } — data lista { id, nickTrade, nameCompany, active }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 *   post:
 *     summary: Promover colaborador a vendedor (D1 — precedência por construção)
 *     description: >
 *       Onda 2 da Entidade Única — o vendedor NASCE de um colaborador desta
 *       institution (id vem do lookup /api/salesmen/collaborator-lookup); a
 *       cadeia fiscal NÃO é editada aqui. Colaborador inexistente → 404;
 *       colaborador que já é vendedor → 409 DUP_ROLE com o id no payload
 *       (o app abre a edição); papel soft-deletado REVIVE com os dados novos.
 *     tags: [Salesmen]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id]
 *             properties:
 *               id:              { type: integer, description: 'Id do colaborador promovido' }
 *               active:          { type: string, enum: [S, N], default: S }
 *               aliqKickback:    { type: number, nullable: true, description: 'Percentual de comissão (0..100)' }
 *               kickbackProduct: { type: string, enum: [S, N], nullable: true, description: 'Comissão sobre produto' }
 *               flexValue:       { type: number, default: 0 }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { id } }' }
 *       400: { description: Validação (erro por campo) }
 *       401: { description: Não autenticado }
 *       404: { description: Colaborador não encontrado nesta institution }
 *       409: { description: 'Colaborador já é vendedor (fields[0] = id) ou conflito de corrida' }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/salesmen/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de vendedores
 *     description: >
 *       Pesquisa avançada (prompt_pesquisa_avancada.md, D-BA2, Onda 2 §12) — lista branca
 *       declarada no módulo, sem expressão SQL.
 *     tags: [Salesmen]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { key, kind (text|number|money|date|lookup|options|bool|federalId — prefixo da inscrição federal, D-CJ9), labelKey, lookup?, options? }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/search-criteria', controller.searchCriteria)
router.post('/', controller.create)

/**
 * @swagger
 * /api/salesmen/collaborator-lookup:
 *   get:
 *     summary: Lookup de colaboradores para a promoção (origem do "novo vendedor" — D1)
 *     tags: [Salesmen]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra por nome fantasia ou razão social
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, name } (máx. 50)' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/collaborator-lookup', controller.collaboratorLookup)

/**
 * @swagger
 * /api/salesmen/{id}:
 *   get:
 *     summary: Obter vendedor (identificação do colaborador readonly + campos do papel)
 *     tags: [Salesmen]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — { id, nickTrade, nameCompany, document, active, aliqKickback, kickbackProduct, flexValue }' }
 *       401: { description: Não autenticado }
 *       404: { description: Vendedor não encontrado nesta institution }
 *       500: { description: Erro interno }
 *   put:
 *     summary: Atualizar campos do papel de vendedor
 *     tags: [Salesmen]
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
 *             properties:
 *               active:          { type: string, enum: [S, N] }
 *               aliqKickback:    { type: number, nullable: true }
 *               kickbackProduct: { type: string, enum: [S, N], nullable: true }
 *               flexValue:       { type: number }
 *     responses:
 *       200: { description: 'Envelope { ok }' }
 *       400: { description: Validação }
 *       401: { description: Não autenticado }
 *       404: { description: Vendedor não encontrado }
 *       500: { description: Erro interno }
 *   delete:
 *     summary: Excluir vendedor (soft delete LIVRE — D4; carteira vira histórico)
 *     tags: [Salesmen]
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
 *       404: { description: Vendedor não encontrado }
 *       500: { description: Erro interno }
 */
router.get('/:id', controller.getById)
router.put('/:id', controller.update)
router.delete('/:id', controller.remove)

export default router
