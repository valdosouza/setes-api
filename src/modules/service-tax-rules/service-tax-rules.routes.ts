import { Router } from 'express'
import * as controller from './service-tax-rules.controller'

/**
 * Rotas do módulo service-tax-rules — /api/service-tax-rules (espelha
 * /home/service-tax-rules). Cadastro do CLIENTE (schema + institution do
 * JWT); gate técnico = flag 'service-tax-rules'. Regra de Tributação de
 * SERVIÇO (ISS): cidade de incidência × item LC 116 → alíquota + código
 * municipal (prompt_regra_tributacao_servico.md, D1–D14).
 */
const router = Router()

/**
 * @swagger
 * /api/service-tax-rules:
 *   get:
 *     summary: Lista paginada das regras de tributação de serviço da institution
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: LIKE em cidade, item e descrição do item
 *       - in: query
 *         name: page
 *         schema: { type: integer }
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer }
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET /search-criteria; texto = contém, faixa = { from, to }, lookup = id, options = [valores], bool = true|false. Soma em E com filter. Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID; valor inválido = 422 SEARCH_CRITERION_INVALID com fields[]'
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (code, serviceList, cityName, aliq). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro. A resposta traz sort (a aplicada; null = padrão) e sortOptions [{ key, labelKey, initialDirection }]'
 *     responses:
 *       200: { description: "{ ok, data: [{ id, cityId, cityName, stateId, stateAbbreviation, serviceListId, serviceListDescription, localIncidence, aliq, municipalCode, active }], page, pageSize, total, sort, sortOptions }" }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *   post:
 *     summary: Cria regra (id MAX+1; 409 se já existe regra viva para cidade × item)
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [cityId, serviceListId, aliq]
 *             properties:
 *               cityId:        { type: integer, description: Município de INCIDÊNCIA (D12) }
 *               serviceListId: { type: string, example: '1.02' }
 *               aliq:          { type: number, example: 5 }
 *               municipalCode: { type: string, nullable: true, maxLength: 20 }
 *               active:        { type: string, enum: [S, N], default: S }
 *     responses:
 *       201: { description: "{ ok, data: { id } }" }
 *       400: { description: Validação / cidade ou item inexistente }
 *       409: { description: SERVICE_TAX_RULE_DUPLICATE }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/service-tax-rules/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de regras de ISS
 *     description: >
 *       Pesquisa avançada (prompt_pesquisa_avancada.md, D-BA2, Onda 2 §12) — lista branca
 *       declarada no módulo, sem expressão SQL.
 *     tags: [service-tax-rules]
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
 * /api/service-tax-rules/cities:
 *   get:
 *     summary: Lookup de cidades (critério "cidade" da pesquisa avançada)
 *     tags: [service-tax-rules]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Filtra por nome
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, name }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/cities', controller.citiesLookup)
router.post('/', controller.create)

/**
 * @swagger
 * /api/service-tax-rules/service-list:
 *   get:
 *     summary: Lookup dos itens ATIVOS da Lista de Serviços (form da regra)
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ ok, data: [{ id, description }] }" }
 */
router.get('/service-list', controller.serviceListLookup)

/**
 * @swagger
 * /api/service-tax-rules/national-codes:
 *   get:
 *     summary: Lookup dos códigos de tributação NACIONAL (cTribNac, Anexo B) de um subitem da LC 116 (Onda 3 NFS-e, D-N11a)
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: serviceListId
 *         required: true
 *         schema: { type: string, example: "1.02" }
 *     responses:
 *       200: { description: "{ ok, data: [{ id: '010201', description }] } — 1 linha = derivável, N = a regra escolhe" }
 *       400: { description: serviceListId inválido }
 */
router.get('/national-codes', controller.nationalCodeLookup)

/**
 * @swagger
 * /api/service-tax-rules/{id}:
 *   get:
 *     summary: Regra por id
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: "{ ok, data }" }
 *       404: { description: Não encontrada }
 *   put:
 *     summary: Atualiza regra (mesmas validações do POST)
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: "{ ok }" }
 *       404: { description: Não encontrada }
 *       409: { description: SERVICE_TAX_RULE_DUPLICATE }
 *   delete:
 *     summary: Exclui (soft delete) — 409 SERVICE_TAX_RULE_IN_USE se um serviço aponta a regra
 *     tags: [service-tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: "{ ok }" }
 *       404: { description: Não encontrada }
 *       409: { description: Em uso }
 */
router.get('/:id', controller.getOne)
router.put('/:id', controller.update)
router.delete('/:id', controller.remove)

export default router
