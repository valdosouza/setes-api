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
} from '@shared/invoice-sequence-control'
import { SequenceQueryDto } from './invoice-sequence-control.dto'
import { SequenceItem } from './invoice-sequence-control.interface'
import { listUnnumberedInvoiceIds } from './invoice-sequence-control.repository'

/** Quantas notas sem número a consulta confere ao abrir (S6 da ficha). */
export const SEQUENCE_SYNC_LIMIT = 200

/** A cópia de UMA nota, na transação dela (a nota travada é o 1º comando); deadlock reexecuta do zero. */
async function syncOne(s: string, institutionId: number, invoiceId: number): Promise<InvoiceSequenceSync> {
  return withDeadlockRetry('cópia do número fiscal (consulta da sequência)', { institutionId, orderId: invoiceId }, 3, async () => {
    const conn = await pool.getConnection()
    let broken = false
    try {
      await conn.beginTransaction()
      const out = await syncInvoiceSequence(conn, s, institutionId, invoiceId)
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
  for (const invoiceId of await listUnnumberedInvoiceIds(pool, s, institutionId, SEQUENCE_SYNC_LIMIT)) {
    let out: InvoiceSequenceSync
    try {
      out = await syncOne(s, institutionId, invoiceId)
    } catch (err) {
      if (err instanceof HttpError && err.code === 'INVOICE_NOT_FOUND') continue
      if (err instanceof HttpError && err.code === ErrorCodes.INVOICE_NUMBER_CONFLICT) {
        logger.error('Controle de sequência de notas: número em conflito na conferência da consulta', {
          schema: schemaName, institutionId, orderId: invoiceId, message: err.message,
        })
        continue
      }
      throw err
    }
    const p = out.pending
    // a lista vem da nota mais nova para a mais velha: o 1º pedido que usa o número fica
    if (p && p.model === axis.model && p.serie === axis.serie && p.environment === axis.environment && !pendingOrderOf.has(p.number)) {
      pendingOrderOf.set(p.number, invoiceId)
    }
  }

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
