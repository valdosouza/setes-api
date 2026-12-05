// Banco SIMULADO dos testes do NFE.E1.P6 (controle de sequência de notas): só o que a peça toca — a nota e a vida dela, a tabela
// de controle, os títulos. Cada consulta é reconhecida pelo texto; consulta desconhecida falha o teste (nada passa calado).
// A guarda do `ON DUPLICATE KEY UPDATE` é REFEITA aqui em JS (A → C, com a mesma chave): quem prova a guarda no banco de verdade é
// scripts/prove-088-invoice-sequence-control.ts; aqui o teste confere também o TEXTO do comando.

export interface FakeInvoice {
  id: number
  number: string | null
  serie: string
  model: string
  lifeEvent: number | null
  lastKind?: string | null
  deleted?: boolean
  /** NFE.E1.P9: o modelo do evento E da vida (o cabeçalho revivido pode trazer outro); sem ele, o do cabeçalho. */
  lifeModel?: string | null
}
export interface FakeBill { orderId: number; parcel: number; number: string; deleted?: boolean }
export interface FakeLine {
  institutionId: number; model: string; serie: number; environment: string; number: number; situation: string
  invoiceId: number | null; terminal: number | null; lifeEvent: number | null; accessKey: string | null
  dtRecord: string | null; note: string | null
}

export class SequenceFakeDb {
  invoices = new Map<number, FakeInvoice>()
  bills: FakeBill[] = []
  lines: FakeLine[] = []
  log: string[] = []
  /** Ids que a lista de notas sem número devolve a mais (a nota que some entre a lista e a trava). */
  ghostIds: number[] = []
  /** NFE.E1.P9.T3: os pedidos (`tb_order`) — vazia por padrão: nenhuma nota cancelada entra na lista da consulta sem pedido aberto. */
  orders = new Map<number, { status: string; deleted?: boolean }>()
  /** Quantas conexões o pool entregou e quantas foram devolvidas. */
  opened = 0
  released = 0

  constructor(public institutionId = 7) {}

  private line(model: unknown, serie: unknown, environment: unknown, number: unknown): FakeLine | undefined {
    return this.lines.find(l => l.model === String(model) && l.serie === Number(serie)
      && l.environment === String(environment) && l.number === Number(number))
  }
  private row(l: FakeLine) { return { ...l } }

