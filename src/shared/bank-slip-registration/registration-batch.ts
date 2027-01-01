import pool from '@shared/db/connection'
import logger from '@shared/logger/logger'
import { HttpError } from '@shared/errors/http-error'
import { contentionToHttpError } from '@shared/db/contention'
import { runWithOperationClock } from '@shared/time-zone'
import { BankHttpError, ChannelEnvironment, OpenedChannel, bankRateLimited } from '@shared/bank-channel'
import { registerBankSlip, isRuleRefusal, isAmbiguousBankOutcome } from './bank-slip-registration'
import { RegistrationRow, isLive, latestRegistration } from './registration.repository'
import {
  BatchUndone, RegisterStop, BATCH_BUDGET_MS, BATCH_STOPPED, BATCH_INTERNAL_ERROR, SLIP_NOT_ATTEMPTED_MSG, SLIP_REGISTRATION_FAILED_MSG,
  BANK_SLIP_REGISTRATION_UNCONFIRMED, BANK_SLIP_REGISTRATION_UNCONFIRMED_MSG,
} from './batch-lines'

export type BatchRegisterEntry = { slipId: number } & (BatchUndone | {
  outcome: 'registered'; attempt: number; requestCode: string; environment: ChannelEnvironment
})

export interface BatchRegisterReport {
  requested: number; registered: number; refused: number; retry: number; unconfirmed: number
  /** Por que o lote parou antes do fim. */
  stoppedBy: RegisterStop | null
  /** Só com `bank-rate-limit`: em quantos segundos dá para chamar de novo. */
  retryAfterSeconds: number | null
  results: BatchRegisterEntry[]
}

/** Chamadas ao banco que UM boleto pode pedir: a pergunta pelo `seuNumero`, quando a última tentativa a exige, e o registro. */
const CALLS_PER_SLIP = 2

/** A pergunta sobre uma tentativa feita no outro ambiente gasta o limite de lá. */
const CALLS_ON_PREVIOUS_ENVIRONMENT = 1

/** Não é falha do boleto: o banco não atenderia agora. Nada foi reservado nem enviado. */
class NoCallSlotError extends Error {
  constructor(public readonly retryAfterSeconds: number) { super('Sem vaga de chamada ao banco') }
}

interface Scope { schemaName: string; institutionId: number; userId: number }
interface Attempted { entry: BatchRegisterEntry; stop?: { by: RegisterStop; retryAfterSeconds: number | null } }

/**
 * Lote de REGISTRO no banco (COB.E7.P1.T3, PM-62): registra os boletos um a um, pelo `registerBankSlip` de sempre. Nenhuma
 * regra de registro mora aqui: só quando parar e como dizer o que houve com cada um (§6 e §7 da ficha).
 *
 * Nada é repetido sozinho: duas cobranças vivas do mesmo boleto é o pior desfecho daqui. O boleto que PODE ter ficado no
 * banco sai `unconfirmed`, com duas exceções em que a dúvida não é de registro: o que foi encerrado aqui durante o envio sai
 * recusado, com o texto dizendo se a cobrança continua lá, e o que já tem cancelamento pedido ao banco sai `retry`.
 */
export async function registerBankSlips(
  schemaName: string, institutionId: number, userId: number, slipIds: number[]
): Promise<BatchRegisterReport> {
  const scope: Scope = { schemaName, institutionId, userId }
  const ids = [...new Set(slipIds)]
  const deadline = Date.now() + BATCH_BUDGET_MS
  const results: BatchRegisterEntry[] = []
  let stop: Attempted['stop']
  for (const slipId of ids) {
    if (!stop && Date.now() >= deadline) stop = { by: 'time', retryAfterSeconds: null }
    if (stop) {
      results.push({ slipId, outcome: 'retry', code: BATCH_STOPPED, error: SLIP_NOT_ATTEMPTED_MSG[stop.by] })
      continue
    }
    // Q-TZ9: relógio por boleto — o lote que cruza a meia-noite não grava a data de ontem
    const attempted = await runWithOperationClock(new Date(), () => registerOneInBatch(slipId, scope))
    results.push(attempted.entry)
    stop = attempted.stop
  }
  const count = (outcome: BatchRegisterEntry['outcome']) => results.filter(r => r.outcome === outcome).length
  return {
    requested: ids.length, registered: count('registered'), refused: count('refused'), retry: count('retry'),
    unconfirmed: count('unconfirmed'), stoppedBy: stop?.by ?? null, retryAfterSeconds: stop?.retryAfterSeconds ?? null, results,
  }
}

/** UM boleto do lote. Nunca lança: o desfecho vira linha, e a falha que vale para todos vira motivo de parada. */
async function registerOneInBatch(slipId: number, scope: Scope): Promise<Attempted> {
  let talkedTo: 'current' | 'previous' | null = null
  const releases: (() => void)[] = []
  /** Guarda vagas até o boleto terminar; sem elas, devolve em quantos segundos abrem. */
  const reserve = (opened: OpenedChannel, calls: number): number | null => {
    const slots = opened.adapter.reserveCalls?.(opened.ctx, calls)
    if (slots && !slots.ok) return slots.retryAfterSeconds
    if (slots) releases.push(slots.release)
    return null
  }
  try {
    const { attempt, requestCode, environment } = await registerBankSlip(scope.schemaName, scope.institutionId, scope.userId, slipId, {
      onChannelOpen: opened => {
        const wait = reserve(opened, CALLS_PER_SLIP)
        if (wait !== null) throw new NoCallSlotError(wait)
      },
      onBankCall: (via, opened) => {
        // o limite cheio do outro ambiente é deste boleto só: a recusa que o banco daria, sem gastar a chamada
        if (via === 'previous' && reserve(opened, CALLS_ON_PREVIOUS_ENVIRONMENT) !== null) throw bankRateLimited()
        talkedTo = via
      },
    })
    return { entry: { slipId, outcome: 'registered', attempt, requestCode, environment } }
  } catch (err) {
    if (err instanceof NoCallSlotError) {
      return {
        entry: { slipId, outcome: 'retry', code: BATCH_STOPPED, error: SLIP_NOT_ATTEMPTED_MSG['bank-rate-limit'] },
        stop: { by: 'bank-rate-limit', retryAfterSeconds: err.retryAfterSeconds },
      }
    }
    return { entry: await entryFor(slipId, err, talkedTo !== null, scope), stop: stopFor(err, talkedTo) }
  } finally {
    for (const release of releases) release()
  }
}

