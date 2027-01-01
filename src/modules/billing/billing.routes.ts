import { Router } from 'express'
import * as controller from './billing.controller'
import { requirePrivilegeFor, requireInterfaceFor } from '@shared/auth/require-privilege'
import { resolveFromBody, resolveFromParam } from './billing.interface-resolver'
import { PRIVILEGE_FATURAR, PRIVILEGE_CANCELAR } from '@shared/auth/privileges'

/**
 * Rotas do faturamento (/api/billing — W2 Onda 3, rodada R4). Processo, não
 * cadastro: dois POSTs. Flag técnica 'billing'.
 */
const router = Router()

/**
 * @swagger
 * /api/billing/validate:
 *   post:
 *     summary: Valida a ordem para faturamento (lote completo)
 *     description: >-
 *       Valida emitente, destinatário e itens de UMA vez e devolve a LISTA
 *       COMPLETA de pendências (nunca para na primeira). Para cada item de
 *       mercadoria SEM escolha manual de regra, roda o motor de match e
 *       GRAVA a regra encontrada (tb_order_item_tax_rule, origin 'A') — o
 *       faturamento consome a regra gravada sem rebuscar. Escolha manual
 *       (origin 'M') nunca é sobrescrita. issues vazio = pronto p/ faturar.
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId]
 *             properties:
 *               orderId: { type: integer }
 *               adjustment:
 *                 type: object
 *                 description: Obrigatório para ordem de AJUSTE (sentido + CFOP)
 *                 properties:
 *                   direction: { type: string, enum: [E, S] }
 *                   cfopId: { type: string }
 *                   returnedOrderId:
 *                     type: integer
 *                     description: >-
 *                       Devolução de mercadoria — id do pedido de VENDA
 *                       original (exige direction E e pedido FATURADO).
 *                       Valida cliente, itens, saldo devolvível acumulado e
 *                       valor unitário; o vendedor é DERIVADO do pedido
 *                       original.
 *     responses:
 *       200: { description: "{ ok, data: { orderId, branch, issues[], rulesResolved, rulesManual, ibscbs } } — ibscbs (IB-3, D-IB76): a declaração IBS/CBS PREVISTA do ramo de serviço { competenceDate, obligationStart, obligatory, declared, omitted[], refusal: {code, message} | null } pela mesma composição do faturamento (só-pergunta, hoje do estabelecimento); antes da obrigação é só aviso; depois, a recusa também vira issue scope ibscbs (bloqueia). null = sem serviço — omitted[] ∈ not-classified | no-line | not-applicable | requires-regular | place-indicator | nbs-missing | nbs-not-accepted | divergent | cst-without-group (lista FECHADA — IBSCBS_OMISSIONS, D-IB91; cst-without-group = CST que não leva o grupo IBS/CBS, D-IB113) · atObligation (D-IB89): antes da obrigação, o veredito NA DATA DA OBRIGAÇÃO" }
 *       400: { description: Payload inválido }
 *       401: { description: Sem JWT }
 *       403: { description: Flag billing desabilitada }
 *       404: { description: Ordem não encontrada }
 *       409: { description: Ordem já faturada }
 *       422: { description: Ordem sem ramo identificado }
 *       500: { description: Erro interno }
 */
// D-PV23 (Valdo 2026-10-20, Q-PV14 (a)): /validate GRAVA a regra por item (origin 'A') — FATURAR pela interface do RAMO,
// o mesmo resolvedor do /invoice (antes: sem guarda nenhuma — LOW do gate adversarial da D-PV2).
router.post('/validate', requirePrivilegeFor(PRIVILEGE_FATURAR, resolveFromBody), controller.validate)

