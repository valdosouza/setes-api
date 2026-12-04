import { fiscalStateOf } from 'fiscal-api/reading'
import type { MerchandiseTransmissionView } from 'fiscal-api/reading'
import { PoolConnection } from 'mysql2/promise'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { lockInvoice, isNumberedAtTransmission, setInvoiceNumberFromFisco, readInvoiceFiscal } from '@shared/invoice'
import { renumberInvoiceBills } from '@shared/bill-number'
import { numberOfAccessKey } from './access-key-number'
import {
  SEQUENCE_TABLE, SequenceAxis, SequenceLine, SequenceSituation, ConnectionSource,
  situationOf, recordSequenceLine,
} from './invoice-sequence-control'

/**
 * A CÓPIA do banco fiscal para a tabela de controle de sequência de notas (NFE.E1.P6 — D-NE259, D-NE301, D-NE302). O ERP web é
 * PASSIVO (D-F4): lê a voz do fisco pelas leituras publicadas (porta `@shared/fiscal-voice`, via `readInvoiceFiscal`) e copia o
 * que o fisco REGISTROU. Roda em duas horas (D-NE302): quando o app avisa, por nota (`syncInvoiceSequence`), e ao abrir a consulta
 * (`recheckAuthorizedLines` + `syncInvoiceSequence` nas notas ainda sem número).
 */

/**
 * A linha que a tentativa vigente sustenta — número pela chave (D-NE283), ambiente pela leitura publicada, data pela última voz
 * (`lastDh`, a hora do fato no fisco; sem ela, `lastEventAt`). Os instantes da leitura publicada são UTC — contrato do núcleo:
 * `TransmissionView`, "Instantes em UTC" (`fiscal-api/reading`); a consulta os converte para a hora do estabelecimento.
 */
function lineOf(
  institutionId: number, invoiceId: number, lifeEvent: number, cur: MerchandiseTransmissionView, situation: SequenceSituation,
  dated = true,
): SequenceLine {
  const { model, serie, number } = numberOfAccessKey(cur.accessKey)
  return {
    institutionId, model, serie, environment: cur.environment, number, situation,
    invoiceId, terminal: cur.terminal, lifeEvent, accessKey: cur.accessKey,
    dtRecord: dated ? cur.lastDh ?? cur.lastEventAt : null, note: null,
  }
}

/** O número que uma tentativa SEM registro do fisco está usando (S8 da ficha: sai na consulta como faltando, com o pedido ao lado). */
export interface PendingNumber {
  model: string
  serie: number
  environment: string
  number: number
}

export interface InvoiceSequenceSync {
  orderId: number
  /** O número da nota depois da cópia — nulo enquanto o fisco não registrou nada (ou em modelo que o ERP numera, o dele). */
  invoiceNumber: string | null
  /** A situação copiada — nula = nada a copiar (o fisco ainda não registrou, ou o modelo não é numerado na transmissão). */
  situation: SequenceSituation | null
  /** Quantos títulos trocaram de `pedido/pedido-parcela` para `pedido/nota-parcela` nesta chamada. */
  billsRenumbered: number
  /** Sem situação e com tentativa: o número que ela usa (não grava linha — D-NE301). */
  pending: PendingNumber | null
}

/**
 * Cópia POR NOTA, dentro da transação de quem chama. Ordem:
 *  1. `lockInvoice` — o 1º comando da transação (D-F121); dá a VIDA vigente. Nota inexistente → 404;
 *  2. só para modelo numerado na transmissão (o 55): os demais devolvem "nada a copiar";
 *  3. a voz da NF-e na vida (`readInvoiceFiscal` com o ramo de mercadoria) e a VIGENTE dela (`currentOf` do núcleo);
 *  4. `situationOf` do estado do núcleo. Sem situação: nada é gravado (D-NE301) e devolve o número que a tentativa usa (S8);
 *  5. com situação: grava a linha (escritor único), leva o número à nota e troca os títulos (D-NE303) — em toda situação que o
 *     fisco registrou (S11: autorizada, cancelada, denegada).
 * Falha FECHADA: voz ilegível → 503 `FISCAL_VOICE_UNAVAILABLE` (da porta); a linha do número já pertencer a OUTRO documento, ou a
 * nota já ter outro número na mesma vida → 409 `INVOICE_NUMBER_CONFLICT`. Quem chama desfaz a transação.
 */
