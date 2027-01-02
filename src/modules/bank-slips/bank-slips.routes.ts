import { Router } from 'express'
import { privilegeAct } from '@shared/auth/module-privilege-gate'
import { PRIVILEGE_ALTERAR, PRIVILEGE_CANCELAR, PRIVILEGE_CONSULTAR, PRIVILEGE_IMPRIMIR, PRIVILEGE_TRANSMITIR, PRIVILEGE_VISUALIZAR } from '@shared/auth/privileges'
import * as controller from './bank-slips.controller'
import * as registration from './bank-slips.registration.controller'

/**
 * Rotas do módulo bank-slips — montadas em /api/bank-slips (tela de
 * PROCESSO, grupo Financeiro; flag 'bank-slips'). Boleto = instrumento de
 * cobrança de 1..N títulos; estado DERIVADO do último evento
 * (open | settled | cancelled). Espelho no app: modules/bank_slips/.
 */
const router = Router()

/**
 * @swagger
 * /api/bank-slips:
 *   get:
 *     summary: Lista os boletos da institution por estado derivado
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [open, settled, cancelled] }
 *         description: Estado derivado do último evento (vazio = todos)
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Nosso número ou nº do documento
 *       - in: query
 *         name: pending
 *         schema: { type: boolean, default: false }
 *         description: 'true = só boletos com voz do banco de efeito RECUSADO ainda não reaplicado (D-I28)'
 *       - in: query
 *         name: unregistered
 *         schema: { type: boolean, default: false }
 *         description: 'true = só boletos ABERTOS que não estão vivos no banco (bankRegistration nulo, interrupted, refused ou closed) — os que dá para registrar'
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer, enum: [10, 25, 50, 100], default: 25 }
 *       - in: query
 *         name: criteria
 *         schema: { type: string }
 *         description: 'Pesquisa avançada (D-BA1) — JSON { chave: valor } com as chaves de GET …/search-criteria; texto = contém, faixa = { from, to }, lookup = id, options = [valores], bool = true|false. Soma em E com filter e com a aba (status). Desconhecida/malformada = 400 SEARCH_CRITERIA_INVALID; valor inválido = 422 SEARCH_CRITERION_INVALID com fields[]'
 *       - in: query
 *         name: sort
 *         schema: { type: string }
 *         description: 'Ordem da lista — <chave>:asc|desc, com uma chave de sortOptions (code, customerName, ourNumber, dtExpiration, value). Vazio vai para o fim. Ausente ou inválida = ordem padrão, sem erro'
 *     responses:
 *       200: { description: 'Envelope paginado { ok, data, page, pageSize, total, sort (aplicada; null = padrão), sortOptions [{ key, labelKey, initialDirection }] } — data lista { id, ourNumber, documentNumber, dtEmission, dtExpiration, value, state, bankAccountLabel, customerName, titles, pendingBankEffects, bankRegistration } — bankRegistration: null (nunca foi ao banco), in-progress (enviado há menos de 10 min, sem resposta), interrupted (sem resposta há mais), registered (vivo no banco), refused (última tentativa recusada) ou closed (o banco encerrou)' }
 *       400: { description: status inválido }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 *   post:
 *     summary: EMITE um boleto (evento E) para 1 título ou N títulos do mesmo cliente
 *     description: >
 *       prompt_boleto_emitido.md D1–D11. Congela taxas/instruções da carteira
 *       (tb_bank_charge_agreement ATIVA — D8), reserva o nosso número
 *       (sequência da carteira; sem faixa = id — D3), valor = soma dos saldos.
 *       Individual: vencimento default = do título; agrupado: vencimento
 *       OBRIGATÓRIO e títulos do MESMO cliente (D9). Título a pagar, quitado
 *       ou já com boleto vigente → 409.
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [agreementId, titles]
 *             properties:
 *               agreementId: { type: integer, description: 'Carteira ativa (lookup /agreements)' }
 *               titles:
 *                 type: array
 *                 items: { type: object, properties: { orderId: { type: integer }, parcel: { type: integer } } }
 *               dtExpiration: { type: string, nullable: true, example: '2026-10-10' }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { id, ourNumber, documentNumber, value, dtExpiration, titles } }' }
 *       400: { description: 'Validação / agrupado sem vencimento (BANK_SLIP_EXPIRATION_REQUIRED)' }
 *       401: { description: Não autenticado }
 *       404: { description: 'AGREEMENT_NOT_FOUND / TITLE_NOT_FOUND' }
 *       409: { description: 'AGREEMENT_INACTIVE / BANK_NOT_FOUND / TITLE_NOT_RECEIVABLE / TITLE_SETTLED / TITLE_HAS_OPEN_SLIP / BANK_SLIP_MIXED_CUSTOMERS' }
 *       500: { description: Erro interno }
 */
