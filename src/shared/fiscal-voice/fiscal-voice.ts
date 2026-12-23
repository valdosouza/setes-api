import {
  readFamilyTransmissions, readFamilyTransmissionsMany, assertFamilyViewsReadable, SERVICE_VOICE_READING,
  invoiceRef, WEB_TERMINAL, MERCHANDISE_VOICE_READING, readVoidedRanges, assertVoidedRangesViewReadable, VOIDED_RANGES_VIEW,
  assertServiceAuthorityIbscbsViewReadable, SERVICE_AUTHORITY_IBSCBS_VIEW, readServiceAuthorityIbscbs,
} from 'fiscal-api/reading'
import type {
  ServiceTransmissionView, InvoiceLifeRef, ReadQueryable, MerchandiseTransmissionView, VoidedRange, WithdrawnRangeScope,
  ServiceAuthorityIbscbs,
} from 'fiscal-api/reading'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { newCrashRef, recordCrash } from '@shared/errors/crash.repository'
import { contentionToHttpError } from '@shared/db/contention'
import { currentActor } from '@shared/request-actor'
import logger from '@shared/logger/logger'

/**
 * PORTA DE LEITURA da voz do fisco — F2a, etapa A3 (`prompt_apis_fiscais_isoladas.md` §22.2: parecer do guardião — "a ÚNICA peça
 * nova do ERP"). O setes-api é PASSIVO (D-F4/D-F11): nunca fala com o fisco nem com as APIs fiscais; LÊ a voz ONDE ela é escrita —
 * as views publicadas no banco `fiscal_api` (D-F15) — para decidir os fatos do ERP sobre a nota (efeito do cancelamento, plano,
 * dispensa, selo). Esta pasta é o ÚNICO lugar do setes-api que lê o `fiscal_api`, e só pela superfície `fiscal-api/reading`
 * (D-NE77 — cercas no núcleo e na suíte do setes-api): leitor que JÁ MAPEIA (D-NE66 (b)), escopado pela VIDA (D-F119), sem SQL
 * próprio e sem linha crua.
 *
 * Regras de quem consome (não da porta): quem DECIDE lê DEPOIS do `FOR UPDATE` da nota (o 1º comando da transação — D-F121,
 * PADROES §11 regra 12); a vida vem do `lockInvoice` (que exige 1 linha da view de vida — D-F126) ou da `vw_invoice_life` em lote.
 * Leitura sem trava (a porta não trava o `fiscal_api`: a serialização entre serviços é a trava da NOTA no ERP — D-F27).
 * Conhecimento negativo (D-F111): ANTES da virada o `fiscal_api` tem só a RÉPLICA do ERP — esta porta só entra na árvore viva na
 * JANELA, junto do congelamento da escrita do ERP (`f2a_fiscal_passivo`, D-F110).
 */

const DB_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/

/** Banco da voz (`FISCAL_DB_NAME`, padrão `fiscal_api` — D-F7). Nunca `setes_*` (PADROES §11 regra 1). */
export function fiscalDbName(env: NodeJS.ProcessEnv = process.env): string {
  const db = String(env.FISCAL_DB_NAME ?? 'fiscal_api').trim()
  if (!DB_NAME_RE.test(db) || db.startsWith('setes_')) throw new Error(`FISCAL_DB_NAME inválido: "${db}" (banco de serviço, nunca setes_* — D-F7)`)
  return db
}

/**
 * D-F130 (= Q-F138 (b), Valdo 2026-10-13 — gates da A3, F2A3-SOC-02/ADV-03): a voz ILEGÍVEL em EXECUÇÃO (GRANT revogado, view recriada sem
 * coluna, linha que o mapa da família recusa — D-F119/D-F136 —, banco fora) é UM fato tipado: 503 `FISCAL_VOICE_UNAVAILABLE` com o `ref`
 * do ALARME (tb_crashlytics — a causa vai para o log, nunca para o usuário). Quem DECIDE (cancelar, manter a nota, plano, efeito) falha
 * FECHADO com esse código; a LISTA de OS degrada (selo `unavailable`) — o selo é informativo. Contenção (1205/1213) NÃO é voz ilegível:
 * segue crua para o retry/409 de sempre. O boot continua não subindo sem as views (D-F113).
 */
