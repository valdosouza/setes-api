import { PoolConnection } from 'mysql2/promise'
import { IbscbsDeclaration } from '@shared/ibscbs-classification'
import { assertIbscbsAssessmentSupported } from '@shared/ibscbs-assessment'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'

/**
 * Peça da NOTA FISCAL (prompt_cancelamento_nota.md — D3/D4/D5/D17 + parecer
 * setes-conceito, 2026-09-08). A nota é um DOCUMENTO com história: cada
 * fato é um evento append-only em tb_invoice_event e o estado é DERIVADO
 * do último evento (irmã de @shared/check e @shared/bank-slip).
 *
 *   E emitida   — nasce AQUI, no faturamento (issueInvoice), nunca no módulo
 *   C cancelada — gravado pela composição invoice-cancel.ts
 *   reservados T A R D I (transmissão SEFAZ) — nunca 'X' (X é estorno na casa)
 *
 * Identidade da nota = o pedido (PK de tb_invoice = id do pedido, decisão
 * das notas mercadoria × serviço). Com D3 (pendente cancelada = soft-delete)
 * e D5 (pedido refaturável), o cabeçalho é REVIVIDO por upsert na segunda
 * vida — por isso o evento E guarda o SNAPSHOT do fato (número/série/
 * modelo/valor). `tb_invoice.status` é ESPELHO escrito aqui ('0' = pronta):
 * o estado FISCAL não mora nele — é do RAMO, derivado da última voz do fisco
 * da tentativa vigente, que desde a F2a é escrita SÓ pela nfse-api no banco
 * fiscal_api e LIDA aqui pela porta `@shared/fiscal-voice` (D-F11/D-F15). Ninguém
 * escreve `status` por causa do fisco; ele só é lido como cinto (Q-A2) contra
 * valor gravado pelo sync ('A'/'F' vindos do desktop não são "pendente").
 */

export type InvoiceEventKind = 'E' | 'C'
export type InvoiceState = 'issued' | 'cancelled'

/** Estado derivado do último evento. Sem evento (nota sincronizada) = emitida. */
export function stateFromLastEvent(kind: string | null | undefined): InvoiceState {
  return kind === 'C' ? 'cancelled' : 'issued'
}

/**
 * SQL do último evento de uma nota (subquery reutilizável nas listas) — `[alias]` é uma linha de `tb_invoice`.
 * D-F32 (F2a, etapa A2): lido da VIEW de política `vw_invoice_life` (migration 065 — a mesma que as APIs fiscais
 * leem), nunca de um "ORDER BY event DESC LIMIT 1" próprio: a definição de "último evento" mora num lugar só.
 * Sem evento (nota sincronizada da origem) → NULL, como antes.
 */
export const LAST_INVOICE_EVENT_KIND_SQL = (s: string, alias = 'i') =>
  `(SELECT lv.last_kind FROM \`${s}\`.vw_invoice_life lv
     WHERE lv.tb_institution_id = ${alias}.tb_institution_id
       AND lv.tb_invoice_id = ${alias}.id AND lv.terminal = ${alias}.terminal)`

export interface InvoiceSnapshot {
  number: string | null
  serie: string | null
  model: string | null
  value: number | null
}

export interface InvoiceEventInput {
  kind: InvoiceEventKind
  dtRecord: string
  note?: string | null
  originEvent?: number | null
  snapshot?: InvoiceSnapshot | null
}

/** Próximo evento (MAX+1 por nota, FOR UPDATE) + INSERT. Devolve o nº do evento. */
export async function insertInvoiceEvent(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number,
  userId: number | null, e: InvoiceEventInput
): Promise<number> {
  const [mx] = await conn.query<any[]>(
    `SELECT COALESCE(MAX(event), 0) + 1 AS nextEvent
       FROM \`${s}\`.tb_invoice_event
      WHERE tb_institution_id = ? AND tb_invoice_id = ? AND terminal = 0 FOR UPDATE`,
    [institutionId, invoiceId]
  )
  const event = Number(mx[0].nextEvent)
  await conn.query(
    `INSERT INTO \`${s}\`.tb_invoice_event
       (tb_institution_id, tb_invoice_id, terminal, event, kind, dt_record,
        number, serie, model, value, origin_event, note, tb_user_id,
        created_at, updated_at, deleted)
     VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')`,
    [institutionId, invoiceId, event, e.kind, e.dtRecord,
     e.snapshot?.number ?? null, e.snapshot?.serie ?? null,
     e.snapshot?.model ?? null, e.snapshot?.value ?? null,
     e.originEvent ?? null, e.note ? e.note.slice(0, 255) : null, userId]
  )
  return event
}

