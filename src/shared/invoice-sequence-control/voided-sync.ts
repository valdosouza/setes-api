import type { VoidedRange } from 'fiscal-api/reading'
import logger from '@shared/logger/logger'
import { readVoidedRangesOfAxis } from '@shared/fiscal-voice'
import {
  SEQUENCE_NUMBER_MAX, SequenceAxis, SequenceLine, SequenceSituation, recordSequenceLine, readSequence,
} from './invoice-sequence-control'

/**
 * A INUTILIZADA na tabela de controle de sequência de notas (setes-api:NFE.E1.P8 — D-NE300, D-NE301, D-NE304, D-NE305, D-NE309).
 *
 * Roda AO ABRIR A CONSULTA da sequência (D-NE309), para os números do intervalo consultado: lê pela porta `@shared/fiscal-voice` as
 * faixas que o fisco ACEITOU (102 ou 563 — a faixa pedida sem resposta ou rejeitada não chega na leitura: D-NE301, filtro da view
 * `vw_invoice_number_voided`, `NFE-API#9`) e grava uma linha `I` por número ainda sem linha — sem nota, vida, chave nem terminal
 * (D-NE300), pelo escritor ÚNICO (`recordSequenceLine`).
 *
 *  - Data (`dt_record`): a data da resposta que a leitura publica — a do 102; no 563 a leitura publica nula (`NFE-API#6`) e a linha
 *    nasce sem data (S2 da ficha).
 *  - Observação (`note`): o protocolo do fisco, como no ERP Desktop (D-NE305); faixa sem protocolo na leitura (563 em que o fisco não
 *    mandou): o id do pedido de inutilização (S3).
 *  - Número que JÁ tem linha `I`: nada muda (a cópia repetida só lê — SEQ-037). Linha `I` cuja faixa sumiu da leitura: fica (SEQ-040).
 *  - Número que já tem linha de NOTA (`A`, `C`, `D`): fica como está e vira CONFLITO, alarmado no log uma vez por número e devolvido a
 *    quem chama, sem derrubar a consulta (S4). No fisco as duas situações não convivem (241, 206, 662): se aparecer, é erro de cópia.
 *
 * Lê as linhas do intervalo UMA vez e só grava os números sem linha: a consulta repetida faz só leituras.
 */

/** Um número de faixa aceita que já tem linha de NOTA (S4). */
export interface VoidedConflict {
  number: number
  /** A situação achada na tabela (A, C ou D). */
  situation: SequenceSituation
  /** O id do pedido de inutilização (identidade da linha da view, não da faixa). */
  voidRequestId: number
}

export interface VoidedSync {
  /** Os números que ganharam linha `I` nesta chamada. */
  written: number[]
  conflicts: VoidedConflict[]
}

type Query = { query: (sql: string, params?: any[]) => Promise<any> }

/** A observação da linha inutilizada (D-NE305; S3 sem protocolo). A coluna tem 100 posições; o texto mais longo tem menos de 60. */
export function voidedNoteOf(range: Pick<VoidedRange, 'id' | 'protocol'>): string {
  return range.protocol ? `Protocolo Inutilização: ${range.protocol}` : `Inutilização sem protocolo — pedido ${range.id}`
}

/**
 * Copia as inutilizadas aceitas do eixo [axis] no intervalo [from, to] para a tabela, na conexão [conn] (a transação é de quem chama).
 * Banco fiscal ilegível = 503 `FISCAL_VOICE_UNAVAILABLE` (a porta), antes de qualquer escrita.
 */
export async function syncVoidedNumbers(
  conn: Query, s: string, axis: SequenceAxis, from: number, to: number,
): Promise<VoidedSync> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > SEQUENCE_NUMBER_MAX) {
    throw new Error(`syncVoidedNumbers: intervalo inválido (${from} a ${to})`)
  }
  const ranges = await readVoidedRangesOfAxis(conn, axis)
  // número → a faixa aceita que o cobre (faixas aceitas não se sobrepõem no fisco — 256; se vierem, vale a de número inicial menor)
  const rangeOf = new Map<number, VoidedRange>()
  for (const r of ranges) {
    for (let n = Math.max(from, r.numberFrom); n <= Math.min(to, r.numberTo); n++) if (!rangeOf.has(n)) rangeOf.set(n, r)
  }
  const out: VoidedSync = { written: [], conflicts: [] }
  if (rangeOf.size === 0) return out

  const current = new Map((await readSequence(conn, s, axis, from, to)).map(({ number, line }) => [number, line]))
  const conflict = (number: number, situation: SequenceSituation, r: VoidedRange) => {
    out.conflicts.push({ number, situation, voidRequestId: r.id })
    logger.error('Controle de sequência de notas: número de faixa inutilizada aceita já tem linha de nota (não é fato possível no fisco — erro de cópia)', {
      schema: s, institutionId: axis.institutionId, model: axis.model, serie: axis.serie, environment: axis.environment,
      number, situation, voidRequestId: r.id,
    })
  }
  for (const [number, r] of [...rangeOf].sort((a, b) => a[0] - b[0])) {
    const found = current.get(number)
    if (found?.situation === 'I') continue
    if (found) { conflict(number, found.situation, r); continue }
    const line: SequenceLine = {
      ...axis, number, situation: 'I', invoiceId: null, terminal: null, lifeEvent: null, accessKey: null,
      dtRecord: r.dhRecbto, note: voidedNoteOf(r),
    }
    const saved = await recordSequenceLine(conn, s, line)
    if (saved.situation === 'I') out.written.push(number)
    else conflict(number, saved.situation, r)                           // corrida: a nota gravou o número entre a leitura e o INSERT
  }
  return out
}
