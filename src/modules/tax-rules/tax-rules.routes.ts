import { Router } from 'express'
import * as controller from './tax-rules.controller'

/**
 * Rotas do cadastro tax-rules (/api/tax-rules — espelha /home/tax-rules).
 * Cadastro de CLIENTE: sem superGuard; gate técnico = flag 'tax-rules'.
 */
const router = Router()

/**
 * @swagger
 * /api/tax-rules:
 *   get:
 *     summary: Lista paginada de regras de tributação
 *     description: >-
 *       Seletor + flags de presença das peças (hasIcms/hasIcmsSt/hasIpi/
 *       hasPisCofins/hasIi/hasIbscbs). Filtro por NCM ou descrição do produto.
 *       Envelope { ok, data, page, pageSize, total }.
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer } }
 *       - { in: query, name: pageSize, schema: { type: integer } }
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET /search-criteria; texto = contém, faixa = { from, to }, lookup = id, options = [valores], bool = true|false. Soma em E com filter. Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID; valor inválido = 422 SEARCH_CRITERION_INVALID com fields[]'
 *       - { in: query, name: filter, schema: { type: string } }
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (code, ncm, productName, stateName). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro. A resposta traz sort (a aplicada; null = padrão) e sortOptions [{ key, labelKey, initialDirection }]'
 *     responses:
 *       200: { description: "{ ok, data, page, pageSize, total, sort, sortOptions }" }
 *       401: { description: Sem JWT }
 *       403: { description: Flag tax-rules desabilitada }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/tax-rules/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada da lista de regras de tributação
 *     description: >
 *       Pesquisa avançada (prompt_pesquisa_avancada.md, D-BA2, Onda 2 §12) — lista branca
 *       declarada no módulo, sem expressão SQL.
 *     tags: [tax-rules]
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
 * /api/tax-rules/products:
 *   get:
 *     summary: Lookup de produtos da institution (critério "produto" da pesquisa avançada)
 *     tags: [tax-rules]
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
router.get('/products', controller.productsLookup)

/**
 * @swagger
 * /api/tax-rules/states:
 *   get:
 *     summary: Lookup de estados (critério "UF" da pesquisa avançada)
 *     tags: [tax-rules]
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
router.get('/states', controller.statesLookup)

/**
 * @swagger
 * /api/tax-rules/catalogs:
 *   get:
 *     summary: Catálogos fiscais centrais para os combos do form
 *     description: >-
 *       CSTs (ICMS NR/SN, IPI, PIS, COFINS), modalidades de base (NR/ST) e
 *       desoneração — lookups de apoio (sem paginação, exceção D6). Inclui
 *       emitterCrt ('1'/'2'/'3' | null) do estabelecimento logado (D39.3 —
 *       o form adapta CST × CSOSN ao regime; null = regime não configurado).
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: "{ ok, data: { icmsNr, icmsSn, modBc, modBcSt, discharge, ipi, pis, cofins, emitterCrt } }" }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       500: { description: Erro interno }
 */
router.get('/catalogs', controller.catalogs)

/**
 * @swagger
 * /api/tax-rules/cfops:
 *   get:
 *     summary: CFOPs por ALÇADA para o combo do seletor da regra
 *     description: >-
 *       Sentido + UF do destinatário determinam o 1º dígito do CFOP —
 *       mesma UF do emitente = 1 (entrada) / 5 (saída); UF diferente = 2/6;
 *       EX (Exterior, importação/exportação) = 3/7. stateId ausente
 *       (coringa) = os 3 dígitos do sentido. Lookup sem paginação (D6).
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: direction
 *         required: true
 *         schema: { type: string, enum: [E, S] }
 *       - in: query
 *         name: stateId
 *         schema: { type: integer }
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *     responses:
 *       200: { description: "{ ok, data: [{ id, description }] }" }
 *       400: { description: Query inválida }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       422: { description: stateId inexistente }
 *       500: { description: Erro interno }
 */
router.get('/cfops', controller.cfops)

/**
 * @swagger
 * /api/tax-rules/{id}:
 *   get:
 *     summary: Regra completa (seletor + peças presentes)
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { selector, pieces } }" }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       404: { description: Regra não encontrada }
 *       500: { description: Erro interno }
 */
router.get('/:id', controller.getById)

/**
 * @swagger
 * /api/tax-rules:
 *   post:
 *     summary: Cria regra (seletor + peças na mesma transação)
 *     description: >-
 *       PRESENÇA = incidência: peça omitida = tributo não definido; regra sem
 *       nenhuma peça é 422. CSTs/modBC validados contra os catálogos centrais
 *       (422 com fields[]). id = MAX+1 no backend. selector.direction (E/S) é
 *       OBRIGATÓRIO — sem coringa de sentido (decisão 35); CFOP informado
 *       precisa ter way concordante (422).
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [selector]
 *             properties:
 *               selector: { type: object, description: "direction (E/S) obrigatório — decisão 35; ncm null (coringa) ou EXATAMENTE 8 dígitos — D-PR13; taxesIbscbsId = id do registro da reforma tributária do estabelecimento (tb_taxes_ibscbs — IBS.E10.P2): no PUT a chave AUSENTE não mexe no elo gravado, null desliga (A-CLS1); 422 TAXES_IBSCBS_NOT_FOUND quando o registro não existe, foi excluído ou é de outro estabelecimento" }
 *               icms: { type: object }
 *               icmsSt: { type: object }
 *               ipi: { type: object }
 *               pisCofins: { type: array, items: { type: object } }
 *               ii: { type: object }
 *               ibscbs: { type: object, description: "IBS.E9.P3 — { classificationCode } = cClassTrib de 6 dígitos que a regra presume (o CST é o prefixo e não vem no corpo); conta como peça. No PUT (D-IB137): chave AUSENTE = não mexe na classificação gravada; null = remove — diferente das irmãs, que são sempre substituídas. Regra sem classificação: a mercadoria que casar com ela NÃO fatura (D-IB134). 422 IBSCBS_CLASSIFICATION_NOT_FOUND quando o código não existe ou não está vigente hoje" }
 *     responses:
 *       201: { description: "{ ok, data: { id } }" }
 *       400: { description: Payload inválido }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       422: { description: CST inexistente ou regra sem peça }
 *       500: { description: Erro interno }
 */
router.post('/', controller.create)

/**
 * @swagger
 * /api/tax-rules/{id}:
 *   put:
 *     summary: Atualiza regra (seletor + ressincroniza peças)
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { id } }" }
 *       400: { description: Payload inválido }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       404: { description: Regra não encontrada }
 *       422: { description: CST inexistente ou regra sem peça }
 *       500: { description: Erro interno }
 */
router.put('/:id', controller.update)

/**
 * @swagger
 * /api/tax-rules/{id}:
 *   delete:
 *     summary: Exclui regra (soft delete do seletor + peças)
 *     tags: [tax-rules]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: "{ ok, data: { id } }" }
 *       401: { description: Sem JWT }
 *       403: { description: Flag desabilitada }
 *       404: { description: Regra não encontrada }
 *       500: { description: Erro interno }
 */
router.delete('/:id', controller.remove)

export default router
