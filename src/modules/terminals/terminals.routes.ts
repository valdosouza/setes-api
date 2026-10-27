import { Router } from 'express'
import * as controller from './terminals.controller'

/**
 * Rotas do módulo terminals — montadas em /api/terminals pelo gateway (espelho de /home/terminals no app).
 * Guarda HOJE: `adminGuard` (molde das telas estruturais do grupo Sistema — /users, /modules, /establishment; D-TM14: o ADMIN do
 * estabelecimento registra; o super passa). Quando a guarda POR ROTEADOR da D-PV2 (branch `privilegios-crud`) chegar ao `main`,
 * a montagem vira `router.use('/terminals', ...gatedModule('terminals', terminalsRoutes))` — GET → VISUALIZAR, POST → INSERIR,
 * PUT → ALTERAR, DELETE → EXCLUIR, os 4 pares do seed 69. Nenhuma rota aqui é ato fora do CRUD (sem `privilegeAct`); se a
 * reativação por rota própria (`POST /:id/restore`) nascer um dia, ela leva `privilegeAct(PRIVILEGE_ALTERAR)`.
 */
const router = Router()

/**
 * @swagger
 * /api/terminals:
 *   get:
 *     summary: Lista os terminais do estabelecimento (instalações id >= 1 — a web é o terminal 0, constante sem linha)
 *     description: Paginada (page/pageSize) com filtro rápido e pesquisa avançada (criteria). Cada linha traz o vínculo com a base (paired/pairedAt).
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Trecho da descrição
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer, enum: [10, 25, 50, 100] }
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'JSON da pesquisa avançada: { description, kind (L|P), active (bool), paired (bool) }'
 *     responses:
 *       200:
 *         description: '{ ok: true, data: [{ id, description, kind, active, paired, pairedAt }], page, pageSize, total }'
 *       400: { description: Parâmetro de lista/critério inválido }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores do estabelecimento }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/terminals/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de terminais (sem expressão SQL)
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200: { description: '{ ok: true, data: [{ key, kind, labelKey, options? }] }' }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 */
router.get('/search-criteria', controller.searchCriteria)

/**
 * @swagger
 * /api/terminals/lookup:
 *   get:
 *     summary: Lista de apoio dos terminais vivos e ativos ({ id, name, kind, active })
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: '{ ok: true, data: [{ id, name, kind, active }] }' }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 */
router.get('/lookup', controller.lookup)

/**
 * @swagger
 * /api/terminals/{id}:
 *   get:
 *     summary: Detalhe de um terminal com a situação do vínculo (paired/pairedAt — só leitura)
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: '{ ok: true, data: { id, description, kind, active, paired, pairedAt } }' }
 *       400: { description: id inválido }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 *       404: { description: Terminal não encontrado }
 *       409: { description: 'TERMINAL_WEB_RESERVED — o 0 é a web, constante sem registro (D-TM16)' }
 */
router.get('/:id', controller.getOne)

/**
 * @swagger
 * /api/terminals:
 *   post:
 *     summary: Registra um terminal (número cunhado pela web — MAX+1 contando excluídos; active ausente = S)
 *     description: kind L = servidor local do desktop (um ATIVO por estabelecimento; só em origem L) · P = PDV (origem L ou P). Origem W não registra terminal.
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [description, kind]
 *             properties:
 *               description: { type: string, maxLength: 50, example: 'Caixa 1' }
 *               kind:        { type: string, enum: ['L', 'P'] }
 *               active:      { type: string, enum: ['S', 'N'], default: 'S' }
 *     responses:
 *       201: { description: '{ ok: true, data: { id } }' }
 *       400: { description: 'Validação falhou (fields[])' }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 *       409: { description: 'TERMINAL_DESCRIPTION_TAKEN (descrição viva repetida — A-TM2) · TERMINAL_KIND_NOT_ALLOWED (kind × origem dos cadastros — D-TM9/D-TM10) · TERMINAL_LOCAL_SERVER_ACT_REQUIRED (servidor local nasce ativo)' }
 *       422: { description: Campo obrigatório do cliente ausente (campos configuráveis) }
 *       500: { description: Erro interno }
 */
router.post('/', controller.create)

/**
 * @swagger
 * /api/terminals/{id}:
 *   put:
 *     summary: Altera descrição, tipo e situação do terminal (o número nunca muda)
 *     description: 'O PAREAMENTO é a porta (A-TM6): terminal não pareado é livre; pareado não troca de tipo (A-TM3), não se exclui, e inativar o servidor local pareado é o ato "encerrar a transição" (D-TM10). active é obrigatório (ADV-TM-01).'
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [description, kind, active]
 *             properties:
 *               description: { type: string, maxLength: 50 }
 *               kind:        { type: string, enum: ['L', 'P'] }
 *               active:      { type: string, enum: ['S', 'N'] }
 *     responses:
 *       200: { description: '{ ok: true }' }
 *       400: { description: Validação falhou }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 *       404: { description: Terminal não encontrado }
 *       409: { description: 'TERMINAL_WEB_RESERVED · TERMINAL_PAIRED (kind com vínculo) · TERMINAL_LOCAL_SERVER_ACT_REQUIRED · TERMINAL_KIND_NOT_ALLOWED · TERMINAL_DESCRIPTION_TAKEN' }
 *       500: { description: Erro interno }
 */
router.put('/:id', controller.update)

/**
 * @swagger
 * /api/terminals/{id}:
 *   delete:
 *     summary: Exclui o terminal (soft delete — o número nunca é reaproveitado)
 *     description: Recusado com vínculo vivo (TERMINAL_PAIRED) — base nova = terminal novo (D-TM11).
 *     tags: [Terminals]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     responses:
 *       200: { description: '{ ok: true }' }
 *       400: { description: id inválido }
 *       401: { description: Não autenticado }
 *       403: { description: Restrito a administradores }
 *       404: { description: Terminal não encontrado }
 *       409: { description: 'TERMINAL_WEB_RESERVED · TERMINAL_PAIRED' }
 *       500: { description: Erro interno }
 */
router.delete('/:id', controller.remove)

export default router