/**
 * D-F151 (= Q-F156 (b), Valdo 2026-10-13 — gate socrático do delta da Rodada 4, F2AR4-SOC-05): de ONDE veio a ilegibilidade. `source` =
 * a FONTE falhou (banco fora, conexão perdida, GRANT revogado, view/coluna sumida — erro do driver/servidor): passageiro, "tente de novo".
 * `contract` = a fonte respondeu e o CONTRATO não fecha (o mapa da família recusou a linha — D-F119/D-F136/D-F154 —, argumento inválido,
 * resposta sem linhas): bug ou dado incoerente — tentar de novo não resolve, "acione o suporte". O app recebe o MESMO 503 e o MESMO
 * código (não ramifica); a mensagem e o alarme é que separam (a triagem fica honesta).
 */
export type VoiceFailureCause = 'source' | 'contract'

/** Códigos de rede/conexão do driver que não trazem `errno` do servidor. */
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENOTFOUND', 'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
])

/**
 * O POOL do mysql2 falha com um `Error` SEM `code` nem `errno` (`lib/base/pool.js`, mysql2 3.x) — só a mensagem o identifica; é a FONTE
 * (gate socrático da Rodada 5, R5-SOC-04: sem isto, um `queueLimit` no pool diria ao usuário "INCOERENTE — tentar de novo não resolve").
 * Conhecimento negativo: `POOL_CLOSED`/`POOL_ENQUEUELIMIT` são códigos do pacote `mysql`, não do mysql2 — nunca casariam.
 */
const POOL_MESSAGES: ReadonlySet<string> = new Set(['Pool is closed.', 'No connections available.', 'Queue limit reached.'])

/** Erro do DRIVER/SERVIDOR (fonte) × qualquer outro (contrato). */
export function voiceFailureCause(err: unknown): VoiceFailureCause {
  const e = err as { errno?: unknown; sqlState?: unknown; code?: unknown; fatal?: unknown } | null
  if (!e || typeof e !== 'object') return 'contract'
  if (typeof e.errno === 'number' || typeof e.sqlState === 'string' || e.fatal === true) return 'source'
  if (typeof e.code === 'string' && (e.code.startsWith('ER_') || CONNECTION_CODES.has(e.code))) return 'source'
  if (err instanceof Error && e.code === undefined && POOL_MESSAGES.has(err.message)) return 'source'
  return 'contract'
}

export class FiscalVoiceUnavailableError extends HttpError {
  constructor(public readonly causeMessage: string, ref: string, public readonly failureCause: VoiceFailureCause = 'source') {
    super(503, failureCause === 'contract'
      ? `A situação da nota no fisco veio INCOERENTE — nada foi alterado; tentar de novo não resolve: informe o código ${ref} ao suporte`
      : `A situação da nota no fisco está indisponível agora — nada foi alterado; tente de novo em instantes (se persistir, informe o código ${ref} ao suporte)`,
    undefined, ErrorCodes.FISCAL_VOICE_UNAVAILABLE)
    this.name = 'FiscalVoiceUnavailableError'
    this.ref = ref
  }
}

async function guarded<T>(what: string, institutionId: number, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    if (err instanceof FiscalVoiceUnavailableError || contentionToHttpError(err)) throw err
    const ref = newCrashRef()
    const message = err instanceof Error ? err.message : String(err)
    const cause = voiceFailureCause(err)
    // D-F151: o alarme leva o AUTOR da requisição (0 = fora de uma requisição — rotina, script) e a CAUSA na origem
    const userId = currentActor()?.userId ?? 0
    logger.error(`Voz do fisco ilegível (${what}; ${cause === 'source' ? 'fonte' : 'contrato'}) [ref ${ref}]`, { err, userId })
    void recordCrash({
      ref, code: ErrorCodes.FISCAL_VOICE_UNAVAILABLE, statusCode: 503,
      origen: `API fiscal-voice ${what} (${cause === 'source' ? 'fonte' : 'contrato'})`,
      institutionId, userId, message, stack: err instanceof Error ? err.stack : undefined,
    })
    throw new FiscalVoiceUnavailableError(message, ref, cause)
  }
}

