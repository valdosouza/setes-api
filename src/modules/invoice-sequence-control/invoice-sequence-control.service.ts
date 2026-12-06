import type { PoolConnection } from 'mysql2/promise'
import pool from '@shared/db/connection'
import logger from '@shared/logger/logger'
import { assertSchema } from '@shared/db/schema'
import { withDeadlockRetry } from '@shared/db/deadlock-retry'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { InstitutionPayload } from '@shared/types/express'
import { institutionZoneFor, withZoneWall } from '@shared/time-zone'
import {
  SequenceAxis, InvoiceSequenceSync, recheckAuthorizedLines, syncInvoiceSequence, readSequence, situationNameOf,
  recordEndedLifeSequenceLine, EndedLifeSequenceLine, PendingNumber, syncVoidedNumbers, VoidedSync,
} from '@shared/invoice-sequence-control'
import { SequenceQueryDto } from './invoice-sequence-control.dto'
import { SequenceItem } from './invoice-sequence-control.interface'
import { listUnnumberedInvoiceIds, listCancelledUnnumberedInvoiceIds } from './invoice-sequence-control.repository'

/** Quantas notas sem número a consulta confere ao abrir (S6 da ficha do P6); o mesmo limite vale para as canceladas (S5 do P9). */
export const SEQUENCE_SYNC_LIMIT = 200

/** A cópia de UMA nota, na transação dela (a nota travada é o 1º comando); deadlock reexecuta do zero. */
async function copyOne<T>(
  s: string, institutionId: number, invoiceId: number, copy: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  return withDeadlockRetry('cópia do número fiscal (consulta da sequência)', { institutionId, orderId: invoiceId }, 3, async () => {
    const conn = await pool.getConnection()
    let broken = false
    try {
      await conn.beginTransaction()
      const out = await copy(conn)
      await conn.commit()
      return out
    } catch (err) {
      try { await conn.rollback() } catch { broken = true }
      throw err
    } finally {
      if (broken) conn.destroy()
      else conn.release()
    }
  })
}

/**
 * NFE.E1.P8 (D-NE309, S10 da ficha): a cópia das inutilizadas aceitas do eixo e do intervalo pedidos, numa transação curta PRÓPRIA —
 * o mesmo ciclo do `copyOne`, que pede o id de uma nota e não serve aqui. Deadlock reexecuta do zero.
 */
async function copyVoided(s: string, axis: SequenceAxis, from: number, to: number): Promise<VoidedSync> {
  return withDeadlockRetry('cópia das inutilizadas (consulta da sequência)', { institutionId: axis.institutionId, from, to }, 3, async () => {
    const conn = await pool.getConnection()
    let broken = false
    try {
      await conn.beginTransaction()
      const out = await syncVoidedNumbers(conn, s, axis, from, to)
      await conn.commit()
      return out
    } catch (err) {
      try { await conn.rollback() } catch { broken = true }
      throw err
    } finally {
      if (broken) conn.destroy()
      else conn.release()
    }
  })
}

/**
 * GET /api/invoice-sequence-control (NFE.E1.P6 — D-NE258, D-NE301, D-NE302). A sequência de notas de um eixo (modelo, série e
 * ambiente) num intervalo: um item por NÚMERO, com o que o fisco registrou — ou `missing` (faltando), que NÃO é gravado: é a ausência
 * da linha (RF-NFE-60).
 *
 * Antes de ler, CONFERE com o banco fiscal (D-NE302; o ERP só lê as leituras publicadas — D-F4):
 *  1. relê as linhas autorizadas do intervalo (a nota pode ter sido cancelada no fisco depois da cópia);
 *  2. copia as notas vivas ainda sem número, até 200, das mais novas para as mais velhas — uma transação por nota. A nota que usa um
 *     número sem registro do fisco (rejeitada, sem resposta) aparece como `pendingOrderId` do número que falta (S8).
 *  3. NFE.E1.P9.T3 (D-NE308): copia a vida que acabou das notas CANCELADAS só no ERP, sem número, com o pedido vivo e aberto — até
 *     200, das mais novas, uma transação por nota (`recordEndedLifeSequenceLine` com `onlyIfDeleted`: a nota refaturada entre a lista
 *     e a trava é pulada). O número recusado ou sem resposta dela sai `missing` com o pedido ao lado; o fato registrado (autorizada,
 *     denegada, cancelada no fisco) ganha a linha — também o da vida encerrada antes do passo (S6). O número que uma nota VIVA já
 *     mostra não é trocado.
 *  4. NFE.E1.P8 (D-NE309): copia as inutilizadas que o fisco ACEITOU do intervalo pedido — uma linha `I` por número ainda sem linha
 *     (`syncVoidedNumbers`), numa transação própria e DEPOIS das notas (S10: na disputa por um número, a nota ganha a linha e a faixa
 *     vira o alarme de conflito no log, sem derrubar a consulta).
 * É um GET que grava (S6 — custo aceito na ficha). Falha FECHADA: banco fiscal ilegível → 503 `FISCAL_VOICE_UNAVAILABLE`, e a lista
 * NÃO sai sem conferir (S12). Duas exceções por NOTA não derrubam a consulta: a nota que sumiu entre a lista e a trava (404) e a
 * nota cujo número já é de outro documento (409 `INVOICE_NUMBER_CONFLICT` — registrada no log como erro; a tela segue mostrando o
 * documento que a linha guarda).
 */