export interface LockedInvoice {
  id: number
  number: string | null
  serie: string | null
  model: string | null
  value: number
  status: string
  /** Evento E que abriu a VIDA vigente (D-N27); null = nota sem evento (sincronizada da origem). */
  lifeEvent: number | null
  lastEvent: number | null
  lastKind: string | null
}

/**
 * Nota viva (deleted='N') FOR UPDATE + vida e último evento. 404 INVOICE_NOT_FOUND.
 *
 * D-F32 (F2a, etapa A2 — prompt_apis_fiscais_isoladas.md §22.9): a vida e o último evento vêm da VIEW de política
 * `vw_invoice_life` (a MESMA do núcleo `fiscal-api` — `erp.lockInvoice`), no molde dele: o `FOR UPDATE` na linha da
 * nota é o 1º comando (o ponto de serialização dos dois serviços — D-F27/D-F121) e a view é lida em leitura travante
 * COMPARTILHADA (fresca: não depende do retrato do REPEATABLE READ — PADROES §9 regra 2). Antes era um "ORDER BY event
 * DESC LIMIT 1 FOR UPDATE" próprio em `tb_invoice_event`: a definição de "último evento" em duas cópias. Quem grava
 * evento (`insertInvoiceEvent`, MAX+1 FOR UPDATE) já está serializado pela trava da nota — e TEM de estar: a trava S que
 * esta leitura põe nos eventos faz um escritor que pule a trava da nota cair em deadlock S→X (gate adversarial da A2,
 * F2A2-ADV-03 — regra, não acaso).
 *
 * ⚠️ Conhecimento NEGATIVO (gates da A2, F2A2-ADV-02 — provado no MariaDB 10.4.20): a leitura travante da view só é
 * "fresca" nas tabelas do JOIN; os `NOT EXISTS` de dentro dela (o "último evento") leem o RETRATO do REPEATABLE READ. Se
 * a transação abriu o retrato ANTES desta trava (uma leitura não travante, ou um FOR UPDATE com subconsulta) e a nota foi
 * re-faturada no intervalo (E1, C2 → E3), a view devolve VÁRIAS linhas (vida × último, novos e velhos). Por isso: mais
 * de uma linha = o chamador violou "a trava da nota é o 1º comando" (D-F121, PADROES §11 regra 12) → 409 RESOURCE_BUSY
 * (refazer a operação abre um retrato novo DEPOIS da trava) — nunca "pegar a primeira".
 */
export async function lockInvoice(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number
): Promise<LockedInvoice> {
  const [rows] = await conn.query<any[]>(
    `SELECT id, number, serie, model, value, status
       FROM \`${s}\`.tb_invoice
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N' FOR UPDATE`,
    [invoiceId, institutionId]
  )
  if (!rows[0]) {
    throw new HttpError(404, `Nota do pedido ${invoiceId} não encontrada`, undefined, 'INVOICE_NOT_FOUND')
  }
  const life = await lockedLifeOf(conn, s, institutionId, invoiceId, rows[0].number ?? invoiceId)
  return {
    id: Number(rows[0].id), number: rows[0].number ?? null, serie: rows[0].serie ?? null,
    model: rows[0].model ?? null, value: Number(rows[0].value ?? 0), status: String(rows[0].status ?? ''),
    ...life,
  }
}

/**
 * A vida e o último evento pela view de política, em leitura travante COMPARTILHADA — o trecho comum do `lockInvoice` e do
 * `lockInvoiceAnyState` (D-F32: a definição num lugar só). Roda DEPOIS do `FOR UPDATE` na linha da nota; mais de uma linha =
 * 409 RESOURCE_BUSY (ver o conhecimento negativo do `lockInvoice`). `label` é como a mensagem chama a nota.
 */
