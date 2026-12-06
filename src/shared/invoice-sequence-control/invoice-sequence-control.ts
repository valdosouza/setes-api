import type { FiscalState } from 'fiscal-api/reading'

/**
 * CONTROLE DE SEQUÊNCIA DE NOTAS (`tb_invoice_sequence_control`, migration 088 — NFE.E1.P6; D-NE250, D-NE258, D-NE259, D-NE300 a
 * D-NE303). Modelo da `TB_CTRL_NF` do ERP Desktop: uma linha por número (estabelecimento, modelo, série, ambiente e número), com a
 * situação que o FISCO registrou. O ERP web COPIA do banco fiscal, só pelas leituras publicadas (porta `@shared/fiscal-voice` —
 * D-F4: nunca chama a API fiscal nem o fisco).
 *
 * D-NE301: nenhuma linha nasce sem o ok do fisco — não existe "pendente" nem "faltando" gravado. A única passagem de situação é
 * autorizada → cancelada (RF-NFE-57).
 */

/** As situações gravadas (S3 da ficha): A autorizada · C cancelada · D denegada · I inutilizada (o I só é gravado pelo NFE.E1.P8). */
export const SEQUENCE_SITUATIONS = Object.freeze(['A', 'C', 'D', 'I'] as const)
export type SequenceSituation = (typeof SEQUENCE_SITUATIONS)[number]

/** Os modelos e os ambientes do domínio da tabela (hoje só o 55 é gravado). */
export const SEQUENCE_MODELS = Object.freeze(['55', '65'] as const)
export const SEQUENCE_ENVIRONMENTS = Object.freeze(['H', 'P'] as const)
export type SequenceEnvironment = (typeof SEQUENCE_ENVIRONMENTS)[number]

export const SEQUENCE_SERIE_MAX = 999
export const SEQUENCE_NUMBER_MAX = 999_999_999

export const SEQUENCE_TABLE = 'tb_invoice_sequence_control'

/** Os CHECK da 088, pelo NOME — o boot confere cada um em cada schema vivo (`assertInvoiceSequenceControlChecks`). */
export const SEQUENCE_CHECKS = Object.freeze([
  'ck_invoice_sequence_control_model',
  'ck_invoice_sequence_control_serie',
  'ck_invoice_sequence_control_environment',
  'ck_invoice_sequence_control_number',
  'ck_invoice_sequence_control_situation',
  'ck_invoice_sequence_control_void_invoice',
] as const)

/**
 * Do ESTADO do núcleo (`fiscalStateOf` da vigente da vida) para a letra da tabela — ou `null` = o fisco ainda não registrou nada que
 * vire linha. Nunca compara a letra crua da voz (cerca (d) da F2a).
 *  - `authorized` → A. Inclui o pedido de cancelamento que o fisco REJEITOU (a nfe-api grava a voz "não vigora" e o estado volta a
 *    ser autorizada — RF-NFE-80: só 135 e 155 provam o cancelamento);
 *  - `cancel_in_flight` → A: pedido de cancelamento sem resposta; a nota segue autorizada até o fisco registrar o evento;
 *  - `cancelled` → C; `denied` → D (o número queimou — RF-NFE-82);
 *  - `none`, `in_flight`, `processing`, `rejected`, `failed` → sem linha: rejeição não grava no fisco (RF-NFE-74) e sem resposta
 *    não é rejeição nem autorização (RF-NFE-78).
 * `switch` EXAUSTIVO: estado novo no núcleo não compila aqui até alguém decidir.
 */
export function situationOf(state: FiscalState): SequenceSituation | null {
  switch (state) {
    case 'authorized':
    case 'cancel_in_flight':
      return 'A'
    case 'cancelled':
      return 'C'
    case 'denied':
      return 'D'
    case 'none':
    case 'in_flight':
    case 'processing':
    case 'rejected':
    case 'failed':
      return null
    default: {
      const unknown: never = state
      throw new Error(`situationOf: estado fiscal desconhecido (${String(unknown)})`)
    }
  }
}

/* ───────────────────────────── a linha, o escritor único e as leituras ───────────────────────────── */

/**
 * O NOME da situação para fora da API (a rota da cópia por nota e a consulta falam a mesma língua): a letra é do banco.
 * `missing` (faltando) não é situação gravada — é a ausência da linha (RF-NFE-60) e só existe na consulta.
 */
export const SEQUENCE_SITUATION_NAMES = Object.freeze({ A: 'authorized', C: 'cancelled', D: 'denied', I: 'voided' } as const)
export type SequenceSituationName = (typeof SEQUENCE_SITUATION_NAMES)[SequenceSituation]
export function situationNameOf(situation: SequenceSituation): SequenceSituationName {
  return SEQUENCE_SITUATION_NAMES[situation]
}