router.get('/', controller.list)

/**
 * @swagger
 * /api/bank-slips/search-criteria:
 *   get:
 *     summary: Critérios da pesquisa avançada dos boletos
 *     description: >
 *       Onda 3 (§13) — lista branca sem expressão SQL; o estado segue como aba e a pendência como checkbox.
 *     tags: [BankSlips]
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
 * /api/bank-slips/agreement-lookup:
 *   get:
 *     summary: Lookup de carteiras de cobrança do critério "carteira" (ativas e inativas)
 *     description: >
 *       Lista de apoio { id, name }; inativa vem com "(inativa)".
 *     tags: [BankSlips]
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
router.get('/agreement-lookup', controller.agreementSearchLookup)
router.post('/', controller.issue)

/**
 * @swagger
 * /api/bank-slips/batch-issue:
 *   post:
 *     summary: Emite em LOTE um boleto por título escolhido (COB.E7.P1)
 *     tags: [BankSlips]
 *     description: |
 *       Cada título vira um boleto, com o vencimento e o saldo DELE, pela mesma emissão individual. Um título com problema não
 *       para os outros. Os itens voltam na ordem recebida, um por título (o repetido conta uma vez). `outcome`: `issued`
 *       (boleto emitido), `refused` (não pode: `code` e `error` dizem por quê), `retry` (nada foi feito: repita) ou
 *       `unconfirmed` (a gravação ficou sem resposta: repita, e se o boleto existir volta TITLE_HAS_OPEN_SLIP com o número).
 *       Depois de 20 segundos nenhum título novo começa: `stoppedBy` vem `time`, e os que faltam, `retry` com BATCH_STOPPED.
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [agreementId, titles]
 *             properties:
 *               agreementId: { type: integer, example: 3 }
 *               titles:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 50
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   required: [orderId, parcel]
 *                   properties: { orderId: { type: integer }, parcel: { type: integer } }
 *               paymentTypeId: { type: integer, description: 'Só quando há mais de uma forma de boleto habilitada (D15)' }
 *     responses:
 *       200: { description: 'Envelope { ok, data: { requested, issued, refused, retry, unconfirmed, stoppedBy, retryAfterSeconds, results } } — mesmo com tudo recusado. Linha emitida: { orderId, parcel, outcome, slipId, ourNumber, documentNumber, value, dtExpiration }; as outras: { orderId, parcel, outcome, code, error, fields? }' }
 *       400: { description: 'Corpo inválido (campo que não é do contrato, mais de 50 títulos) — nada é emitido' }
 *       401: { description: Não autenticado }
 *       403: { description: Sem permissão de INSERIR em boletos }
 *       500: { description: 'Erro interno: o relatório não veio, e parte dos títulos pode ter sido emitida' }
 */
router.post('/batch-issue', controller.batchIssue)

/**
 * @swagger
 * /api/bank-slips/agreements:
 *   get:
 *     summary: Lookup das carteiras de cobrança ATIVAS (D8)
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200: { description: 'Envelope { ok, data } — lista { id, agreement, bankAccountLabel, hasRange }' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/agreements', controller.agreementsLookup)

/**
 * @swagger
 * /api/bank-slips/open-titles:
 *   get:
 *     summary: Lookup dos títulos a receber ABERTOS sem boleto vigente (candidatos à emissão)
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string }
 *         description: Cliente (nome) ou nº do título
 *       - in: query
 *         name: customerId
 *         schema: { type: integer }
 *         description: Restringe a um cliente (agrupamento — D9)
 *       - in: query
 *         name: dueFrom
 *         schema: { type: string, example: '2027-02-01' }
 *         description: Vencimento a partir de (inclusive)
 *       - in: query
 *         name: dueTo
 *         schema: { type: string, example: '2027-02-28' }
 *         description: Vencimento até (inclusive)
 *     responses:
 *       200: { description: 'Envelope { ok, data, truncated } — lista { orderId, parcel, number, customerId, entityName, dtExpiration, balance, paymentTypeDescription, paymentTypeKind (B = boleto) } (máx. 100; truncated = há mais). Não traz título PA (compensação de parceria, devolução ao fornecedor)' }
 *       400: { description: 'customerId, dueFrom ou dueTo inválido' }
 *       401: { description: Não autenticado }
 *       500: { description: Erro interno }
 */