/**
 * @swagger
 * /api/billing/invoice:
 *   post:
 *     summary: Fatura a ordem (nota + impostos por item + financeiro)
 *     description: >-
 *       Consome as regras GRAVADAS pela validação (item sem regra = 422
 *       REQUIRES_VALIDATION). Calcula os tributos por item na ordem T1
 *       (@shared/tax-rule), grava nas tabelas de imposto por item, gera
 *       tb_invoice (número MAX+1 por modelo+série, menos o 55, que nasce sem número — D-NE257; série da config
 *       invoice_serie) + tb_invoice_merchandise e MATERIALIZA o financeiro
 *       (tb_order_installment elaborado, senão o prazo gera as parcelas) —
 *       tudo em UMA transação. Nota nasce NÃO transmitida (status '0').
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId]
 *             properties:
 *               orderId: { type: integer }
 *               useMvaOriginal:
 *                 type: boolean
 *                 description: true = MVA original do cadastro; false (default) = MVA ajustada pela carga real (P3.2)
 *               adjustment:
 *                 type: object
 *                 properties:
 *                   direction: { type: string, enum: [E, S] }
 *                   cfopId: { type: string }
 *                   returnedOrderId:
 *                     type: integer
 *                     description: >-
 *                       Devolução de mercadoria — id do pedido de VENDA
 *                       original. Revalidado como gate DURO (422
 *                       RETURN_INVALID / RETURN_REQUIRES_ENTRY); grava a
 *                       âncora + elos por item e a comissão NEGATIVA do
 *                       vendedor derivado. Venda gera comissão POSITIVA por
 *                       item na mesma transação (kind F).
 *     responses:
 *       201: { description: "{ ok, data: { orderId, invoiceNumber, serie, model, totalValue, parcels, autoSettled, bankSlipsIssued, chargeableParcels, ibscbs } } — ibscbs (IB-2, D-IB65): { declared, omitted[] } da declaração IBS/CBS CONGELADA no ramo de serviço (vai ao DPS a partir da IB-3 — declared não é prova de envio); null = nota sem ramo de serviço — omitted[] ∈ not-classified | no-line | not-applicable | requires-regular | place-indicator | nbs-missing | nbs-not-accepted | divergent | cst-without-group (lista FECHADA — IBSCBS_OMISSIONS, D-IB91; cst-without-group = CST que não leva o grupo IBS/CBS, D-IB113) — `invoiceNumber` pode vir null: a nota de mercadoria (55) nasce sem número e o recebe na transmissão (D-NE257)." }
 *       400: { description: Payload inválido }
 *       401: { description: Sem JWT }
 *       403: { description: Flag billing desabilitada }
 *       404: { description: Ordem não encontrada }
 *       409: { description: "Ordem já faturada; ou, no REFATURAMENTO, o número que o fisco registrou na vida anterior da nota já está na sequência de notas para outro documento (INVOICE_NUMBER_CONFLICT — a cópia para a tabela de controle roda antes da vida nova, NFE.E1.P9; dado incoerente, vai ao suporte; nada foi gravado)" }
 *       422: { description: "Pendências de validação (REQUIRES_VALIDATION), negociação ausente ou — com ramo de serviço, depois da obrigação (D-IB8/D-IB62/D-IB63) — INVOICE_SERVICE_IBSCBS_REQUIRED / INVOICE_SERVICE_MULTI_DECLARATION (fields[] por item); em QUALQUER nota (mercadoria também — D-IB99), IBSCBS_REGULAR_REGIME_UNSUPPORTED quando a opção de apuração do IBS/CBS vigente na competência é o regime regular (2/3), ainda não suportado — nada é gravado; com MERCADORIA (IBS.E9.P3, D-IB134/D-IB136), BILLING_IBSCBS_CLASSIFICATION_REQUIRED quando a regra de tributação do item não tem a classificação de IBS/CBS, ou IBSCBS_CLASSIFICATION_NOT_FOUND quando o cClassTrib da regra não existe ou não está vigente na data de emissão (fields[] por item; o code é o do primeiro problema) — nada é gravado. O /validate lista as mesmas pendências (scope item, field ibscbsClassification)" }
 *       503: { description: "No REFATURAMENTO de nota cuja vida anterior era NF-e (55): a voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130); nada foi gravado (NFE.E1.P9)" }
 *       500: { description: Erro interno }
 */
// Q-P5 (cancelamento, 2026-09-08): FATURAR e CANCELAR são privilégios de
// AÇÃO da interface 'orders' aplicados na rota (super/admin passam).
// Q-G29: FATURAR na interface do RAMO (orders / order-returns; OS tem rota própria)
router.post('/invoice', requirePrivilegeFor(PRIVILEGE_FATURAR, resolveFromBody), controller.invoice)