/** As tentativas da NFS-e na VIDA [lifeEvent] de UMA nota (terminal da web), mapeadas pela família — em ordem de tentativa. */
export function readServiceVoiceOfLife(
  q: ReadQueryable, institutionId: number, invoiceId: number, lifeEvent: number,
): Promise<ServiceTransmissionView[]> {
  return guarded('voz da vida', institutionId, () =>
    readFamilyTransmissions(q, SERVICE_VOICE_READING, fiscalDbName(), invoiceRef(institutionId, invoiceId, WEB_TERMINAL), lifeEvent))
}

/**
 * As tentativas da NF-e (família `merchandise`) na VIDA [lifeEvent] de UMA nota — NFE.E1.P4.T1 (D-NE245: a família saiu da lista de
 * espera junto com o plano de cancelamento que a lê). Mesma porta, mesmo alarme (`guarded`), leitura NOMEADA.
 */
export function readMerchandiseVoiceOfLife(
  q: ReadQueryable, institutionId: number, invoiceId: number, lifeEvent: number,
): Promise<MerchandiseTransmissionView[]> {
  return guarded('voz da vida (NF-e)', institutionId, () =>
    readFamilyTransmissions(q, MERCHANDISE_VOICE_READING, fiscalDbName(), invoiceRef(institutionId, invoiceId, WEB_TERMINAL), lifeEvent))
}

/** Lote (selo da lista de OS): as tentativas da NFS-e de VÁRIAS notas, cada uma na vida PEDIDA (pares nota × vida — D-F119). */
export function readServiceVoicesOfLives(
  q: ReadQueryable, institutionId: number, lives: readonly InvoiceLifeRef[],
): Promise<ServiceTransmissionView[]> {
  return guarded('voz em lote', institutionId, () =>
    readFamilyTransmissionsMany(q, SERVICE_VOICE_READING, fiscalDbName(), { institutionId, terminal: WEB_TERMINAL }, lives))
}

/**
 * As leituras que ESTA porta lê — e por isso as que o boot confere (D-NE158: cada chamador passa o que confere; o núcleo 5.0.0 não tem
 * mais valor padrão). A NFS-e e, desde o NFE.E1.P4, a NF-e (o plano de cancelamento a lê). Família do catálogo que o ERP ainda não
 * lê fica FORA daqui e é dita no log pela lista de espera do plano de cancelamento (`FAMILIES_AWAITING_CANCEL_PLAN`, em
 * `@shared/invoice` — D-NE245; hoje vazia). Ordem de deploy: nfse-api E nfe-api (as views) antes do setes-api. Quem passar a ler outra
 * família a põe aqui
 * (cerca na suíte: catálogo = lidas ∪ em espera; e nesta porta todo leitor passa uma leitura NOMEADA, nunca o catálogo).
 */
export const READ_FAMILIES = Object.freeze([SERVICE_VOICE_READING, MERCHANDISE_VOICE_READING])

/**
 * D-F113/D-F127, restritas pela D-NE245: conferência do BOOT — a view de tentativas de cada família que o ERP LÊ (`READ_FAMILIES`)
 * responde ao SELECT publicado (com `authority_recorded` — nota (9)). Sem a view, a coluna ou o GRANT, o setes-api NÃO sobe (nunca 500
 * na 1ª leitura da lista de OS). Ordem de deploy: o serviço da família (nfse-api) ANTES do setes-api. Devolve o que CONFERIU — nunca o
 * catálogo inteiro (dizer "merchandise" sem ter conferido a view dela seria mentir no log).
 */
export async function assertFiscalVoiceReadable(q: ReadQueryable): Promise<string> {
  const db = fiscalDbName()
  await assertFamilyViewsReadable(q, db, READ_FAMILIES)
  return `${db} — conferida(s): ${READ_FAMILIES.map(r => r.branch).join(', ')}`
}

/* ─────────────── faixas inutilizadas que o fisco ACEITOU (setes-api:NFE.E1.P8 — D-NE300, D-NE301, D-NE304, D-NE309) ─────────────── */

/** O eixo de uma sequência de notas, como a peça do controle de sequência o tem (o modelo é conferido pelo leitor do núcleo). */
export interface VoidedRangesAxis {
  institutionId: number
  model: string
  serie: number
  environment: 'H' | 'P'
}

