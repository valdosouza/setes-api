/// <reference types="jest" />
/**
 * Banco DUBLADO do lote de faturamento da OS (COB.E5.P1 a COB.E5.P3): responde, pelo texto do SQL, às leituras do
 * lote e da transação de `generateInvoice`, para os testes exercitarem o repositório VERDADEIRO pela porta pública
 * (`invoiceOrderBatch`). Os fatos da competência são UMA lista só: o agregado que decide a recusa e o detalhe que a
 * explica leem as mesmas linhas — e cada filtro do WHERE só vale se estiver escrito no SQL. Recusa o que o banco real
 * recusaria ou o que o lote não pode fazer: tabela sem schema (ou de outro schema) e trava pedida pelo pool.
 *
 * A transação vale: o faturamento de uma ordem e o evento dela só existem para as outras conexões quando o COMMIT grava, e
 * o rollback os desfaz. Erro `fatal` mata a conexão, como no mysql2: daí em diante tudo nela falha, até o rollback.
 *
 * Limites: não há concorrência nem tempo — a trava que estoura é o teste que lança pelos ganchos `on…` —, e das gravações só
 * a situação da ordem e o `tb_invoice_event` são guardados.
 *
 * As fronteiras que não são do lote (nota, automação, regra de ISS, IBS/CBS) o teste troca por `jest.mock`.
 */

export const SCHEMA = 'setes_setes'
export const INSTITUTION = 1
export const scope = { schemaName: SCHEMA, institutionId: INSTITUTION, userId: 7 }

/** Uma linha de `tb_contract_item_competence`. */
export interface CompetenceFact {
  tb_institution_id:   number
  tb_order_id:         number
  terminal:            number
  deleted:             'S' | 'N'
  tb_contract_id:      number
  tb_product_id:       number
  competence:          string
  payment_day:         number | null
  tb_payment_types_id: number | null
}

export function fact(over: Partial<CompetenceFact> = {}): CompetenceFact {
  return {
    tb_institution_id: INSTITUTION, tb_order_id: 10, terminal: 0, deleted: 'N',
    tb_contract_id: 51, tb_product_id: 40, competence: '2026-07', payment_day: 5, tb_payment_types_id: 1,
    ...over,
  }
}

export const lockWait = () =>
  Object.assign(new Error('Lock wait timeout exceeded; try restarting transaction'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 })
/** A conexão que caiu: fatal, como o mysql2 a entrega a quem esperava resposta. */
export const connectionLost = () =>
  Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })
export const deadlock = () =>
  Object.assign(new Error('Deadlock found when trying to get lock'), { code: 'ER_LOCK_DEADLOCK', errno: 1213 })

/** Uma linha de `tb_invoice_event`, com as colunas que o INSERT escreveu. */
export type InvoiceEventRow = Record<string, unknown>

/** Uma conexão entregue pelo pool: os `jest.fn` dizem o que foi pedido a ela, e em que ordem. */
type FakeConnection = Record<'beginTransaction' | 'query' | 'commit' | 'rollback' | 'release' | 'destroy', jest.Mock>

/** O que a transação em andamento fez e ainda não gravou. */
interface Uncommitted { invoiced: number[]; events: InvoiceEventRow[] }

const SERVICE_ITEM = { id: 1, productId: 40, quantity: 1, unitValue: 150, discountValue: 0 }

export class ServiceOrderBatchDb {
  facts: CompetenceFact[] = []
  paymentTypes = new Map<number, string>([[1, 'Dinheiro'], [2, 'PIX'], [6, 'Boleto']])
  missingOrders = new Set<number>()
  /** Todo SQL executado, na ordem — pelo pool e pela conexão da transação (`conn` = a posição dela em `connections`). */
  log: { via: 'pool' | 'conn'; sql: string; params: any[]; conn?: number }[] = []
  /** Roda quando a transação pede o lock da institution; lançar = a espera estourou. Recebe a contagem (1, 2, …). */
  onInstitutionLock: (attempt: number) => void = () => {}
  /** Roda quando a transação pede o lock da ordem. */
  onOrderLock: (orderId: number) => void = () => {}
  /** Cliente da ordem, na leitura de antes (`pool`) e na de dentro da transação (`conn`). */
  customerOf: (orderId: number, via: 'pool' | 'conn') => number = () => 263
  /** Roda antes de o pool responder ao DETALHE dos fatos (a leitura sem agregado). */
  onDetailRead: () => void = () => {}
  /** Roda antes de o pool dizer se a ordem existe — a 1ª leitura de cada ordem do lote (COB.E5.P3). */
  onExistsRead: (orderId: number) => void = () => {}
  /** Roda antes de o pool responder às condições da ordem (o agregado dos fatos) — a 2ª leitura (COB.E5.P3). */
  onTermsRead: (orderId: number) => void = () => {}

