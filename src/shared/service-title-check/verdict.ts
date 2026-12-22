/**
 * Veredito PURO da conferência dos títulos da NFS-e com os valores do fisco (setes-api:IBS.E9.P2; D-IB12, D-IB148, D-IB151 a
 * D-IB154). Ficha: `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`.
 *
 * - Sem banco, sem I/O, sem relógio. Quem chama resolve: os valores do fisco da tentativa vigente (leitor e seletor do núcleo),
 *   o valor LÍQUIDO que o ERP calculou para a DPS (serviço − descontos − retenções, RF-PRC-09, D-IB153), a soma dos complementos
 *   já gerados (D-IB150) e se o Simples no DAS vale na data da nota (A-8).
 * - Dinheiro em TEXTO decimal canônico (até 15 dígitos inteiros, sem zero à esquerda, ponto, 2 casas — o mapa do núcleo, §15.2)
 *   e conta em centavos `bigint`: nunca `number` (fato V3: `DECIMAL(17,2)` não cabe em número sem perda). Texto fora do formato
 *   falha alto.
 * - Tolerância de R$ 0,01 (D-IB12), dos dois lados.
 */

export type ServiceTitleCheckVerdict =
  /** A diferença cabe na tolerância. */
  | 'confere'
  /** Rede de segurança (D-IB154): a diferença é o IBS/CBS e o Simples no DAS vale na data. */
  | 'explicada-das'
  /** O fisco cobrou mais que o ERP: pendência; ciência ou complemento por ato (D-IB148). */
  | 'diverge-maior'
  /** O fisco cobrou menos: pendência sem ato, fecha com cancelamento ou refaturamento (D-IB148). */
  | 'diverge-menor'
  /** Sem os valores do fisco: só informação, nunca "confere" (D-IB152). */
  | 'nao-conferido'

/** Os valores do fisco da tentativa vigente, como o leitor do núcleo os entrega (texto decimal). */
export interface ServiceAuthorityValues {
  totalInvoiceValue: string
  ibsTotalValue: string
  cbsValue: string
}

export interface ServiceTitleCheckInput {
  /** `null` = sem linha na view, ou nota sem autorização (seletor `serviceAuthorityIbscbsOf`). */
  authority: ServiceAuthorityValues | null
  /** O líquido que o ERP calculou para a DPS (D-IB153). */
  erpNetValue: string
  /** A soma dos complementos já gerados para a nota (D-IB150); `'0.00'` quando não há. */
  complementsValue: string
  /** O Simples com IBS/CBS no DAS vale na data da nota (A-8). */
  simplesDasActive: boolean
}

export interface ServiceTitleCheckResult {
  verdict: ServiceTitleCheckVerdict
  /** `vTotNF − (líquido do ERP + complementos)`, em texto com sinal; `null` sem os valores do fisco. */
  difference: string | null
}

export class ServiceTitleCheckError extends Error {
  constructor(readonly field: string, readonly value: unknown) {
    super(`valor fora do formato decimal canônico em ${field}: ${JSON.stringify(value)}`)
    this.name = 'ServiceTitleCheckError'
  }
}

const CANONICAL = /^(0|[1-9]\d{0,14})\.(\d{2})$/
const TOLERANCE_CENTS = 1n

/** "1234.56" → 123456n; qualquer outra forma (sinal, vírgula, zero à esquerda, 1 ou 3 casas, número) falha alto. */
export function centsOfCanonical(field: string, value: unknown): bigint {
  const match = typeof value === 'string' ? CANONICAL.exec(value) : null
  if (!match) throw new ServiceTitleCheckError(field, value)
  return BigInt(match[1]) * 100n + BigInt(match[2])
}

/** 123456n → "1234.56"; -5n → "-0.05". */
export function textOfCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : ''
  const abs = cents < 0n ? -cents : cents
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`
}

function abs(v: bigint): bigint {
  return v < 0n ? -v : v
}

export function serviceTitleCheckVerdict(input: ServiceTitleCheckInput): ServiceTitleCheckResult {
  const erpNet = centsOfCanonical('erpNetValue', input.erpNetValue)
  const complements = centsOfCanonical('complementsValue', input.complementsValue)
  if (input.authority === null) return { verdict: 'nao-conferido', difference: null }
  const total = centsOfCanonical('authority.totalInvoiceValue', input.authority.totalInvoiceValue)
  const ibs = centsOfCanonical('authority.ibsTotalValue', input.authority.ibsTotalValue)
  const cbs = centsOfCanonical('authority.cbsValue', input.authority.cbsValue)

  const difference = total - (erpNet + complements)
  const text = textOfCents(difference)
  if (abs(difference) <= TOLERANCE_CENTS) return { verdict: 'confere', difference: text }
  if (difference < 0n) return { verdict: 'diverge-menor', difference: text }
  if (input.simplesDasActive && abs(difference - (ibs + cbs)) <= TOLERANCE_CENTS) {
    return { verdict: 'explicada-das', difference: text }
  }
  return { verdict: 'diverge-maior', difference: text }
}