/**
 * O lote só para pelo que o banco disse no canal de HOJE da conta: a pergunta sobre uma tentativa antiga, feita no outro
 * ambiente, não diz nada sobre os demais boletos.
 */
function stopFor(err: unknown, talkedTo: 'current' | 'previous' | null): Attempted['stop'] {
  if (talkedTo !== 'current' || !(err instanceof BankHttpError)) return undefined
  if (err.code === 'BANK_UNAVAILABLE') return { by: 'bank-unavailable', retryAfterSeconds: null }
  if (err.code === 'BANK_RATE_LIMITED') return { by: 'bank-rate-limit', retryAfterSeconds: 60 }   // o texto do banco: "em 1 minuto"
  if (err.code === 'BANK_AUTH_FAILED') return { by: 'bank-credential', retryAfterSeconds: null }
  return undefined
}

/** O desfecho de quem não voltou registrado, na ordem da §7 da ficha: vale a primeira regra que servir. */
async function entryFor(slipId: number, err: unknown, talkedToBank: boolean, scope: Scope): Promise<BatchRegisterEntry> {
  const code = err instanceof HttpError ? err.code : undefined
  // 1. o boleto não é mais de registrar, tenha ou não falado com o banco
  if (code === 'BANK_SLIP_NOT_OPEN' || code === 'BANK_SLIP_EFFECT_PENDING') return refused(slipId, err as HttpError)
  // 2. recusado antes de qualquer chamada: nada foi ao banco
  if (!talkedToBank && isRuleRefusal(err)) {
    return code === 'BANK_SLIP_REGISTRATION_IN_PROGRESS' ? unconfirmed(slipId, err) : refused(slipId, err as HttpError)
  }
  // 3. falou com o banco, ou falha técnica: quem diz o que ficou é a última tentativa gravada
  const technical = !(err instanceof HttpError) && !contentionToHttpError(err)
  if (technical) logger.error('Falha técnica no lote de registro de boletos', { institutionId: scope.institutionId, slipId, talkedToBank, err })
  const entry = await entryFromLastAttempt(slipId, err, scope)
  // estes dois não são erro do banco: dizem o que a própria linha já diz
  const expected = code === 'BANK_SLIP_ALREADY_REGISTERED' || code === 'BANK_SLIP_REGISTRATION_IN_PROGRESS'
  if (!technical && !expected && (entry.outcome === 'registered' || entry.outcome === 'unconfirmed')) {
    logger.warn('Lote de registro: a linha deste boleto não traz a causa do erro', {
      institutionId: scope.institutionId, slipId, outcome: entry.outcome, code, err: (err as Error).message,
    })
  }
  return entry
}

/** A regra 3 da §7: o que está gravado da última tentativa vale mais do que o erro que voltou. */
async function entryFromLastAttempt(slipId: number, err: unknown, scope: Scope): Promise<BatchRegisterEntry> {
  let latest: RegistrationRow | null
  try {
    latest = await latestRegistration(pool, scope.schemaName, scope.institutionId, slipId)
  } catch (readErr) {
    logger.error('Lote de registro: a leitura do desfecho falhou', { institutionId: scope.institutionId, slipId, err: readErr, cause: err })
    return unconfirmed(slipId, err)
  }
  if (latest && isLive(latest)) {
    if (!latest.requestCode) return unconfirmed(slipId, err)
    if (latest.lastKind === 'K') return retry(slipId, err)          // cancelamento já pedido: não é registro que valha
    return { slipId, outcome: 'registered', attempt: latest.attempt, requestCode: latest.requestCode, environment: latest.environment }
  }
  return isRuleRefusal(err) && !isAmbiguousBankOutcome(err) ? refused(slipId, err as HttpError) : retry(slipId, err)
}

function refused(slipId: number, err: HttpError): BatchRegisterEntry {
  return {
    slipId, outcome: 'refused', code: err.code ?? String(err.statusCode), error: err.message,
    ...(err.fields ? { fields: err.fields } : {}),
  }
}

/** Nada ficou no banco: o texto é o da falha quando ela é nossa conhecida; a do banco de dados só vai no log. */
function retry(slipId: number, err: unknown): BatchRegisterEntry {
  const known = contentionToHttpError(err) ?? (err instanceof HttpError ? err : null)
  return {
    slipId, outcome: 'retry', code: known?.code ?? BATCH_INTERNAL_ERROR, error: known?.message ?? SLIP_REGISTRATION_FAILED_MSG,
  }
}

function unconfirmed(slipId: number, err: unknown): BatchRegisterEntry {
  const inProgress = err instanceof HttpError && err.code === 'BANK_SLIP_REGISTRATION_IN_PROGRESS' ? err : null
  return {
    slipId, outcome: 'unconfirmed', code: inProgress?.code ?? BANK_SLIP_REGISTRATION_UNCONFIRMED,
    error: inProgress?.message ?? BANK_SLIP_REGISTRATION_UNCONFIRMED_MSG,
  }
}