  /** Roda quando alguém pede uma conexão ao pool; lançar = o banco não atende. Recebe a contagem (1, 2, …). */
  onConnect: (attempt: number) => void = () => {}
  /**
   * Roda no COMMIT, duas vezes (COB.E5.P3). Lançar em `before` = nada foi gravado; em `after` = o banco gravou, e foi a
   * RESPOSTA que se perdeu.
   */
  onCommit: (moment: 'before' | 'after', orderId: number) => void = () => {}
  /** Roda no rollback; recebe a posição da conexão em `connections`. */
  onRollback: (conn: number) => void = () => {}

  commits = 0
  rollbacks = 0
  connections: FakeConnection[] = []
  private connects = 0
  private status = new Map<number, 'F' | 'C'>()
  private events: InvoiceEventRow[] = []

  get institutionLocks(): number {
    return this.log.filter(q => q.via === 'conn' && /tb_institution WHERE id = \? FOR UPDATE/.test(q.sql)).length
  }
  /** Ordens cuja transação chegou ao lock da ordem, na sequência em que chegaram. */
  get orderLocks(): number[] {
    return this.log.filter(q => q.via === 'conn' && /SELECT o\.status/.test(q.sql)).map(q => Number(q.params[0]))
  }

  /** Outra pessoa, por fora do lote: faturou a ordem (com o evento dado) ou cancelou a nota dela no fisco. */
  setElsewhere(orderId: number, status: 'F' | 'C', event?: { event: number; number: string; userId: number; institutionId?: number }): void {
    this.status.set(orderId, status)
    if (event) {
      this.events.push({
        tb_institution_id: event.institutionId ?? INSTITUTION, tb_invoice_id: orderId, terminal: 0, kind: 'E', deleted: 'N',
        event: event.event, number: event.number, tb_user_id: event.userId,
      })
    }
  }

  readonly pool = {
    query: jest.fn(async (sql: string, params: any[] = []) => this.answer('pool', String(sql), params)),
    getConnection: jest.fn(async () => this.connection()),
    on: jest.fn(),
  }

  reset(): void {
    this.facts = []
    this.missingOrders = new Set()
    this.log = []
    this.onInstitutionLock = () => {}
    this.onOrderLock = () => {}
    this.onDetailRead = () => {}
    this.onExistsRead = () => {}
    this.onTermsRead = () => {}
    this.customerOf = () => 263
    this.onConnect = () => {}
    this.onCommit = () => {}
    this.onRollback = () => {}
    this.status = new Map()
    this.events = []
    this.connections = []
    this.connects = 0
    this.commits = 0
    this.rollbacks = 0
  }

  private connection(): FakeConnection {
    this.onConnect(++this.connects)
    const position = this.connections.length
    let tx: Uncommitted = { invoiced: [], events: [] }
    let orderId = 0
    let dead = false
    const alive = async <T>(run: () => T | Promise<T>): Promise<T> => {
      if (dead) throw Object.assign(new Error("Can't add new command when connection is in closed state"), { fatal: true })
      try { return await run() } catch (err) { if ((err as any)?.fatal) dead = true; throw err }
    }
    const conn: FakeConnection = {
      beginTransaction: jest.fn(() => alive(() => { tx = { invoiced: [], events: [] } })),
      query: jest.fn((sql: string, params: any[] = []) => alive(() => {
        if (/SELECT o\.status/.test(sql)) orderId = Number(params[0])
        return this.answer('conn', String(sql), params, position, tx)
      })),
      commit: jest.fn(() => alive(() => {
        this.onCommit('before', orderId)
        for (const id of tx.invoiced) this.status.set(id, 'F')
        this.events.push(...tx.events)
        this.commits++
        this.onCommit('after', orderId)
      })),
      rollback: jest.fn(() => alive(() => { this.onRollback(position); tx = { invoiced: [], events: [] }; this.rollbacks++ })),
      release: jest.fn(), destroy: jest.fn(),
    }
    this.connections.push(conn)
    return conn
  }

  private async answer(
    via: 'pool' | 'conn', sql: string, params: any[], conn?: number, tx: Uncommitted = { invoiced: [], events: [] }
  ): Promise<any> {
    this.log.push({ via, sql, params, conn })
    for (const [, table] of sql.matchAll(/\b(?:FROM|JOIN|INTO|(?<!KEY )(?<!FOR )UPDATE)\s+(\S+)/g)) {
      if (!table.startsWith(`\`${SCHEMA}\`.`) && !table.startsWith('setes_central.')) throw new Error(`Tabela fora do schema do cliente: ${table}`)
    }
    if (via === 'pool' && /FOR UPDATE/.test(sql)) throw new Error('Trava pedida pelo pool, fora de transação')
    if (/tb_contract_item_competence comp/.test(sql)) return [this.competence(via, sql, params)]
    if (/FROM setes_central\.tb_payment_types/.test(sql)) {
      return [params.filter(id => this.paymentTypes.has(id)).map(id => ({ id, description: this.paymentTypes.get(id), kind: 'O' }))]
    }
    if (/tb_institution WHERE id = \? FOR UPDATE/.test(sql)) { this.onInstitutionLock(this.institutionLocks); return [[{ id: params[0] }]] }
    if (/SELECT o\.status/.test(sql)) {
      const id = Number(params[0])
      this.onOrderLock(id)
      return [this.missingOrders.has(id) ? [] : [{ status: this.status.get(id) ?? 'A' }]]
    }
    if (/tb_invoice_event/.test(sql)) return [this.invoiceEvent(sql, params, tx)]
    if (/SELECT 1 FROM .*tb_service_order/.test(sql)) { this.onExistsRead(Number(params[0])); return [this.missingOrders.has(Number(params[0])) ? [] : [{ 1: 1 }]] }
    if (/AS itemsQtde/.test(sql)) return [[{ itemsQtde: 1, productQtde: 1, productValue: 150, discountValue: 0 }]]
    if (/COUNT\(\*\) AS n/.test(sql)) return [[{ n: /LEFT JOIN/.test(sql) ? 0 : 1 }]]
    if (/tb_customer_id AS customerId/.test(sql)) return [[{ customerId: this.customerOf(Number(params[0]), via) }]]
    if (/SELECT DISTINCT i\.tb_product_id/.test(sql)) return [[{ productId: 40, description: 'Suporte mensal' }]]
    if (/SELECT i\.id, i\.tb_product_id/.test(sql)) return [[SERVICE_ITEM]]
    if (/SET status = 'F'/.test(sql)) tx.invoiced.push(Number(params[0]))
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return [{ affectedRows: 1 }]
    throw new Error(`SQL sem resposta no banco dublado: ${sql}`)
  }