async function lockedLifeOf(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number, label: string | number,
): Promise<{ lifeEvent: number | null; lastEvent: number | null; lastKind: string | null }> {
  const [life] = await conn.query<any[]>(
    `SELECT life_event AS lifeEvent, last_event AS lastEvent, last_kind AS lastKind
       FROM \`${s}\`.vw_invoice_life
      WHERE tb_institution_id = ? AND tb_invoice_id = ? AND terminal = 0 LOCK IN SHARE MODE`,
    [institutionId, invoiceId]
  )
  if (life.length > 1) {
    throw new HttpError(409, `A nota ${label} mudou durante a operação — tente novamente`,
      undefined, ErrorCodes.RESOURCE_BUSY)
  }
  const l = life[0]
  return {
    lifeEvent: l?.lifeEvent == null ? null : Number(l.lifeEvent),
    lastEvent: l?.lastEvent == null ? null : Number(l.lastEvent), lastKind: l?.lastKind ?? null,
  }
}

/**
 * PORTA da vida que acaba (NFE.E1.P9 — D-NE307): o número que o fisco registrou na vida da nota vai para a tabela de controle de
 * sequência ANTES de a vida acabar — no cancelamento local (`cancelInvoice`, `beforeLifeEnds`) e no refaturamento
 * (`issueInvoice`, `beforeNewLife`). A peça da nota DECLARA a porta, obrigatória, e quem chama a preenche: chamar a cópia daqui
 * criaria o ciclo `@shared/invoice` ↔ `@shared/invoice-sequence-control` (parecer do setes-conceito). Roda na transação de quem
 * chama; falhar desfaz tudo (falha fechada).
 */
export type InvoiceLifeSequencePort = (
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number,
) => Promise<unknown>

export interface LockedInvoiceAnyState {
  id: number
  /** `deleted = 'N'`. A nota excluída pelo cancelamento local continua com a vida que acabou (a view a inclui — D3). */
  alive: boolean
  /** Evento E que abriu a VIDA vigente (D-N27); null = nota sem evento (sincronizada da origem). */
  lifeEvent: number | null
  /** O modelo da VIDA vigente — o do evento E que a abriu, NÃO o do cabeçalho: no refaturamento o cabeçalho revivido já traz o
   *  modelo da vida nova antes do evento E dela. null = nota sem vida. */
  lifeModel: string | null
  lastEvent: number | null
  lastKind: string | null
}

/**
 * A nota em QUALQUER estado (viva ou excluída) `FOR UPDATE` + vida, último evento e o modelo da vida — no molde do
 * `erp.lockInvoice` do núcleo (fiscal-api `src/erp/facts.ts`), que também trava a nota viva ou excluída e diz se está viva.
 * NFE.E1.P9 (D-NE307): a cópia da vida que ACABOU (cancelamento local, refaturamento) lê a vida de uma nota que já pode estar
 * excluída — o `lockInvoice` daria 404. null = a nota não existe. Só é chamada sobre nota que existe e já tem eventos (a nota
 * revivida no refaturamento, a nota da lista na consulta): não deixa trava de intervalo nova. A view tem os mesmos limites do
 * `lockInvoice` (mais de uma linha = 409 RESOURCE_BUSY).
 */
export async function lockInvoiceAnyState(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number
): Promise<LockedInvoiceAnyState | null> {
  const [rows] = await conn.query<any[]>(
    `SELECT id, deleted
       FROM \`${s}\`.tb_invoice
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 FOR UPDATE`,
    [invoiceId, institutionId]
  )
  if (!rows[0]) return null
  const life = await lockedLifeOf(conn, s, institutionId, invoiceId, invoiceId)
  let lifeModel: string | null = null
  if (life.lifeEvent != null) {
    const [ev] = await conn.query<any[]>(
      `SELECT model
         FROM \`${s}\`.tb_invoice_event
        WHERE tb_institution_id = ? AND tb_invoice_id = ? AND terminal = 0 AND event = ? AND kind = 'E' AND deleted = 'N'
        LOCK IN SHARE MODE`,
      [institutionId, invoiceId, life.lifeEvent]
    )
    lifeModel = ev[0]?.model ?? null
  }
  return { id: Number(rows[0].id), alive: String(rows[0].deleted) !== 'S', lifeEvent: life.lifeEvent, lifeModel,
    lastEvent: life.lastEvent, lastKind: life.lastKind }
}