export async function fetchSequence(institution: InstitutionPayload, query: SequenceQueryDto): Promise<SequenceItem[]> {
  const { schemaName, institutionId } = institution
  const s = assertSchema(schemaName)
  const axis: SequenceAxis = { institutionId, model: query.model, serie: query.serie, environment: query.environment }

  await recheckAuthorizedLines(pool, s, axis, query.from, query.to)

  const pendingOrderOf = new Map<number, number>()
  // as listas vêm da nota mais nova para a mais velha, e as vivas antes das canceladas: o 1º pedido que usa o número fica
  const notePending = (p: PendingNumber | null, invoiceId: number) => {
    if (p && p.model === axis.model && p.serie === axis.serie && p.environment === axis.environment && !pendingOrderOf.has(p.number)) {
      pendingOrderOf.set(p.number, invoiceId)
    }
  }
  const conflictLogged = (err: unknown, invoiceId: number, which = ''): boolean => {
    if (!(err instanceof HttpError && err.code === ErrorCodes.INVOICE_NUMBER_CONFLICT)) return false
    logger.error(`Controle de sequência de notas: número em conflito na conferência da consulta${which}`, {
      schema: schemaName, institutionId, orderId: invoiceId, message: err.message,
    })
    return true
  }

  for (const invoiceId of await listUnnumberedInvoiceIds(pool, s, institutionId, SEQUENCE_SYNC_LIMIT)) {
    let out: InvoiceSequenceSync
    try {
      out = await copyOne(s, institutionId, invoiceId, conn => syncInvoiceSequence(conn, s, institutionId, invoiceId))
    } catch (err) {
      if (err instanceof HttpError && err.code === 'INVOICE_NOT_FOUND') continue
      if (conflictLogged(err, invoiceId)) continue
      throw err
    }
    notePending(out.pending, invoiceId)
  }

  // NFE.E1.P9.T3: as canceladas só no ERP com o pedido aberto (404 não acontece: a nota existe mesmo excluída)
  for (const invoiceId of await listCancelledUnnumberedInvoiceIds(pool, s, institutionId, SEQUENCE_SYNC_LIMIT)) {
    let out: EndedLifeSequenceLine
    try {
      out = await copyOne(s, institutionId, invoiceId,
        conn => recordEndedLifeSequenceLine(conn, s, institutionId, invoiceId, { onlyIfDeleted: true }))
    } catch (err) {
      if (conflictLogged(err, invoiceId, ' (nota cancelada)')) continue
      throw err
    }
    notePending(out.pending, invoiceId)
  }

  // NFE.E1.P8: as inutilizadas aceitas do intervalo (o conflito já foi alarmado no log pela cópia; a tela mostra a linha que existe)
  await copyVoided(s, axis, query.from, query.to)

  const zone = await institutionZoneFor(schemaName, institutionId)
  return (await readSequence(pool, s, axis, query.from, query.to)).map(({ number, line }): SequenceItem => {
    if (!line) {
      return {
        number, situation: 'missing', orderId: null, accessKey: null, dtRecord: null, note: null,
        pendingOrderId: pendingOrderOf.get(number) ?? null,
      }
    }
    return withZoneWall({
      number, situation: situationNameOf(line.situation), orderId: line.invoiceId, accessKey: line.accessKey,
      dtRecord: line.dtRecord, note: line.note, pendingOrderId: null,
    }, ['dtRecord'] as const, zone)
  })
}