  /** `tb_invoice_event` como `insertInvoiceEvent` a usa: o próximo número, o INSERT e a leitura por igualdades. */
  private invoiceEvent(sql: string, params: any[], tx: Uncommitted): any {
    const insert = /\(([^)]*)\)\s*VALUES\s*\(([\s\S]*)\)/.exec(sql)
    if (insert) {
      const values = [...params]
      const literals = insert[2].split(',').map(v => v.trim())
      tx.events.push(Object.fromEntries(insert[1].split(',').map((col, i) =>
        [col.trim(), literals[i] === '?' ? values.shift() : literals[i].replace(/^'|'$/g, '')])))
      return { affectedRows: 1 }
    }
    const values = [...params]
    const wanted = [...sql.slice(sql.indexOf('WHERE')).matchAll(/(\w+) = (\?|'[^']*'|\d+)/g)]
      .map(m => [m[1], m[2] === '?' ? values.shift() : m[2].replace(/'/g, '')] as const)
    const rows = this.events.filter(e => wanted.every(([col, v]) => String(e[col]) === String(v)))
    return /MAX\(event\)/.test(sql) ? [{ nextEvent: Math.max(0, ...rows.map(e => Number(e.event))) + 1 }] : rows
  }

  private competence(via: 'pool' | 'conn', sql: string, params: any[]): any[] {
    // só filtra pelo que o SQL pede: coluna = ? (na ordem dos parâmetros), terminal = 0 e deleted = 'N'
    const bound = [...sql.matchAll(/comp\.(\w+) = \?/g)].map((m, i) => [m[1], params[i]] as const)
    const rows = this.facts.filter(f =>
      bound.every(([col, value]) => (f as any)[col] === value)
      && (!/comp\.terminal = 0/.test(sql) || f.terminal === 0)
      && (!/comp\.deleted = 'N'/.test(sql) || f.deleted === 'N'))

    if (/COUNT\(DISTINCT/.test(sql)) {
      if (via === 'pool') this.onTermsRead(Number(bound.find(([col]) => col === 'tb_order_id')![1]))
      const days = new Set(rows.map(r => r.payment_day).filter(d => d !== null))
      const types = rows.map(r => r.tb_payment_types_id).filter((t): t is number => t !== null)
      return [{
        competence: rows.length ? rows.map(r => r.competence).sort().pop() : null,
        dias: days.size, paymentDay: days.size ? Math.min(...[...days].map(Number)) : null,
        formas: new Set(types).size, contratos: rows.length, comForma: types.length,
        paymentTypeId: types.length ? Math.min(...types) : null,
      }]
    }

    if (via === 'pool') this.onDetailRead()
    const selected = [...sql.slice(0, sql.indexOf('FROM')).matchAll(/comp\.(\w+)(?:\s+AS (\w+))?/g)]
      .map(m => ({ col: m[1], as: m[2] ?? m[1] }))
    const order = [...(sql.split(/ORDER BY/)[1] ?? '').matchAll(/comp\.(\w+)(\s+DESC)?/g)].map(m => [m[1], m[2] ? -1 : 1] as const)
    const sorted = [...rows].sort((a: any, b: any) => {
      for (const [col, dir] of order) {
        if (a[col] === b[col]) continue
        if (a[col] === null) return -dir                     // NULL primeiro, como no MariaDB
        if (b[col] === null) return dir
        return a[col] < b[col] ? -dir : dir
      }
      return 0
    })
    const out = sorted.map((r: any) => Object.fromEntries(selected.map(s => [s.as, r[s.col]])))
    if (!/SELECT DISTINCT/.test(sql)) return out
    const seen = new Set<string>()
    return out.filter(r => { const k = JSON.stringify(r); return seen.has(k) ? false : (seen.add(k), true) })
  }
}