export interface InvoiceLife {
  invoiceId: number
  /** Cabeçalho soft-deletado (nota pendente cancelada — D3); os eventos ficam. */
  invoiceDeleted: boolean
  /** Evento E que abriu a VIDA vigente (D-N27); null = nota sem evento (sincronizada da origem). */
  lifeEvent: number | null
  lastEvent: number | null
  lastKind: string | null
}

function mapLife(r: any): InvoiceLife {
  return {
    invoiceId: Number(r.invoiceId), invoiceDeleted: String(r.invoiceDeleted) === 'S',
    lifeEvent: r.lifeEvent == null ? null : Number(r.lifeEvent),
    lastEvent: r.lastEvent == null ? null : Number(r.lastEvent), lastKind: r.lastKind ?? null,
  }
}

/**
 * Vida e último evento SEM trava (F2a A3 — leituras CONSULTIVAS: selo da lista de OS, efeito fiscal da tela), pela MESMA view de
 * política do `lockInvoice` (D-F32). Quem DECIDE usa o `lockInvoice` (trava + 1 linha exigida — D-F126). Lote = notas do mesmo
 * estabelecimento no terminal da web; nota sem linha (inexistente) não volta no mapa.
 */
export async function readInvoiceLives(
  q: Pick<PoolConnection, 'query'>, s: string, institutionId: number, invoiceIds: readonly number[]
): Promise<Map<number, InvoiceLife>> {
  const out = new Map<number, InvoiceLife>()
  if (!invoiceIds.length) return out
  const [rows] = await q.query<any[]>(
    `SELECT tb_invoice_id AS invoiceId, invoice_deleted AS invoiceDeleted, life_event AS lifeEvent,
            last_event AS lastEvent, last_kind AS lastKind
       FROM \`${s}\`.vw_invoice_life
      WHERE tb_institution_id = ? AND terminal = 0 AND tb_invoice_id IN (?)`,
    [institutionId, [...invoiceIds]]
  )
  for (const r of rows) {
    if (out.has(Number(r.invoiceId))) {
      // a view devolve 1 linha por nota; mais de uma = retrato torto (ver lockInvoice) — falha ALTO, nunca "a primeira"
      throw new HttpError(409, `A nota ${r.invoiceId} mudou durante a leitura — tente novamente`, undefined, ErrorCodes.RESOURCE_BUSY)
    }
    out.set(Number(r.invoiceId), mapLife(r))
  }
  return out
}

/**
 * Número MAX+1 por MODELO + SÉRIE (decisão R4-Q3) — D4: ignora notas com
 * `deleted='S'` (pendente cancelada libera o número; só reaproveita de fato
 * se a cancelada era a última — igual ao legado; número no meio vira
 * buraco para a inutilização da fase de transmissão).
 * Só para modelo que o ERP numera (SE, 65): o 55 NÃO passa por aqui — ver `isNumberedAtTransmission`.
 */
export async function nextInvoiceNumber(
  conn: PoolConnection, s: string, institutionId: number, model: string, serie: string
): Promise<string> {
  const [mx] = await conn.query<any[]>(
    `SELECT COALESCE(MAX(number_seq), 0) + 1 AS nextNumber
       FROM \`${s}\`.tb_invoice
      WHERE tb_institution_id = ? AND model = ? AND serie = ? AND deleted = 'N' FOR UPDATE`,
    [institutionId, model, serie]
  )
  return String(mx[0].nextNumber)
}

/**
 * D-NE257 (Valdo, 2026-11-23, NFE.E1.P3): o número destes modelos nasce na TRANSMISSÃO, na API fiscal, a partir do último número
 * guardado no núcleo (D-NE255) — o ERP fatura a nota SEM número fiscal (`tb_invoice.number` NULL) e não lê faixa, ambiente nem
 * habilitação para isso (D-NE249). Troca a D-F21 só neste ponto (a série continua do ERP). Quem traz o número de volta é o
 * NFE.E1.P6 (D-NE259). O 65 segue no MAX+1 até a onda dele.
 */
