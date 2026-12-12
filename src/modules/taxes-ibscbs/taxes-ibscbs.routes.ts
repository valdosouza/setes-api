import { Router } from 'express'
import * as controller from './taxes-ibscbs.controller'

/**
 * Rotas do Registro da reforma tributária — /api/taxes-ibscbs (IBS.E10.P2; a tela do app é o setes-app:IBS.E5.P1). Cadastro do
 * CLIENTE (schema + institution do JWT), montado no gateway sob a guarda por roteador (`gatedModule('taxes-ibscbs', …)`):
 * GET → VISUALIZAR, POST → INSERIR, PUT → ALTERAR, DELETE → EXCLUIR na interface `taxes-ibscbs` (seed 86).
 */
const router = Router()

/**
 * @swagger
 * /api/taxes-ibscbs:
 *   get:
 *     summary: Lista paginada dos registros da reforma tributária (IBS/CBS) do estabelecimento
 *     description: >-
 *       IBS.E10.P2. Um registro = descrição + cClassTrib (o CST é o prefixo) + o diferimento por tributo; a regra de tributação de
 *       mercadoria aponta para ele (selector.taxesIbscbsId). O filtro rápido casa descrição ou código. Envelope { ok, data, page,
 *       pageSize, total }; cada linha { id, description, classificationCode }.
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: filter, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: pageSize, schema: { type: integer } }
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET /search-criteria (description, classificationCode: texto = contém). Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID'
 *     responses:
 *       200: { description: Página de registros }
 *       401: { description: Sem JWT }
 *       403: { description: Interface não contratada (INTERFACE_NOT_ALLOWED) ou sem o privilégio VISUALIZAR (PRIVILEGE_REQUIRED) }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/taxes-ibscbs/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de registros da reforma tributária
 *     description: Lista branca declarada no módulo (D-BA2), sem expressão SQL.
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: "{ ok, data: [{ key, kind, labelKey }] }" }
 */
router.get('/search-criteria', controller.searchCriteria)

/**
 * @swagger
 * /api/taxes-ibscbs/{id}:
 *   get:
 *     summary: Registro da reforma tributária por id (escopo do estabelecimento)
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { id, description, classificationCode, deferrals: [{ tax: U|M|C, rate }] } } — só os tributos com diferimento, na ordem U, M, C" }
 *       404: { description: Registro inexistente, excluído ou de outro estabelecimento }
 */
router.get('/:id', controller.getOne)

/**
 * @swagger
 * /api/taxes-ibscbs:
 *   post:
 *     summary: Cria registro da reforma tributária (id MAX+1 por estabelecimento)
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [description, classificationCode, deferrals]
 *             properties:
 *               description:        { type: string, maxLength: 100, description: "Aparada; vazia ou acima de 100 caracteres = 400 (nunca corta)" }
 *               classificationCode: { type: string, pattern: '^[0-9]{6}$', description: "cClassTrib que existe e está vigente hoje no catálogo central (A-CLS6)" }
 *               deferrals:
 *                 type: array
 *                 description: "Obrigatório (pode vir []). Um item por tributo com diferimento: U = IBS da UF, M = IBS do município, C = CBS (maiúsculas, sem repetir). rate = percentual acima de 0 e até 100, até 4 casas, texto ('8,5' ou '8.5') ou número; zero não se manda (tributo sem diferimento = sem item)"
 *                 items:
 *                   type: object
 *                   required: [tax, rate]
 *                   properties:
 *                     tax:  { type: string, enum: [U, M, C] }
 *                     rate: { oneOf: [{ type: string }, { type: number }], example: '8.5' }
 *     responses:
 *       201: { description: "{ ok, data: { id } }" }
 *       400: { description: "VALIDATION_FAILED com fields (ex.: deferrals.0.rate, deferrals.1.tax) ou REQUIRED_FIELDS" }
 *       401: { description: Sem JWT }
 *       403: { description: Interface não contratada ou sem o privilégio INSERIR }
 *       422: { description: IBSCBS_CLASSIFICATION_NOT_FOUND — o cClassTrib não existe ou não está vigente hoje (campo classificationCode) }
 */
router.post('/', controller.create)

/**
 * @swagger
 * /api/taxes-ibscbs/{id}:
 *   put:
 *     summary: Atualiza registro da reforma tributária (o corpo inteiro; os diferimentos são substituídos)
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { id } }" }
 *       400: { description: O mesmo corpo do POST, com as mesmas recusas }
 *       401: { description: Sem JWT }
 *       403: { description: Interface não contratada ou sem o privilégio ALTERAR }
 *       404: { description: Registro inexistente, excluído ou de outro estabelecimento }
 *       422: { description: IBSCBS_CLASSIFICATION_NOT_FOUND — a conferência do código vale em todo PUT }
 */
router.put('/:id', controller.update)

/**
 * @swagger
 * /api/taxes-ibscbs/{id}:
 *   delete:
 *     summary: Exclui registro da reforma tributária (soft delete do registro e dos diferimentos)
 *     tags: [taxes-ibscbs]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { id } }" }
 *       401: { description: Sem JWT }
 *       403: { description: Interface não contratada ou sem o privilégio EXCLUIR }
 *       404: { description: Registro inexistente, excluído ou de outro estabelecimento }
 *       409: { description: "TAXES_IBSCBS_IN_USE — há regras vivas ligadas ao registro; a mensagem do campo id traz a contagem" }
 */
router.delete('/:id', controller.remove)

export default router