/**
 * @swagger
 * /api/billing/cancel:
 *   post:
 *     summary: Cancela no ERP a nota de um pedido faturado
 *     description: >-
 *       Desfaz o faturamento (prompt_cancelamento_nota.md D1–D17): exige
 *       motivo; RECUSA se houver título baixado, boleto liquidado, cheque que
 *       avançou de estado ou devolução apontando para a nota (409
 *       INVOICE_CANCEL_BLOCKED com fields[] tipado — resolva antes). Cancela
 *       boletos abertos, estorna o recebimento dos cheques em custódia (exige
 *       caixa aberto — D16), compensa a comissão, soft-deleta financeiro,
 *       snapshots fiscais e a nota (número liberado — D4), grava o evento C
 *       e devolve o pedido a aberto (refaturável). A nota de DEVOLUÇÃO segue a
 *       mesma regra e a mesma barreira da NF-e (NFE.E1.P11): sem registro
 *       fiscal a devolução volta a aberta; os elos por item ficam e o saldo
 *       devolvível da venda de origem volta pela leitura (D-A36). Nota que o
 *       fisco autorizou, em homologação ou em produção, só cancela aqui depois
 *       de cancelada no fisco, e FICA (a denegada antiga também): evento C, número e snapshots mantidos,
 *       e o pedido vira C em vez de reabrir (D3/D4; SETES-API#11). Privilégio
 *       CANCELAR (7) da interface do RAMO (orders, service-orders ou
 *       order-returns).
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId, reason]
 *             properties:
 *               orderId: { type: integer }
 *               reason:  { type: string, maxLength: 255 }
 *     responses:
 *       200: { description: "{ ok, data: { orderId, invoiceNumber, event, checksReversed[], bankSlipsCancelled[], releasedTitles[{bankSlipId, orderId, parcel}] (D-G9: títulos de OUTROS pedidos liberados do boleto agrupado cancelado), commissionsCompensated } } — sem registro fiscal, pedido de ORDEM DE SERVIÇO volta a aberta (Q-G3; bloco serviceOrder se o cliente já tem outra OS aberta) — `invoiceNumber` pode vir null: a nota de mercadoria (55) nasce sem número e o recebe na transmissão (D-NE257)." }
 *       400: { description: Payload inválido / motivo ausente (INVOICE_REASON_REQUIRED) }
 *       401: { description: Sem JWT }
 *       403: { description: Flag billing desabilitada ou sem privilégio CANCELAR (PRIVILEGE_REQUIRED) }
 *       404: { description: Pedido/nota não encontrados }
 *       409: { description: "Não cancelável (INVOICE_NOT_CANCELLABLE), bloqueada (INVOICE_CANCEL_BLOCKED — o bloco fiscal traz barrier {kind, reason?, attempt}, D-F141), sem caixa aberto (NO_OPEN_CASHIER) ou o número que o fisco registrou já está na sequência de notas para outro documento (INVOICE_NUMBER_CONFLICT — a cópia para a tabela de controle roda antes de a vida da nota acabar, NFE.E1.P9; dado incoerente, vai ao suporte; nada foi alterado)" }
 *       503: { description: "A voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130); nada foi alterado" }
 *       500: { description: Erro interno }
 */
// Q-G16/Q-G22: CANCELAR na interface do RAMO do pedido — ciclo de OS vivo →
// `service-orders`; âncora de devolução, mesmo soft-deletada (D-A31) → `order-returns`
// (NFE.E1.P11); senão `orders` (orderId inválido cai em `orders`; o DTO recusa depois)
router.post('/cancel', requirePrivilegeFor(PRIVILEGE_CANCELAR, resolveFromBody), controller.cancel)