router.get('/open-titles', controller.openTitlesLookup)

/**
 * @swagger
 * /api/bank-slips/{id}:
 *   get:
 *     summary: Detalhe do boleto — cabeçalho congelado + títulos + eventos
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200: { description: 'Envelope { ok, data } — boleto completo (+ titleRows[], events[])' }
 *       401: { description: Não autenticado }
 *       404: { description: Boleto não encontrado }
 *       500: { description: Erro interno }
 */
/**
 * @swagger
 * /api/bank-slips/refresh:
 *   post:
 *     tags: [BankSlips]
 *     summary: Consulta ativa — atualiza com o banco as apresentações vivas (Onda 2, D-I9)
 *     description: |
 *       Gatilho da Onda 2 (sem URL pública para webhook até a Onda 4): a tela chama ao
 *       abrir e no botão "Atualizar com o banco". THROTTLE/RODÍZIO — só apresentações NÃO
 *       consultadas há `minMinutes` (default 5, mínimo 1; marca `last_queried_at`, migration
 *       056 — nunca consultadas primeiro), no máximo `limit` (default 8) por chamada (rate
 *       limit do sandbox: 10/min), orçamento TOTAL de 20 s e UMA varredura por institution de
 *       cada vez (chamadas simultâneas recebem o mesmo relatório). Antes, reconcilia envios
 *       interrompidos por seuNumero (D-I13). Banco fora/limite → para cedo (fail-closed,
 *       `stoppedEarly`).
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { minMinutes: { type: integer, minimum: 1, maximum: 1440 }, limit: { type: integer, minimum: 1, maximum: 50 } } }
 *     responses:
 *       200: { description: 'Envelope { ok, data: { checked, changed, reconciled, errors[], stoppedEarly } }' }
 */
// D-PV40 (Valdo 2026-10-20 — "transmitir e consultar são dois verbos independentes"): perguntar ao banco a situação dos boletos
// sem mudar estado nele = CONSULTAR (12); TRANSMITIR (9) fica para o que MUDA estado no terceiro (registrar, simular no sandbox).
// Simétrico ao fisco (nfse-api `refresh`/rodízio = CONSULTAR). Princípio D-PV27: o verbo nomeia a finalidade, nunca o transporte.
router.post('/refresh', privilegeAct(PRIVILEGE_CONSULTAR), registration.refreshOpen)

router.get('/:id', controller.getOne)

/**
 * @swagger
 * /api/bank-slips/{id}/settle:
 *   post:
 *     summary: LIQUIDA manualmente (evento L) — 1 baixa para os N títulos sob UM settled_code
 *     description: >
 *       D5/D7: statement na conta CONGELADA do boleto com doc_reference =
 *       nosso número; valor rateado por título na proporção do vínculo,
 *       sobra sobre o valor de face vai como juros no último título; tarifa
 *       fica para a conciliação. Só boleto em aberto (409 BANK_SLIP_NOT_OPEN).
 *     tags: [BankSlips]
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
 *             required: [paidValue, dtPayment]
 *             properties:
 *               paidValue: { type: number }
 *               dtPayment: { type: string, example: '2026-09-10' }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { settledCode, statementId, event, titles } }' }
 *       400: { description: Validação }
 *       401: { description: Não autenticado }
 *       404: { description: Boleto não encontrado }
 *       422: { description: 'BANK_SLIP_FUTURE_PAYMENT — data do pagamento no futuro (D-G36)' }
 *       409: { description: 'BANK_SLIP_NOT_OPEN' }
 *       500: { description: Erro interno }
 */
router.post('/:id/settle', privilegeAct(PRIVILEGE_ALTERAR), controller.settle)                // D-PV7: liquidar = A

/**
 * @swagger
 * /api/bank-slips/{id}/cancel:
 *   post:
 *     summary: CANCELA o boleto (evento C) — libera os títulos para reemissão ou outra forma
 *     tags: [BankSlips]
 *     security:
 *       - BearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               note: { type: string, nullable: true, maxLength: 255 }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { event } }' }
 *       401: { description: Não autenticado }
 *       404: { description: Boleto não encontrado }
 *       409: { description: 'BANK_SLIP_NOT_OPEN (liquidado ou já cancelado)' }
 *       500: { description: Erro interno }
 */