/** O EIXO de uma sequência: estabelecimento, modelo, série e ambiente (homologação e produção são sequências separadas). */
export interface SequenceAxis {
  institutionId: number
  model: string
  serie: number
  environment: SequenceEnvironment
}

/** Uma linha da tabela: o número e o que o fisco registrou para ele. */
export interface SequenceLine extends SequenceAxis {
  number: number
  situation: SequenceSituation
  /** A nota dona do número — nula só na inutilizada (NFE.E1.P8). */
  invoiceId: number | null
  terminal: number | null
  /** A VIDA da nota a que o número pertence (o id da nota é reusado no refaturamento; a vida não). */
  lifeEvent: number | null
  accessKey: string | null
  /** Instante (UTC, 'YYYY-MM-DD HH:MM:SS') da voz do fisco que sustenta a situação. */
  dtRecord: string | null
  note: string | null
}

type Query = { query: (sql: string, params?: any[]) => Promise<any> }
type Tx = Query & { beginTransaction(): Promise<void>; commit(): Promise<void>; rollback(): Promise<void>; release(): void; destroy(): void }
/** O que a releitura precisa do pool: uma conexão por linha (transação curta). */
export type ConnectionSource = { getConnection(): Promise<Tx> }

const SCHEMA = /^[A-Za-z0-9_]+$/
function tableOf(s: string): string {
  if (!SCHEMA.test(s)) throw new Error(`schema inválido: ${s}`)
  return `\`${s}\`.${SEQUENCE_TABLE}`
}

const LINE_COLUMNS = `tb_institution_id AS institutionId, model, serie, environment, number, situation,
            tb_invoice_id AS invoiceId, terminal, life_event AS lifeEvent, access_key AS accessKey,
            DATE_FORMAT(dt_record, '%Y-%m-%d %H:%i:%s') AS dtRecord, note`

function mapLine(r: any): SequenceLine {
  const situation = String(r.situation)
  if (!(SEQUENCE_SITUATIONS as readonly string[]).includes(situation)) {
    throw new Error(`${SEQUENCE_TABLE}: situação fora do domínio (${JSON.stringify(r.situation)}) no número ${r.number}`)
  }
  return {
    institutionId: Number(r.institutionId), model: String(r.model), serie: Number(r.serie),
    environment: String(r.environment) as SequenceEnvironment, number: Number(r.number), situation: situation as SequenceSituation,
    invoiceId: r.invoiceId == null ? null : Number(r.invoiceId), terminal: r.terminal == null ? null : Number(r.terminal),
    lifeEvent: r.lifeEvent == null ? null : Number(r.lifeEvent), accessKey: r.accessKey == null ? null : String(r.accessKey),
    dtRecord: r.dtRecord ?? null, note: r.note ?? null,
  }
}

function assertLineDomain(line: SequenceLine): void {
  const bad = (what: string) => new Error(`${SEQUENCE_TABLE}: ${what} fora do domínio (nota ${line.invoiceId ?? '—'}, número ${line.number})`)
  if (!(SEQUENCE_MODELS as readonly string[]).includes(line.model)) throw bad(`modelo "${line.model}"`)
  if (!Number.isInteger(line.serie) || line.serie < 0 || line.serie > SEQUENCE_SERIE_MAX) throw bad(`série ${line.serie}`)
  if (!(SEQUENCE_ENVIRONMENTS as readonly string[]).includes(line.environment)) throw bad(`ambiente "${line.environment}"`)
  if (!Number.isInteger(line.number) || line.number < 1 || line.number > SEQUENCE_NUMBER_MAX) throw bad(`número ${line.number}`)
  if (!(SEQUENCE_SITUATIONS as readonly string[]).includes(line.situation)) throw bad(`situação "${line.situation}"`)
}