/**
 * @swagger
 * /api/billing/cancel-waiver:
 *   post:
 *     summary: Mantém a nota cuja NFS-e foi cancelada por SUBSTITUIÇÃO no fisco (e105102)
 *     description: >-
 *       Rodada 13 das APIs fiscais (D-F67/D-F72/D-F73/D-F74). O cancelamento por substituição é feito FORA do
 *       produto (portal do fisco) e gera uma NFS-e substituta que o ERP não conhece — por isso a voz C fica sem
 *       efeito automático (D-F64). Este ato registra a decisão humana de NÃO cancelar a nota no ERP (motivo e
 *       autoria em tb_invoice_cancel_waiver): a pendência some da seção "No fisco", do rodízio e do lote. A
 *       alternativa é cancelar a nota (POST /api/billing/cancel). Só vale para a
 *       voz C vigente com código 105102, em homologação ou em produção (voz lida no banco fiscal_api — F2a), nota viva e não cancelada. Idempotente por (nota, chave):
 *       repetir devolve alreadyWaived=true. Privilégio CANCELAR (7) na interface do ramo.
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId, reason]
 *             properties:
 *               orderId: { type: integer }
 *               reason:  { type: string, minLength: 1, maxLength: 255 }
 *     responses:
 *       200: { description: "{ ok, data: { orderId, accessKey, createdAt, alreadyWaived } }" }
 *       400: { description: Payload inválido / motivo ausente (VALIDATION_FAILED · INVOICE_REASON_REQUIRED) }
 *       401: { description: Sem JWT }
 *       403: { description: Sem privilégio CANCELAR no ramo (PRIVILEGE_REQUIRED) }
 *       404: { description: Nota não encontrada (INVOICE_NOT_FOUND) }
 *       409: { description: INVOICE_CANCEL_WAIVER_NOT_APPLICABLE (não é substituição, nota já cancelada ou efeito já aplicado) · RESOURCE_BUSY }
 *       503: { description: "A voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130); nada foi gravado" }
 */
router.post('/cancel-waiver', requirePrivilegeFor(PRIVILEGE_CANCELAR, resolveFromBody), controller.cancelWaiver)

// ---------------------------------------------------------------------------
// FISCO — F2a, etapa A3 (D-F4/D-F11/D-F115): o setes-api é PASSIVO. As 9 rotas fiscais daqui (transmitir, lote, pendentes,
// rodízio, cancelar no fisco, consultar, visão "No fisco", XML, DANFSe) MORRERAM — o app fala com a nfse-api direto (D-F4). Ficam
// só os FATOS DO ERP sobre a nota: o plano de cancelamento (consultivo) e o efeito da voz do fisco na nota (+ a dispensa acima).
// ---------------------------------------------------------------------------

/**
 * @swagger
 * /api/billing/{orderId}/cancel-plan:
 *   get:
 *     summary: Plano de cancelamento da nota (consultivo — nada é gravado)
 *     description: >-
 *       F2a (D-F29/D-F115). O app consulta ANTES de pedir o cancelamento no fisco (nfse-api) e de mandar o
 *       POST /api/billing/cancel. É o MESMO cálculo do POST (uma política só), numa transação sempre desfeita:
 *       bloqueios locais (título baixado, boleto liquidado, cheque que avançou, devolução, OS do cliente aberta)
 *       e o bloco FISCAL lido da voz do fisco no banco fiscal_api — transmissão em andamento, NFS-e ou NF-e autorizada,
 *       em homologação ou em produção (cancele no fisco primeiro), NF-e sem resposta conclusiva (consulte na nfe-api) ou
 *       NFS-e com envio interrompido sem a PROVA da reconferência (reconfira na nfse-api; a prova só é pedida em produção). fiscalRecord diz o destino: com registro fiscal, nos dois ambientes, a nota fica
 *       (evento C) e o pedido vira C.
 *       cancellable também exige caixa aberto do operador quando o cancelamento grava linha de caixa (D16 — cashierOpen).
 *       Mudou entre a consulta e o POST = o POST recusa com o plano novo. O bloco fiscal traz a barreira TIPADA
 *       (barrier {kind: authorized|in-flight|cancel-in-flight|reconfirm|unanswered, reason?, attempt, branch? (merchandise = NF-e; ausente = NFS-e)} — D-F141) para a tela
 *       escolher a ação. Privilégio CANCELAR na interface do ramo — a guarda do POST (D-F131); a consulta espera
 *       trava no máximo 3 s (409 RESOURCE_BUSY — nunca segura a nota que a nfse-api trava).
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: "{ ok, data: { orderId, invoiceNumber, cancellable, blocks[{field: title|bankSlip|check|return|serviceOrder|fiscal, ref, message, barrier? (só no fiscal)}], fiscalRecord, effects: { bankSlipsToCancel[], releasedTitles[], checksToReverse[{checkId, number}], commissionsToCompensate, touchesCash, cashierOpen (D16 do operador — null quando não toca o caixa) } } } — `invoiceNumber` pode vir null: a nota de mercadoria (55) nasce sem número e o recebe na transmissão (D-NE257)." }
 *       400: { description: orderId inválido (INVALID_ID) }
 *       401: { description: Sem JWT }
 *       403: { description: Interface do ramo não contratada (INTERFACE_NOT_ALLOWED) ou sem o privilégio CANCELAR (PRIVILEGE_REQUIRED) }
 *       404: { description: Pedido/nota não encontrados (ORDER_NOT_FOUND · INVOICE_NOT_FOUND) }
 *       409: { description: Pedido não faturado / nota não cancelável (INVOICE_NOT_CANCELLABLE) · RESOURCE_BUSY (trava além de 3 s) }
 *       503: { description: "A voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130)" }
 */