router.post('/:id/cancel', privilegeAct(PRIVILEGE_CANCELAR), controller.cancel)              // D-PV7: cancelar = 7

/**
 * @swagger
 * /api/bank-slips/{id}/reverse:
 *   post:
 *     summary: ESTORNA a liquidação (evento X) — inverte todas as baixas do settled_code e reabre o boleto
 *     tags: [BankSlips]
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
 *             required: [reason]
 *             properties:
 *               reason: { type: string, maxLength: 100 }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { event, reversed, settledCode } }' }
 *       401: { description: Não autenticado }
 *       404: { description: Boleto não encontrado }
 *       409: { description: 'BANK_SLIP_NOT_SETTLED (último evento não é L)' }
 *       500: { description: Erro interno }
 */
router.post('/:id/reverse', privilegeAct(PRIVILEGE_CANCELAR), controller.reverse)            // D-PV7: estornar = 7

/**
 * @swagger
 * /api/bank-slips/{id}/register:
 *   post:
 *     tags: [BankSlips]
 *     summary: Apresenta o boleto ao banco (registro) — Onda 2, D-I5…D-I7
 *     description: |
 *       Cria a apresentação `attempt` N (`tb_bank_slip_registration`) e envia ao banco
 *       pelo canal API da CONTA do boleto. Emissão ASSÍNCRONA: volta `requestCode`
 *       (codigoSolicitacao); linha digitável/Pix chegam na consulta. Pagador vem da
 *       cadeia do cliente — incompleto → 422 BANK_PAYER_INCOMPLETE com o campo.
 *       Boleto com apresentação vigente → 409 BANK_SLIP_ALREADY_REGISTERED. Banco
 *       recusou → a tentativa fica como F e o erro do banco volta (422/503).
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       201: { description: 'Envelope { ok, data: { slipId, attempt, requestCode, environment } }' }
 *       409: { description: Já registrado / canal ausente / boleto não aberto }
 *       422: { description: Pagador incompleto / banco recusou }
 *       503: { description: Banco indisponível }
 * /api/bank-slips/{id}/refresh:
 *   post:
 *     tags: [BankSlips]
 *     summary: Consulta o banco e grava a VOZ dele sobre a apresentação vigente
 *     description: Idempotente — mesma situação e data não geram evento. RECEBIDO → liquidação (L, source A); CANCELADO/EXPIRADO → C; efeito recusado pelas nossas regras fica como pendência (`effectRefused`).
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: 'Envelope { ok, data: { changed, kind, bankStatus, slipEvent, effectRefused } }' }
 *       409: { description: Nunca apresentado }
 * /api/bank-slips/{id}/pdf:
 *   get:
 *     tags: [BankSlips]
 *     summary: PDF oficial do banco (base64)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     responses:
 *       200: { description: 'Envelope { ok, data: { pdfBase64, requestCode } }' }
 *       409: { description: Não registrado }
 * /api/bank-slips/{id}/pay-sandbox:
 *   post:
 *     tags: [BankSlips]
 *     summary: SANDBOX — simula o pagamento no banco e consulta (prova do critério 2 da Onda 2)
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object, properties: { via: { type: string, enum: [BOLETO, PIX] } } }
 *     responses:
 *       200: { description: 'Envelope { ok, data } (forma do refresh)' }
 *       409: { description: Fora do sandbox / sem apresentação }
 */
router.post('/:id/register', privilegeAct(PRIVILEGE_TRANSMITIR), registration.register)       // D-PV7: registrar no banco = 9
router.post('/:id/refresh', privilegeAct(PRIVILEGE_CONSULTAR), registration.refresh)          // D-PV40: consultar o banco = CONSULTAR
router.get('/:id/pdf', privilegeAct(PRIVILEGE_IMPRIMIR), registration.pdf)                    // D-PV7: PDF = 4
router.post('/:id/pay-sandbox', privilegeAct(PRIVILEGE_TRANSMITIR), registration.paySandboxHandler)   // D-PV40: simular o pagamento MUDA estado no banco de testes = TRANSMITIR