export async function syncInvoiceSequence(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number,
): Promise<InvoiceSequenceSync> {
  const invoice = await lockInvoice(conn, s, institutionId, invoiceId)
  const nothing: InvoiceSequenceSync = {
    orderId: invoiceId, invoiceNumber: invoice.number, situation: null, billsRenumbered: 0, pending: null,
  }
  if (invoice.model == null || !isNumberedAtTransmission(invoice.model) || invoice.lifeEvent == null) return nothing
  const reading = await readInvoiceFiscal(conn, institutionId, invoiceId, invoice.lifeEvent, { merchandise: true })
  const cur = reading.merchandiseCurrent ?? null
  if (!cur) return nothing
  const state = fiscalStateOf(cur)
  const situation = situationOf(state)
  if (!situation) {
    const used = numberOfAccessKey(cur.accessKey)
    return { ...nothing, pending: { model: used.model, serie: used.serie, environment: cur.environment, number: used.number } }
  }
  // gate adversarial ADV-04: com o pedido de cancelamento em voo a última voz é a do PEDIDO, não a da autorização — a linha
  // `A` nasce sem data (a leitura publicada só traz a última voz) em vez de nascer com a data errada
  const line = lineOf(institutionId, invoiceId, invoice.lifeEvent, cur, situation, state !== 'cancel_in_flight')
  if (line.model !== invoice.model) {
    throw new Error(`nota ${invoiceId}: o modelo da chave (${line.model}) não é o da nota (${invoice.model}) — linha da voz incoerente`)
  }
  const stored = await recordSequenceLine(conn, s, line)
  if (stored.invoiceId !== line.invoiceId || stored.lifeEvent !== line.lifeEvent || stored.accessKey !== line.accessKey) {
    throw new HttpError(409,
      `O número ${line.number} (série ${line.serie}) já está na sequência de notas para outro documento (pedido ${stored.invoiceId ?? '—'}) — nada foi alterado`,
      undefined, ErrorCodes.INVOICE_NUMBER_CONFLICT)
  }
  const invoiceNumber = String(line.number)                 // S9: sem zeros à esquerda, como os outros modelos da web
  await setInvoiceNumberFromFisco(conn, s, institutionId, invoiceId, invoiceNumber)
  const billsRenumbered = await renumberInvoiceBills(conn, s, institutionId, invoiceId, invoiceNumber)
  return { orderId: invoiceId, invoiceNumber, situation: stored.situation, billsRenumbered, pending: null }
}

/**
 * RELEITURA das linhas AUTORIZADAS de um intervalo (D-NE302 — ao abrir a consulta): a nota pode ter sido cancelada no fisco depois
 * da cópia. Para cada linha `A`, a voz é lida pela VIDA GRAVADA NA LINHA (`life_event` — a nota pode já ter sido refaturada em outra
 * vida), SEM transação e sem trava: na imensa maioria das vezes a nota segue autorizada e nada há a gravar (gate adversarial do
 * passo, ADV-05: uma transação por linha autorizada a cada consulta não se paga). Só quando o fisco registrou o cancelamento abre
 * uma transação curta, trava a LINHA (`FOR UPDATE`, 1º comando — S14: a linha, não a nota), confere que ela ainda é a mesma e faz a
 * passagem `A` → `C` pelo escritor único. O cancelamento registrado é fato do fisco e não se desfaz: ler antes da trava não o perde.
 * Só copia um fato do fisco para a linha: NÃO toca a nota nem os títulos.
 * Devolve quantas linhas passaram a canceladas. Voz ilegível → 503 (da porta), e a consulta não responde (S12).
 */
export async function recheckAuthorizedLines(
  pool: ConnectionSource & { query: (sql: string, params?: any[]) => Promise<any> },
  s: string, axis: SequenceAxis, from: number, to: number,
): Promise<number> {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(`schema inválido: ${s}`)
  const table = `\`${s}\`.${SEQUENCE_TABLE}`
  const key = [axis.institutionId, axis.model, axis.serie, axis.environment]
  const [listed] = await pool.query(
    `SELECT number, tb_invoice_id AS invoiceId, life_event AS lifeEvent FROM ${table}
      WHERE tb_institution_id = ? AND model = ? AND serie = ? AND environment = ? AND number BETWEEN ? AND ?
        AND situation = 'A' AND deleted = 'N' ORDER BY number`, [...key, from, to])
  let changed = 0
  for (const r of listed as any[]) {
    if (r.invoiceId == null || r.lifeEvent == null) continue
    const number = Number(r.number)
    const invoiceId = Number(r.invoiceId)
    const lifeEvent = Number(r.lifeEvent)
    const reading = await readInvoiceFiscal(pool as any, axis.institutionId, invoiceId, lifeEvent, { merchandise: true })
    const cur = reading.merchandiseCurrent ?? null
    if (!cur || situationOf(fiscalStateOf(cur)) !== 'C') continue
    const line = lineOf(axis.institutionId, invoiceId, lifeEvent, cur, 'C')
    // o documento cancelado tem de ser o DESTA linha (mesmo eixo e número) — senão a voz não é dela e nada muda
    if (line.model !== axis.model || line.serie !== axis.serie || line.environment !== axis.environment || line.number !== number) continue
    const conn = await pool.getConnection()
    let broken = false
    try {
      await conn.beginTransaction()
      const [rows] = await conn.query(
        `SELECT situation, tb_invoice_id AS invoiceId, life_event AS lifeEvent FROM ${table}
          WHERE tb_institution_id = ? AND model = ? AND serie = ? AND environment = ? AND number = ? AND deleted = 'N' FOR UPDATE`,
        [...key, number])
      const row = (rows as any[])[0]
      // outra cópia já mudou a linha entre a lista e a trava: nada a fazer
      if (row && String(row.situation) === 'A' && Number(row.invoiceId) === invoiceId && Number(row.lifeEvent) === lifeEvent) {
        const stored = await recordSequenceLine(conn, s, line)
        if (stored.situation === 'C') changed++
      }
      await conn.commit()
    } catch (err) {
      try { await conn.rollback() } catch { broken = true }
      throw err
    } finally {
      if (broken) conn.destroy()
      else conn.release()
    }
  }
  return changed
}