/**
 * O ÚNICO escritor da tabela. Um `INSERT … ON DUPLICATE KEY UPDATE` (a chave é o número: a cópia repetida não duplica — por
 * construção) com a GUARDA da situação: a linha só muda de `A` para `C` (RF-NFE-57); `C`, `D` e `I` nunca mudam e `A` não volta.
 * Nota, vida e chave só são gravadas na CRIAÇÃO da linha (nunca regravadas); a data (`dt_record`) é gravada na criação e na
 * passagem `A` → `C`. A passagem exige a MESMA chave de acesso: o cancelamento é do mesmo documento que foi autorizado.
 * A linha nunca é excluída (`deleted` nasce 'N' e nenhum código o muda): a releitura daqui é pela chave primária, sem filtro.
 *
 * Grava a situação de NOTA (A, C, D: com nota e vida) e, desde o NFE.E1.P8 (D-NE300, D-NE301), a INUTILIZADA (`I`: sem nota, vida,
 * chave nem terminal — o CHECK `ck_invoice_sequence_control_void_invoice` da 088 exige `I` = sem nota). A guarda é a mesma: a linha
 * `I` repetida não muda nada, e a `I` nunca troca uma linha de nota que já existe (nem a nota troca uma `I` — rejeição 206 no fisco).
 * Devolve a linha COMO FICOU no banco (quem chama confere se é a dele).
 * A releitura é TRAVANTE (`FOR UPDATE`): lê a versão confirmada de agora, não o retrato da transação — sem isso, uma linha que outra
 * transação acabou de confirmar (o upsert daqui vira nada a fazer) seria devolvida na versão velha (gate adversarial, ADV-06).
 *
 * ⚠️ A ordem das atribuições no UPDATE importa: o MariaDB avalia da esquerda para a direita e cada atribuição já enxerga as
 * anteriores — `situation` é a ÚLTIMA, para as outras decidirem pela situação ANTIGA.
 */
export async function recordSequenceLine(conn: Query, s: string, line: SequenceLine): Promise<SequenceLine> {
  assertLineDomain(line)
  const voided = line.situation === 'I'
  if (voided) {
    if (line.invoiceId != null || line.lifeEvent != null || line.accessKey != null || line.terminal != null) {
      throw new Error(`${SEQUENCE_TABLE}: a inutilizada não tem nota, vida, chave nem terminal (número ${line.number})`)
    }
  } else if (line.invoiceId == null || line.lifeEvent == null) {
    throw new Error(`${SEQUENCE_TABLE}: linha de nota sem nota ou sem vida (número ${line.number})`)
  }
  const table = tableOf(s)
  const turnsCancelled = "(situation COLLATE utf8mb4_bin = 'A' AND VALUES(situation) = 'C' AND access_key = VALUES(access_key))"
  await conn.query(
    `INSERT INTO ${table}
       (tb_institution_id, model, serie, environment, number, situation, tb_invoice_id, terminal, life_event, access_key,
        dt_record, note, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       dt_record  = IF(${turnsCancelled}, VALUES(dt_record), dt_record),
       updated_at = IF(${turnsCancelled}, NOW(), updated_at),
       situation  = IF(${turnsCancelled}, 'C', situation)`,
    [line.institutionId, line.model, line.serie, line.environment, line.number, line.situation, line.invoiceId,
     voided ? null : line.terminal ?? 0, line.lifeEvent, line.accessKey, line.dtRecord, line.note ? line.note.slice(0, 100) : null]
  )
  const [rows] = await conn.query(
    `SELECT ${LINE_COLUMNS} FROM ${table}
      WHERE tb_institution_id = ? AND model = ? AND serie = ? AND environment = ? AND number = ? FOR UPDATE`,
    [line.institutionId, line.model, line.serie, line.environment, line.number]
  )
  if (!(rows as any[])[0]) throw new Error(`${SEQUENCE_TABLE}: a linha do número ${line.number} não foi gravada`)
  return mapLine((rows as any[])[0])
}

/**
 * A sequência de um eixo num intervalo: um item por NÚMERO, com a linha gravada ou `null` (faltando — RF-NFE-60: número sem fato
 * guardado não tem situação conhecida). Leitura sem trava.
 */
export async function readSequence(
  q: Query, s: string, axis: SequenceAxis, from: number, to: number,
): Promise<Array<{ number: number; line: SequenceLine | null }>> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > SEQUENCE_NUMBER_MAX) {
    throw new Error(`readSequence: intervalo inválido (${from} a ${to})`)
  }
  const [rows] = await q.query(
    `SELECT ${LINE_COLUMNS} FROM ${tableOf(s)}
      WHERE tb_institution_id = ? AND model = ? AND serie = ? AND environment = ? AND number BETWEEN ? AND ? AND deleted = 'N'
      ORDER BY number`,
    [axis.institutionId, axis.model, axis.serie, axis.environment, from, to]
  )
  const byNumber = new Map<number, SequenceLine>((rows as any[]).map(r => { const l = mapLine(r); return [l.number, l] }))
  const out: Array<{ number: number; line: SequenceLine | null }> = []
  for (let n = from; n <= to; n++) out.push({ number: n, line: byNumber.get(n) ?? null })
  return out
}