// D-F131 (= Q-F139 (a)): a MESMA guarda do POST — quem não pode cancelar não segura as travas do plano
router.get('/:orderId/cancel-plan', requirePrivilegeFor(PRIVILEGE_CANCELAR, resolveFromParam), controller.cancelPlan)

/**
 * @swagger
 * /api/billing/{orderId}/fiscal-effect:
 *   get:
 *     summary: Efeito da voz do fisco na nota (D-F114) e a dispensa vigente
 *     description: >-
 *       F2a (D-F79/D-F114/D-F115). Classificação DERIVADA da voz vigente da vida vigente (banco fiscal_api) × nota ×
 *       dispensa: none (nada a fazer) · apply (o fisco cancelou — aplique o cancelamento local pelo POST
 *       /api/billing/cancel) · decide (NFS-e SUBSTITUÍDA no fisco, e105102 — "manter a nota" pelo POST
 *       /api/billing/cancel-waiver ou cancelar a nota) · cancel (cancelamento DE OFÍCIO, e305101 — cancele a nota).
 *       Vale igual em homologação e em produção. A tela "No fisco" compõe com a nfse-api (a voz em si). Leitura sem trava.
 *       Interface do ramo contratada (D-F37).
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: "{ ok, data: { orderId, lifeEvent, invoiceCancelled, effect: none|apply|decide|cancel, cancelWaiver: { accessKey, reason, userId, createdAt } | null, serviceTitleCheck: { attempt, verdict: confere|explicada-das|diverge-maior|diverge-menor|nao-conferido, difference, authority: { totalInvoiceValue, ibsTotalValue, cbsValue } | null, erpNetValue, complementsValue, act: { kind: acknowledged|complement, userId, createdAt, complementParcel } | null, pending } | null } } — serviceTitleCheck (IBS.E9.P2, D-IB148…D-IB154): a conferência dos títulos da NFS-e com os valores do fisco, calculada na leitura; null sem o ramo de serviço. Valores em texto decimal" }
 *       400: { description: orderId inválido (INVALID_ID) }
 *       401: { description: Sem JWT }
 *       403: { description: Interface do ramo não contratada (INTERFACE_NOT_ALLOWED) }
 *       404: { description: Nota não encontrada (INVOICE_NOT_FOUND) }
 *       409: { description: RESOURCE_BUSY (a nota mudou durante a leitura) }
 *       503: { description: "A voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130); nunca 'nada pendente' calado. Também a view dos valores do fisco da NFS-e (IBS.E9.P2), nunca 'não conferido' calado" }
 */
router.get('/:orderId/fiscal-effect', requireInterfaceFor(resolveFromParam), controller.fiscalEffect)