/**
 * @swagger
 * /api/bank-slips/batch-register:
 *   post:
 *     tags: [BankSlips]
 *     summary: Registra no banco, em LOTE, os boletos escolhidos (COB.E7.P1)
 *     description: |
 *       Um a um, pelo mesmo registro individual, na ordem recebida; o repetido conta uma vez. `outcome`: `registered` (o banco
 *       aceitou, agora ou num envio anterior que tinha ficado sem resposta), `refused` (não pode: `code`, `error` e às vezes
 *       `fields` dizem por quê), `retry` (nada ficou no banco: repita) ou `unconfirmed` (o banco PODE ter registrado: espere
 *       10 minutos e registre de novo, que o sistema pergunta ao banco antes de mandar outra vez).
 *       O lote para, e devolve os que faltam como `retry` com BATCH_STOPPED, quando o tempo da chamada acaba (`time`), o banco
 *       está fora (`bank-unavailable`), o limite de chamadas dele chega (`bank-rate-limit`, com `retryAfterSeconds`) ou ele
 *       recusa o certificado ou a senha da conta (`bank-credential`).
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [slipIds]
 *             properties:
 *               slipIds: { type: array, minItems: 1, maxItems: 10, items: { type: integer }, example: [262, 263] }
 *     responses:
 *       200: { description: 'Envelope { ok, data: { requested, registered, refused, retry, unconfirmed, stoppedBy, retryAfterSeconds, results } } — mesmo com tudo recusado. Linha registrada: { slipId, outcome, attempt, requestCode, environment }; as outras: { slipId, outcome, code, error, fields? }' }
 *       400: { description: 'Corpo inválido (campo que não é do contrato, mais de 10 boletos) — nada vai ao banco' }
 *       401: { description: Não autenticado }
 *       403: { description: Sem permissão de TRANSMITIR em boletos }
 *       500: { description: 'Erro interno: o relatório não veio, e parte dos boletos pode ter ido ao banco' }
 */
router.post('/batch-register', privilegeAct(PRIVILEGE_TRANSMITIR), registration.batchRegister)   // D-PV7: registrar no banco = 9

/**
 * @swagger
 * /api/bank-slips/{id}/reapply:
 *   post:
 *     tags: [BankSlips]
 *     summary: REAPLICA o efeito de uma voz do banco (R/C/V) recusada na hora — ato manual (D-I25); grava evento E
 *     description: 'A mesma porta de efeitos recebe a voz JÁ GRAVADA (sem consultar o banco). Recusa de novo = 409 com o motivo e nada gravado.'
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: integer } }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [attempt, event]
 *             properties:
 *               attempt: { type: integer, description: Nº da apresentação }
 *               event: { type: integer, description: Nº do evento R/C/V com slip_event nulo }
 *     responses:
 *       201: { description: 'Envelope { ok, data: { slipId, attempt, event, reapplyEvent, slipEvent } }' }
 *       403: { description: 'Sem o privilégio do EFEITO reaplicado — ALTERAR (voz R → liquidação) ou CANCELAR (voz C/V → cancelamento) na tela de boletos (D-PV27)' }
 *       404: { description: BANK_SLIP_REGISTRATION_EVENT_NOT_FOUND }
 *       409: { description: 'BANK_SLIP_EFFECT_NOT_PENDING (sem efeito / já aplicado) ou a recusa da regra (ex.: BANK_SLIP_NOT_OPEN, caixa fechado)' }
 */
// D-PV27 (Valdo 2026-10-20, fecha a Q-PV22 = (b)): reaplicar NÃO fala com o banco — aplica no ERP o efeito que o banco já disse.
// O privilégio é o do EFEITO reaplicado, decidido pela VOZ do evento ANTES de executar: ALTERAR quando reaplica a liquidação (R → L),
// CANCELAR quando reaplica o cancelamento/expiração (C/V → C). A guarda do roteador não sabe a voz → na guarda vale o VISUALIZAR da
// tela (chegar ao boleto; gate adversarial: rota aberta deixava quem não tem a tela sondar a existência do evento) e a POLÍTICA do
// controller decide o EFEITO (`bank-slips.reapply-policy.ts` — mesmo molde da política do desconto, ARQUITETURA_MODULOS_API).
router.post('/:id/reapply', privilegeAct(PRIVILEGE_VISUALIZAR), registration.reapply)
// Nota: POST /:id/register devolve 409 BANK_SLIP_EFFECT_PENDING enquanto houver voz R/C/V
// com efeito recusado — a pendência se resolve pelo reapply, nunca por nova apresentação.

export default router