export const MODELS_NUMBERED_AT_TRANSMISSION: readonly string[] = Object.freeze(['55'])

export function isNumberedAtTransmission(model: string): boolean {
  return MODELS_NUMBERED_AT_TRANSMISSION.includes(model)
}

/**
 * O NÚMERO que o fisco registrou chega à nota (NFE.E1.P6 — D-NE259, D-NE301): a nota de modelo numerado na transmissão nasce sem
 * número (D-NE257) e o recebe aqui, pela cópia da sequência de notas (`@shared/invoice-sequence-control`), que já travou a nota. Só
 * grava sobre número VAZIO; o mesmo número de novo é nada a fazer; número DIFERENTE já gravado na mesma vida é incoerência e falha
 * com 409 `INVOICE_NUMBER_CONFLICT` (o refaturamento zera o número, então número presente é sempre da vida vigente). Vai sem zeros à
 * esquerda, como os outros modelos da web. Devolve `true` quando gravou.
 */
export async function setInvoiceNumberFromFisco(
  conn: PoolConnection, s: string, institutionId: number, invoiceId: number, number: string
): Promise<boolean> {
  if (!/^[1-9]\d{0,8}$/.test(number)) throw new Error(`número de nota fora do domínio: "${number}"`)
  const [updated] = await conn.query<any>(
    `UPDATE \`${s}\`.tb_invoice SET number = ?, updated_at = NOW()
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N' AND number IS NULL`,
    [number, invoiceId, institutionId]
  )
  const [rows] = await conn.query<any[]>(
    `SELECT number FROM \`${s}\`.tb_invoice
      WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
    [invoiceId, institutionId]
  )
  if (!rows[0]) {
    throw new HttpError(404, `Nota do pedido ${invoiceId} não encontrada`, undefined, 'INVOICE_NOT_FOUND')
  }
  const stored = rows[0].number == null ? null : String(rows[0].number)
  if (stored !== number) {
    throw new HttpError(409,
      `A nota do pedido ${invoiceId} já tem o número ${stored} e o fisco registrou o número ${number} — nada foi alterado`,
      undefined, ErrorCodes.INVOICE_NUMBER_CONFLICT)
  }
  // gravou = o UPDATE pegou a linha (só pega número VAZIO); o mesmo número já gravado é nada a fazer (prova da 088, bloco 8)
  return Number(updated?.affectedRows ?? 0) === 1
}

export interface InvoiceMerchandiseInput {
  baseIcms: number
  icms: number
  baseIcmsSt: number
  icmsSt: number
  ipi: number
  totalValue: number
  freight: number
  expenses: number
  discount: number
  quantity: number
}

export interface InvoiceServiceInput {
  totalValue:    number
  serviceListId: string | null      // subitem LC 116 ('1.02')
  nationalCode:  string | null      // cTribNac (6 dígitos)
  municipalCode: string | null      // cTribMun
  cityId:        number | null      // cidade de INCIDÊNCIA (da regra)
  baseIss:       number             // Σ base de tb_order_item_issqn
  aliqIss:       number             // % da regra
  issValue:      number             // Σ ISS
  issWithheld:   'S' | 'N'          // tpRetISSQN (D-N8)
  liability:     '1' | '2' | '3' | '4'  // tribISSQN (D-N8)
  description:   string | null      // xDescServ montado dos itens
  /** Fase IBS/CBS, IB-2 (D-IB9/D-IB62/D-IB71): a DECLARAÇÃO IBS/CBS congelada no ramo — OBRIGATÓRIA (produtor que não
   *  decide não compila) e construída só pela peça `@shared/ibscbs-classification` (pela composição
   *  `@shared/service-ibscbs-declaration`). Grupo omitido = colunas NULL (o motivo nunca é gravado — D-IB65). */
  ibscbs:        IbscbsDeclaration
}

/** O ramo de serviço ANTES da declaração IBS/CBS — o que o produtor monta dos itens (ISS, códigos, descrição). */
export type InvoiceServiceDraft = Omit<InvoiceServiceInput, 'ibscbs'>

export interface IssueInvoiceInput {
  orderId: number
  recipientEntityId: number
  model: string
  serie: string
  totalValue: number
  noteText: string | null
  /** Ramo de mercadoria — presença = existe (natureza da nota por ramo). */
  merchandise: InvoiceMerchandiseInput | null
  /** Ramo de SERVIÇO (presença = ramo existe). Onda 3 (migration 058): o ramo
   *  carrega o que o DPS precisa, CONGELADO no faturamento — um DPS declara UM
   *  serviço (D-N2), por isso um único código nacional/municipal/cidade por nota. */
  service: InvoiceServiceInput | null
  /** D-IB64: data de EMISSÃO (= `dCompet` do DPS) — o produtor a calcula UMA vez (hoje do estabelecimento, Q-TZ1) e
   *  passa a MESMA à declaração IBS/CBS e aqui: `tb_invoice.dt_emission` e a data do evento E. */
  dtEmission: string
  /** NFE.E1.P9 (D-NE307): a porta da vida que ACABA no refaturamento — a cópia do número que o fisco registrou na vida anterior
   *  para a tabela de controle de sequência. OBRIGATÓRIA (produtor que não decide não compila); chamada só quando o upsert do
   *  cabeçalho REVIVEU a nota (ver `issueInvoice`). */
  beforeNewLife: InvoiceLifeSequencePort
}

export interface IssuedInvoice {
  /** null = nota de modelo numerado na transmissão (D-NE257): nasce sem número fiscal. */
  invoiceNumber: string | null
  event: number
  /** NFE.E1.P9: o upsert do cabeçalho achou a linha (refaturamento — a nota excluída voltou a viver). */
  revived: boolean
}

/**
 * Emite a nota: cabeçalho (upsert com REVIVE — D3/D5), ramos por PRESENÇA
 * (upsert; ramo ausente nesta vida vira 'S'), evento E com snapshot.
 * Roda DENTRO da transação do faturamento (o chamador já travou o pedido).
 *
 * D-IB99/D-IB100 (fase IBS/CBS — §14): ANTES de cunhar o número, a opção de apuração do IBS/CBS do estabelecimento vigente na
 * competência (`dtEmission`) precisa ser SUPORTADA — com o regime regular (2/3) registrado, 422 e a transação inteira desfaz
 * (nunca uma nota errada). Aqui e não nos produtores: é o único ponto por onde TODA nota nasce (venda, conjugada, devolução,
 * OS, lote, revive) e vale para todo modelo (o título fica errado do mesmo jeito em SE/55/65).
 */
/**
 * D-NE246 (Valdo, 2026-11-23): o indicador de presença (`indPres`) da nota de mercadoria nasce 3 — operação não presencial,
 * teleatendimento — enquanto o pedido não tiver o campo (D-NE233: o valor é do pedido quando ele passar a tê-lo). Acabou o 0 fixo.
 * Com 3 o fisco exige o `indIntermed` (rej. 434 — RF-NFE-40): é de quem monta o XML (0, sem intermediador), não há coluna aqui.
 */
export const DEFAULT_PRESENCE_INDICATOR = 3

export async function issueInvoice(
  conn: PoolConnection, s: string, institutionId: number, userId: number,
  input: IssueInvoiceInput
): Promise<IssuedInvoice> {
  await assertIbscbsAssessmentSupported(conn, s, institutionId, input.dtEmission)
  // D-NE257: modelo numerado na transmissão nasce (e REVIVE) sem número — cada vida recebe o dela ao ir para o fisco. O revive
  // ZERA o número do cabeçalho; onde o número de uma vida transmitida fica guardado é do NFE.E1.P6 (o evento E daqui nasce sem
  // número). Os demais modelos seguem no MAX+1 (D4).
  const invoiceNumber = isNumberedAtTransmission(input.model)
    ? null
    : await nextInvoiceNumber(conn, s, institutionId, input.model, input.serie)
  const [header] = await conn.query<any>(
    `INSERT INTO \`${s}\`.tb_invoice
       (id, tb_institution_id, terminal, issuer, number, serie,
        tb_entity_id, dt_emission, value, model, status, note, created_at, updated_at, deleted)
     VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, '0', ?, NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       issuer = VALUES(issuer), number = VALUES(number), serie = VALUES(serie),
       tb_entity_id = VALUES(tb_entity_id), dt_emission = VALUES(dt_emission), value = VALUES(value),
       model = VALUES(model), status = '0', note = VALUES(note), deleted = 'N', updated_at = NOW()`,
    [input.orderId, institutionId, institutionId, invoiceNumber, input.serie,
     input.recipientEntityId, input.dtEmission,   // D-IB64 (Q-TZ1): a data que o produtor calculou UMA vez
     input.totalValue, input.model, input.noteText || null]
  )
  // NFE.E1.P9 (D-NE307): a vida ANTERIOR acaba aqui — a porta copia o número que o fisco registrou nela, DEPOIS do upsert (a nota
  // existe e está travada por ele: nenhuma trava de intervalo nova) e ANTES dos ramos e do evento E (a vida que a view devolve ainda
  // é a anterior). Só quando o upsert REVIVEU a nota: no `INSERT … ON DUPLICATE KEY UPDATE` o resultado diz 1 linha afetada quando
  // insere, 2 quando atualiza uma linha que já existia (0 quando ela fica igual; 1 com a opção CLIENT_FOUND_ROWS, que o mysql2 liga
  // por padrão) — manual do MySQL/MariaDB. O revive dá 2 sempre: `deleted` passa de 'S' (cancelamento local) para 'N'. Com 1 (1º
  // faturamento) nada roda antes do evento E, como antes. A devolução REAPARECE revivida desde o NFE.E1.P11 (Q-P11-1: a cancelada sem
  // registro fiscal volta a aberta): o recomputo travado do saldo devolvível já rodou antes desta nota (`billing.repository`), então a
  // leitura sem trava da porta não reabre a corrida. Comparação `=== 2`, nunca `!== 1`.
  // ⚠️ Conhecimento negativo (gate adversarial, achado 2): a voz que a porta lê é leitura SEM trava e o retrato REPEATABLE READ do
  // faturamento já abriu antes (a 1ª leitura sem trava é a das parcelas, sob a trava do PEDIDO — na devolução, a dos itens vivos do
  // recomputo do saldo, depois da trava da venda de origem; NFE.E1.P11); a nfe-api serializa pela trava da
  // NOTA. Uma voz da vida anterior gravada nesse intervalo (conciliação → C, "A tardio" de uma R) não é vista: a linha fica A quando
  // o fisco já disse C (a releitura da consulta corrige) ou a vida fica sem linha. Aceito: janela de milissegundos, sem dado errado
  // gravado (a linha só nasce de fato registrado — D-NE301).
  const revived = Number(header?.affectedRows ?? 0) === 2
  if (revived) await input.beforeNewLife(conn, s, institutionId, input.orderId)
  if (input.merchandise) {
    const m = input.merchandise
    await conn.query(
      `INSERT INTO \`${s}\`.tb_invoice_merchandise
         (id, tb_institution_id, terminal, base_icms_value, icms_value,
          base_icms_st_value, icms_st_value, ipi_value, total_value,
          freight_value, insurance_value, expenses_value, discount_value,
          total_qtty, indPres, created_at, updated_at, deleted)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         base_icms_value = VALUES(base_icms_value), icms_value = VALUES(icms_value),
         base_icms_st_value = VALUES(base_icms_st_value), icms_st_value = VALUES(icms_st_value),
         ipi_value = VALUES(ipi_value), total_value = VALUES(total_value),
         freight_value = VALUES(freight_value), insurance_value = 0,
         expenses_value = VALUES(expenses_value), discount_value = VALUES(discount_value),
         total_qtty = VALUES(total_qtty), indPres = VALUES(indPres), deleted = 'N', updated_at = NOW()`,
      [input.orderId, institutionId, m.baseIcms, m.icms, m.baseIcmsSt, m.icmsSt, m.ipi,
       m.totalValue, m.freight, m.expenses, m.discount, m.quantity, DEFAULT_PRESENCE_INDICATOR]
    )
  } else {
    await conn.query(
      `UPDATE \`${s}\`.tb_invoice_merchandise SET deleted = 'S', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
      [input.orderId, institutionId]
    )
  }
  if (input.service) {
    const sv = input.service
    await conn.query(
      `INSERT INTO \`${s}\`.tb_invoice_service
         (id, tb_institution_id, terminal, total_value, tb_service_list_id, national_code, municipal_code,
          tb_city_id, base_iss_value, aliq_iss, iss_value, iss_withheld, liability, description,
          classification_code, place_indicator_code, nbs,
          created_at, updated_at, deleted)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         total_value = VALUES(total_value), tb_service_list_id = VALUES(tb_service_list_id),
         national_code = VALUES(national_code), municipal_code = VALUES(municipal_code),
         tb_city_id = VALUES(tb_city_id), base_iss_value = VALUES(base_iss_value),
         aliq_iss = VALUES(aliq_iss), iss_value = VALUES(iss_value), iss_withheld = VALUES(iss_withheld),
         liability = VALUES(liability), description = VALUES(description),
         classification_code = VALUES(classification_code), place_indicator_code = VALUES(place_indicator_code),
         nbs = VALUES(nbs),
         deleted = 'N', updated_at = NOW()`,   // F2a (D-F30/§22.5 item 4): dps_number APOSENTADA — o nDPS da vida é da nfse-api
      // D-IB71: as 3 colunas da declaração SEMPRE regravadas (inclusive NULL) — a nota REVIVIDA nunca herda a da 1ª vida.
      // ÚNICO escritor delas (cerca: ibscbs-declaration-fence.test.ts).
      [input.orderId, institutionId, sv.totalValue, sv.serviceListId, sv.nationalCode, sv.municipalCode,
       sv.cityId, sv.baseIss, sv.aliqIss, sv.issValue, sv.issWithheld, sv.liability, sv.description,
       sv.ibscbs.group?.classificationCode ?? null, sv.ibscbs.group?.placeIndicatorCode ?? null, sv.ibscbs.nbs]
    )
  } else {
    await conn.query(
      `UPDATE \`${s}\`.tb_invoice_service SET deleted = 'S', updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND terminal = 0 AND deleted = 'N'`,
      [input.orderId, institutionId]
    )
  }
  const event = await insertInvoiceEvent(conn, s, institutionId, input.orderId, userId, {
    kind: 'E', dtRecord: input.dtEmission,
    snapshot: { number: invoiceNumber, serie: input.serie, model: input.model, value: input.totalValue },
  })
  return { invoiceNumber, event, revived }
}



