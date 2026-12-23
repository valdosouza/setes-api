/**
 * Linhas da VIEW de tentativas da NFS-e (`fiscal_api.vw_invoice_service_transmission`) como o banco as devolve — colunas com os
 * aliases do SELECT publicado, `authority_recorded` 'S'/'N', instantes 'YYYY-MM-DD HH:MM:SS' UTC — e a MESMA linha passada pelo mapa
 * REAL da família (`mapTransmissionView` do núcleo). F2a, etapa A3 — nota (5): a suíte precisa de linha real, porque a falha FECHADA
 * dos predicados esconde erro de projeção (um campo faltando vira "não provado" calado).
 */
import { mapTransmissionView, mapMerchandiseTransmissionView } from 'fiscal-api/reading'
import type { ServiceTransmissionView, MerchandiseTransmissionView } from 'fiscal-api/reading'

export const TEST_KEY = '41069022123456780001990000000000123202610100000123'

export interface RawServiceRow {
  institutionId: number; invoiceId: number; terminal: number; attempt: number; lifeEvent: number
  environment: 'H' | 'P'; accessKey: string | null; authorityRecorded: 'S' | 'N'
  lastQueriedAt: string | null; createdAt: string | null; lastEvent: number | null; lastKind: string | null
  lastCode: string | null; lastMessage: string | null; lastSource: 'P' | 'Q' | null; lastDh: string | null; lastEventAt: string | null
  serie: string | null; dpsNumber: number | null; dpsId: string | null; nfseNumber: string | null; dhProc: string | null
  nfseNotGeneratedAt: string | null
}

/** Linha CRUA (como o driver devolve). Padrão: NFS-e AUTORIZADA em produção, tentativa 1 da vida 1 da nota 7400. */
export function rawServiceRow(over: Partial<RawServiceRow> = {}): RawServiceRow {
  return {
    institutionId: 1, invoiceId: 7400, terminal: 0, attempt: 1, lifeEvent: 1,
    environment: 'P', accessKey: TEST_KEY, authorityRecorded: 'S',
    lastQueriedAt: null, createdAt: '2026-10-10 12:00:00', lastEvent: 1, lastKind: 'A',
    lastCode: null, lastMessage: null, lastSource: 'P', lastDh: '2026-10-10 12:00:05', lastEventAt: '2026-10-10 12:00:05',
    serie: '1', dpsNumber: 10, dpsId: 'DPS410690221234567800019900001000000000000010', nfseNumber: '710', dhProc: '2026-10-10 12:00:05',
    nfseNotGeneratedAt: null,
    ...over,
  }
}

/** A mesma linha MAPEADA pela família (o que a porta `@shared/fiscal-voice` entrega). */
export function serviceView(over: Partial<RawServiceRow> = {}): ServiceTransmissionView {
  return mapTransmissionView(rawServiceRow(over))
}

/** Linha CRUA da view de tentativas da NF-e (`fiscal_api.vw_invoice_merchandise_transmission`) — a chave é NOSSA desde a reserva. */
export type RawMerchandiseRow = Omit<RawServiceRow, 'serie' | 'dpsNumber' | 'dpsId' | 'nfseNumber' | 'dhProc' | 'nfseNotGeneratedAt'>
  & { dhEmission: string | null }

/** Padrão: NF-e AUTORIZADA em produção, tentativa 1 da vida 1 da nota 7400. */
export function rawMerchandiseRow(over: Partial<RawMerchandiseRow> = {}): RawMerchandiseRow {
  return {
    institutionId: 1, invoiceId: 7400, terminal: 0, attempt: 1, lifeEvent: 1,
    environment: 'P', accessKey: '41261112345678000199550010000000011000000015', authorityRecorded: 'S',
    lastQueriedAt: null, createdAt: '2026-11-24 12:00:00', lastEvent: 1, lastKind: 'A',
    lastCode: '100', lastMessage: null, lastSource: 'P', lastDh: '2026-11-24 12:00:05', lastEventAt: '2026-11-24 12:00:05',
    dhEmission: '2026-11-24 12:00:00',
    ...over,
  }
}

/** A mesma linha MAPEADA pela família (o que a porta entrega). */
export function merchandiseView(over: Partial<RawMerchandiseRow> = {}): MerchandiseTransmissionView {
  return mapMerchandiseTransmissionView(rawMerchandiseRow(over))
}

/** Tentativa SEM registro (sem chave — em voo, R ou F). */
export function unrecorded(over: Partial<RawServiceRow> = {}): ServiceTransmissionView {
  return serviceView({ accessKey: null, authorityRecorded: 'N', nfseNumber: null, dhProc: null, ...over })
}

/**
 * Linha CRUA da view dos valores de IBS/CBS que o fisco calculou (`fiscal_api.vw_invoice_service_transmission_ibscbs`, da nfse-api) como
 * o banco a devolve pelo SELECT publicado do núcleo: os aliases do SELECT e os três valores em TEXTO (`CAST … AS CHAR`). setes-api:IBS.E9.P2
 * (mudança 4). Padrão: a tentativa 1 da vida 1 da nota 7400, com `vTotNF` 100,00, `vIBSTot` 0,10 e `vCBS` 0,90 (o 2026 de teste).
 */
export interface RawServiceAuthorityRow {
  institutionId: number; invoiceId: number; terminal: number; attempt: number; lifeEvent: number
  totalInvoiceValue: string; ibsTotalValue: string; cbsValue: string
}

export function rawServiceAuthorityRow(over: Partial<RawServiceAuthorityRow> = {}): RawServiceAuthorityRow {
  return {
    institutionId: 1, invoiceId: 7400, terminal: 0, attempt: 1, lifeEvent: 1,
    totalInvoiceValue: '100.00', ibsTotalValue: '0.10', cbsValue: '0.90',
    ...over,
  }
}