/**
 * @swagger
 * /api/billing/{orderId}/fiscal-number:
 *   post:
 *     summary: Copia para a nota o número que o fisco registrou (controle de sequência de notas)
 *     description: >-
 *       NFE.E1.P6 (D-NE259/D-NE301/D-NE302/D-NE303). O app chama depois de cada ação no fisco (transmitir, consultar, cancelar).
 *       O ERP lê a voz publicada do banco fiscal (nunca chama a API fiscal nem o fisco) e, quando o fisco REGISTROU a nota
 *       (autorizada, cancelada ou denegada), grava a linha do controle de sequência, leva o número à nota e troca o número
 *       dos títulos de `pedido/pedido-parcela` para `pedido/nota-parcela`. Enquanto o fisco não registrou (rejeitada, em
 *       processamento, sem resposta, nunca transmitida) nada é gravado e `situation` vem null. Repetir não muda nada.
 *       Sem corpo. Interface do ramo contratada (a guarda do fiscal-effect — D-F37).
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: integer, minimum: 1 } }
 *     responses:
 *       200: { description: "{ ok, data: { orderId, invoiceNumber (null enquanto o fisco não registrou), situation: authorized|cancelled|denied|null, billsRenumbered } }" }
 *       400: { description: orderId inválido (INVALID_ID) }
 *       401: { description: Sem JWT }
 *       403: { description: Interface do ramo não contratada (INTERFACE_NOT_ALLOWED) }
 *       404: { description: Nota não encontrada (INVOICE_NOT_FOUND) }
 *       409: { description: "INVOICE_NUMBER_CONFLICT (o número já está na sequência para outro documento, ou a nota já tem outro número na mesma vida) · RESOURCE_BUSY (a nota está travada)" }
 *       503: { description: "A voz do fisco (banco do serviço fiscal) ilegível agora — FISCAL_VOICE_UNAVAILABLE com ref do alarme (D-F130); nada é gravado" }
 */
router.post('/:orderId/fiscal-number', requireInterfaceFor(resolveFromParam), controller.fiscalNumber)

/**
 * @swagger
 * /api/billing/{orderId}/title-check-act:
 *   post:
 *     summary: Ato sobre a conferência dos títulos da NFS-e com os valores do fisco (ciência ou título complementar)
 *     description: >-
 *       IBS.E9.P2 (D-IB148, D-IB149, D-IB150, P-IBS-24). Só quando a conferência do GET /fiscal-effect diz diverge-maior (o fisco
 *       cobrou mais que o ERP), uma vez por tentativa da NFS-e. acknowledged = ciência (nenhum título muda). complement = título
 *       complementar da diferença, só com a opção B da empresa (Faturamento → service_total_divergence): parcela nova do mesmo
 *       pedido, depois da última viva, com o vencimento do corpo e a forma de pagamento da última parcela; nasce em aberto, sem baixa
 *       nem boleto automáticos, e sai com o cancelamento da nota. Privilégio FATURAR da interface do ramo.
 *     tags: [billing]
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: orderId, required: true, schema: { type: integer, minimum: 1 } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [attempt, kind]
 *             properties:
 *               attempt: { type: integer, minimum: 1, description: "A tentativa da NFS-e que a conferência mostrou" }
 *               kind: { type: string, enum: [acknowledged, complement] }
 *               dueDate: { type: string, format: date, description: "Vencimento do título complementar (obrigatório no complement)" }
 *     responses:
 *       201: { description: "{ ok, data: { orderId, attempt, kind, difference, complementParcel (null na ciência), createdAt } }" }
 *       400: { description: orderId ou corpo inválido (INVALID_ID, VALIDATION_FAILED) }
 *       401: { description: Sem JWT }
 *       403: { description: Sem o privilégio FATURAR do ramo (PRIVILEGE_REQUIRED) }
 *       404: { description: Nota não encontrada (INVOICE_NOT_FOUND) }
 *       409: { description: "SERVICE_TITLE_CHECK_CHANGED (outra tentativa da NFS-e desde a leitura) · SERVICE_TITLE_ACT_EXISTS (a tentativa já tem ato) · SERVICE_TITLE_COMPLEMENT_PARCEL_TAKEN (a parcela seguinte já tem título vivo) · RESOURCE_BUSY" }
 *       422: { description: "SERVICE_TITLE_ACT_NOT_ALLOWED (a conferência não é diverge-maior) · SERVICE_TITLE_COMPLEMENT_DISABLED (opção A, só avisar) · SERVICE_TITLE_COMPLEMENT_NO_PARCEL · SERVICE_TITLE_CHECK_NOT_APPLICABLE (nota cancelada, sem vida ou sem o ramo de serviço)" }
 *       503: { description: "A voz do fisco ou a view dos valores do fisco ilegível agora — FISCAL_VOICE_UNAVAILABLE; nada é gravado" }
 */
router.post('/:orderId/title-check-act', requirePrivilegeFor(PRIVILEGE_FATURAR, resolveFromParam), controller.titleCheckAct)


export default router