/**
 * As faixas inutilizadas que o fisco ACEITOU (102 ou 563) de UM eixo — a view `vw_invoice_number_voided` da nfe-api (`NFE-API#9`),
 * pelo leitor do núcleo 6.1.0 (`readVoidedRanges`, fiscal-api:FAMILIA.E5.P9). A faixa pedida sem resposta ou rejeitada NÃO chega aqui
 * (o filtro é da view — D-NE301). Fato da NOSSA numeração (D-NE161), fora de `READ_FAMILIES`. Mesma porta, mesmo alarme (`guarded`):
 * banco fiscal ilegível ou linha que o mapa estrito recusa = 503 `FISCAL_VOICE_UNAVAILABLE`.
 */
export function readVoidedRangesOfAxis(q: ReadQueryable, axis: VoidedRangesAxis): Promise<VoidedRange[]> {
  const scope = {
    institutionId: axis.institutionId, model: axis.model as WithdrawnRangeScope['model'], serie: axis.serie, environment: axis.environment,
  }
  return guarded('faixas inutilizadas aceitas', axis.institutionId, () => readVoidedRanges(q, fiscalDbName(), scope))
}

/**
 * Conferência do BOOT da leitura das faixas aceitas (`NFE-API#9`, S8 da ficha do NFE.E1.P8): sem a view, uma coluna ou o GRANT ao
 * `setes_api`, o setes-api NÃO sobe — nunca 503 na 1ª consulta da sequência. Ordem de implantação: a migration 003 da nfe-api e a
 * linha dela no `ops/grants.sql` ANTES do reinício do setes-api. Devolve o que conferiu, para o log.
 */
export async function assertVoidedRangesReadable(q: ReadQueryable): Promise<string> {
  const db = fiscalDbName()
  await assertVoidedRangesViewReadable(q, db)
  return `${db}.${VOIDED_RANGES_VIEW} — conferida`
}

/* ─────────── valores de IBS/CBS que o fisco calculou para a NFS-e (setes-api:IBS.E9.P2 — D-IB125, D-IB126, D-IB146) ─────────── */

/**
 * Conferência do BOOT da leitura dos valores do fisco (mudança 0b da ficha do IBS.E9.P2): a view `vw_invoice_service_transmission_ibscbs`
 * da nfse-api responde ao SELECT publicado pelo núcleo, com todas as colunas. Sem a view, uma coluna ou o GRANT de SELECT à conta do app
 * (bloco 2b do `ops/grants.sql` da nfse-api), o setes-api NÃO sobe — nunca 503 na 1ª conferência dos títulos (molde da D-F113). Os
 * valores do fisco NÃO são voz (não entram em `READ_FAMILIES`): são o fato da tentativa que a conferência lê. Devolve o que conferiu.
 */
export async function assertServiceAuthorityReadable(q: ReadQueryable): Promise<string> {
  const db = fiscalDbName()
  await assertServiceAuthorityIbscbsViewReadable(q, db)
  return `${db}.${SERVICE_AUTHORITY_IBSCBS_VIEW} — conferida`
}

/**
 * Os valores do fisco de UMA nota na VIDA [lifeEvent] (mudança 4 da ficha do IBS.E9.P2), pelo leitor do núcleo: de zero a n linhas, uma
 * por tentativa que os tem; lista vazia = sem linha (nunca zero — RF-NFS-11). Quem escolhe a da vigente é o seletor do núcleo
 * (`serviceAuthorityIbscbsOf`). Mesma porta, mesmo alarme (`guarded`): banco fiscal ilegível ou linha que o mapa estrito recusa = 503
 * `FISCAL_VOICE_UNAVAILABLE` — nunca "não conferido" calado.
 */
export function readServiceAuthorityOfLife(
  q: ReadQueryable, institutionId: number, invoiceId: number, lifeEvent: number,
): Promise<ServiceAuthorityIbscbs[]> {
  return guarded('valores do fisco da NFS-e', institutionId, () =>
    readServiceAuthorityIbscbs(q, fiscalDbName(), invoiceRef(institutionId, invoiceId, WEB_TERMINAL), lifeEvent))
}