  query = async (sql: string, params: any[] = []): Promise<any> => {
    const text = sql.replace(/\s+/g, ' ').trim()
    this.log.push(text)

    if (/^SELECT id, number, serie, model, value, status FROM `\w+`\.tb_invoice WHERE .* FOR UPDATE$/.test(text)) {
      const inv = this.invoices.get(Number(params[0]))
      return [inv && !inv.deleted ? [{ id: inv.id, number: inv.number, serie: inv.serie, model: inv.model, value: 100, status: '0' }] : []]
    }
    // NFE.E1.P9: a trava da nota em QUALQUER estado (`lockInvoiceAnyState`) — texto próprio, sem o filtro `deleted`
    if (/^SELECT id, deleted FROM `\w+`\.tb_invoice WHERE id = \? AND tb_institution_id = \? AND terminal = 0 FOR UPDATE$/.test(text)) {
      const inv = this.invoices.get(Number(params[0]))
      return [inv ? [{ id: inv.id, deleted: inv.deleted ? 'S' : 'N' }] : []]
    }
    if (/^SELECT model FROM `\w+`\.tb_invoice_event WHERE .* AND event = \? AND kind = 'E' AND deleted = 'N' LOCK IN SHARE MODE$/.test(text)) {
      const inv = this.invoices.get(Number(params[1]))
      return [inv && inv.lifeEvent === Number(params[2]) ? [{ model: inv.lifeModel !== undefined ? inv.lifeModel : inv.model }] : []]
    }
    if (/FROM `\w+`\.vw_invoice_life WHERE .* LOCK IN SHARE MODE$/.test(text)) {
      const inv = this.invoices.get(Number(params[1]))
      return [inv && inv.lifeEvent != null ? [{ lifeEvent: inv.lifeEvent, lastEvent: inv.lifeEvent, lastKind: inv.lastKind ?? 'E' }] : []]
    }
    if (/^UPDATE `\w+`\.tb_invoice SET number = \?, updated_at = NOW\(\) WHERE .* AND number IS NULL$/.test(text)) {
      const inv = this.invoices.get(Number(params[1]))
      if (inv && !inv.deleted && inv.number == null) { inv.number = String(params[0]); return [{ affectedRows: 1 }] }
      return [{ affectedRows: 0 }]
    }
    if (/^SELECT number FROM `\w+`\.tb_invoice WHERE /.test(text)) {
      const inv = this.invoices.get(Number(params[0]))
      return [inv && !inv.deleted ? [{ number: inv.number }] : []]
    }

    if (/^SELECT id FROM `\w+`\.tb_invoice WHERE .* AND number IS NULL AND model IN \([?, ]+\) ORDER BY id DESC LIMIT \?$/.test(text)) {
      const models = params.slice(1, -1).map(String)
      const ids = [...this.invoices.values()].filter(i => !i.deleted && i.number == null && models.includes(i.model)).map(i => i.id)
      return [[...ids, ...this.ghostIds].sort((a, b) => b - a).slice(0, Number(params[params.length - 1])).map(id => ({ id }))]
    }
    // NFE.E1.P9.T3: as notas canceladas só no ERP, sem número, com o pedido vivo e aberto (`listCancelledUnnumberedInvoiceIds`)
    if (/^SELECT i\.id FROM `\w+`\.tb_invoice i WHERE i\.tb_institution_id = \? AND i\.terminal = 0 AND i\.deleted = 'S' AND i\.number IS NULL AND i\.model IN \([?, ]+\) AND EXISTS \(SELECT 1 FROM `\w+`\.tb_order o WHERE o\.id = i\.id AND o\.tb_institution_id = i\.tb_institution_id AND o\.terminal = i\.terminal AND o\.status = 'A' AND o\.deleted = 'N'\) ORDER BY i\.id DESC LIMIT \?$/.test(text)) {
      const models = params.slice(1, -1).map(String)
      const open = (id: number) => { const o = this.orders.get(id); return !!o && o.status === 'A' && !o.deleted }
      const ids = [...this.invoices.values()].filter(i => i.deleted && i.number == null && models.includes(i.model) && open(i.id)).map(i => i.id)
      return [ids.sort((a, b) => b - a).slice(0, Number(params[params.length - 1])).map(id => ({ id }))]
    }

    if (/^INSERT INTO `\w+`\.tb_invoice_sequence_control /.test(text)) {
      const [institutionId, model, serie, environment, number, situation, invoiceId, terminal, lifeEvent, accessKey, dtRecord, note] = params
      const found = this.line(model, serie, environment, number)
      if (!found) {
        this.lines.push({ institutionId, model, serie, environment, number, situation, invoiceId, terminal, lifeEvent, accessKey, dtRecord, note })
      } else if (found.situation === 'A' && situation === 'C' && found.accessKey === accessKey) {
        found.dtRecord = dtRecord
        found.situation = 'C'
      }
      return [{ affectedRows: 1 }]
    }
    if (/^SELECT tb_institution_id AS institutionId, .* FROM `\w+`\.tb_invoice_sequence_control WHERE .* AND number = \? FOR UPDATE$/.test(text)) {
      const l = this.line(params[1], params[2], params[3], params[4])
      return [l ? [this.row(l)] : []]
    }
    if (/^SELECT number, tb_invoice_id AS invoiceId, life_event AS lifeEvent FROM `\w+`\.tb_invoice_sequence_control WHERE .* AND situation = 'A' AND deleted = 'N' ORDER BY number$/.test(text)) {
      const [, model, serie, environment, from, to] = params
      return [this.lines.filter(l => l.model === model && l.serie === serie && l.environment === environment
        && l.number >= from && l.number <= to && l.situation === 'A').sort((a, b) => a.number - b.number)
        .map(l => ({ number: l.number, invoiceId: l.invoiceId, lifeEvent: l.lifeEvent }))]
    }
    if (/^SELECT situation, tb_invoice_id AS invoiceId, life_event AS lifeEvent FROM `\w+`\.tb_invoice_sequence_control WHERE .* FOR UPDATE$/.test(text)) {
      const l = this.line(params[1], params[2], params[3], params[4])
      return [l ? [{ situation: l.situation, invoiceId: l.invoiceId, lifeEvent: l.lifeEvent }] : []]
    }
    if (/FROM `\w+`\.tb_invoice_sequence_control WHERE .* AND number BETWEEN \? AND \? AND deleted = 'N' ORDER BY number$/.test(text)) {
      const [, model, serie, environment, from, to] = params
      return [this.lines.filter(l => l.model === model && l.serie === serie && l.environment === environment
        && l.number >= from && l.number <= to).sort((a, b) => a.number - b.number).map(l => this.row(l))]
    }

    if (/^SELECT parcel, number FROM `\w+`\.tb_financial_bills WHERE .* FOR UPDATE$/.test(text)) {
      return [this.bills.filter(b => b.orderId === Number(params[1]) && !b.deleted).map(b => ({ parcel: b.parcel, number: b.number }))]
    }
    if (/^UPDATE `\w+`\.tb_financial_bills SET number = \?, updated_at = NOW\(\) WHERE .* AND number = \?$/.test(text)) {
      const [next, , orderId, parcel, birth] = params
      const b = this.bills.find(x => x.orderId === orderId && x.parcel === parcel && !x.deleted && x.number === birth)
      if (b) b.number = next
      return [{ affectedRows: b ? 1 : 0 }]
    }
    throw new Error(`consulta não prevista no banco simulado: ${text.slice(0, 160)}`)
  }