/**
 * IB-3 (D-IB76): a declaração IBS/CBS CONGELADA no ramo de serviço da nota — o que o faturamento gravou (IB-2), lido para o detalhe
 * faturado; nunca recalculada. null = a nota não tem ramo de serviço vivo. Os campos null = o grupo/NBS não foram declarados.
 */
export interface FrozenIbscbsDeclaration {
  classificationCode: string | null
  placeIndicatorCode: string | null
  nbs:                string | null
}

export async function readFrozenIbscbs(
  q: { query: (sql: string, params?: unknown[]) => Promise<any> }, s: string, institutionId: number, invoiceId: number, terminal: number,
): Promise<FrozenIbscbsDeclaration | null> {
  if (!/^[A-Za-z0-9_]+$/.test(s)) throw new Error(`schema inválido: ${s}`)
  // gate socrático da IB-3 (L6): o TERMINAL do ramo da nota (o mesmo que liga a OS à nota) — nunca `terminal = 0` fixo
  const [rows] = await q.query(
    `SELECT classification_code AS classificationCode, place_indicator_code AS placeIndicatorCode, nbs
       FROM \`${s}\`.tb_invoice_service
      WHERE id = ? AND tb_institution_id = ? AND terminal = ? AND deleted = 'N'`,
    [invoiceId, institutionId, terminal])
  const r = (rows as any[])[0]
  return r ? { classificationCode: r.classificationCode ?? null, placeIndicatorCode: r.placeIndicatorCode ?? null, nbs: r.nbs ?? null } : null
}