  /** Uma "conexão": a mesma consulta, mais o ciclo da transação (contado). */
  connection() {
    this.opened++
    return {
      query: this.query,
      beginTransaction: async () => { this.log.push('BEGIN') },
      commit: async () => { this.log.push('COMMIT') },
      rollback: async () => { this.log.push('ROLLBACK') },
      release: () => { this.released++ },
      destroy: () => { this.released++ },
    }
  }
  pool() { return { query: this.query, getConnection: async () => this.connection() } }
  writes(): string[] { return this.log.filter(t => /^(INSERT|UPDATE|DELETE)/.test(t)) }
}

/** DV da chave (módulo 11; cada caractere vale ASCII − 48). */
function dv(p43: string): string {
  let sum = 0
  for (let i = 0; i < p43.length; i++) sum += (p43.charCodeAt(p43.length - 1 - i) - 48) * (2 + (i % 8))
  const r = sum % 11
  return r === 0 || r === 1 ? '0' : String(11 - r)
}
/** Chave de 44 de exemplo (CNPJ do exemplo do MOC 7.00), modelo 55. */
export function accessKeyOf(serie: number, number: number, cnf = '48213057'): string {
  const p43 = `41261233009911002506` + '55' + String(serie).padStart(3, '0') + String(number).padStart(9, '0') + '1' + cnf
  return p43 + dv(p43)
}

/** Uma tentativa da NF-e como a leitura publicada a devolve (projeção comum + dhEmi). */
export function attempt(o: {
  invoiceId: number; lifeEvent: number; attempt?: number; serie?: number; number: number; cnf?: string
  environment?: 'H' | 'P'; lastKind: string | null; recorded: boolean; lastDh?: string | null; institutionId?: number
}): any {
  return {
    institutionId: o.institutionId ?? 7, invoiceId: o.invoiceId, terminal: 0, attempt: o.attempt ?? 1, lifeEvent: o.lifeEvent,
    environment: o.environment ?? 'H', accessKey: accessKeyOf(o.serie ?? 1, o.number, o.cnf), authorityRecorded: o.recorded,
    lastQueriedAt: null, createdAt: '2026-12-03 12:00:00', lastEvent: o.lastKind ? 1 : null, lastKind: o.lastKind, lastCode: null,
    lastMessage: null, lastSource: o.lastKind ? 'P' : null, lastDh: o.lastDh === undefined ? '2026-12-03 12:00:05' : o.lastDh,
    lastEventAt: o.lastKind ? '2026-12-03 12:00:06' : null, dhEmission: '2026-12-03 12:00:00',
  }
}
