/// <reference types="jest" />
/**
 * Banco DUBLADO dos lotes de boleto (COB.E7.P1): responde, pelo texto do SQL, ao que a emissão e o registro VERDADEIROS
 * (`issueBankSlip`, `registerBankSlip`) leem e gravam, para os testes entrarem pela rota. INSERT e UPDATE são lidos do
 * próprio SQL, coluna por coluna; recusa o que o banco real recusaria: tabela sem schema (ou de outro) e trava pelo pool.
 *
 * A transação vale: o que uma conexão grava só existe para as outras no COMMIT, e o rollback o desfaz. Erro `fatal` mata a
 * conexão, como no mysql2: daí em diante tudo nela falha, até o rollback.
 *
 * Limites: a trava não segura ninguém (a que estoura é o teste que lança pelo gancho) e não há retrato de leitura: cada
 * consulta vê o gravado mais o da própria transação. Concorrência de verdade se prova no MariaDB, no gate.
 */
export const SCHEMA = 'setes_setes'
export const INSTITUTION = 1

export const lockWait = () =>
  Object.assign(new Error('Lock wait timeout exceeded; try restarting transaction'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 })
/** A conexão que caiu: fatal, como o mysql2 a entrega a quem esperava resposta. */
export const connectionLost = () =>
  Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })
export const deadlock = () =>
  Object.assign(new Error('Deadlock found when trying to get lock'), { code: 'ER_LOCK_DEADLOCK', errno: 1213 })

type Row = Record<string, any>
type Table = 'tb_bank_charge_agreement' | 'tb_financial' | 'tb_bank_slip' | 'tb_bank_slip_title' | 'tb_bank_slip_event'
  | 'tb_bank_slip_registration' | 'tb_bank_slip_registration_event'
type Tables = Record<Table, Row[]>
type Write = (t: Tables) => void
type FakeConnection = Record<'beginTransaction' | 'query' | 'commit' | 'rollback' | 'release' | 'destroy', jest.Mock>

/** Um título a receber: o `tb_financial` mais o que vem das tabelas ao lado dele. */
export interface TitleSeed {
  orderId: number; parcel?: number; value?: number; paid?: number; dtExpiration?: string | null
  paymentTypeId?: number; operation?: 'C' | 'D'; customerId?: number
}

/** Um boleto já emitido. O nosso número é o id, se não vier outro. */
export interface SlipSeed {
  id: number; ourNumber?: string; value?: number; dtExpiration?: string; bankAccountId?: number; customerId?: number
  /** O último evento do boleto (E = aberto). */
  last?: 'E' | 'L' | 'C'
}
/** Uma tentativa de registro: há quantos minutos, e as vozes do banco, na ordem. */
export interface RegistrationSeed {
  slipId: number; attempt?: number; environment?: 'S' | 'P'; requestCode?: string | null; minutesAgo?: number; kinds?: string[]
}

const empty = (): Tables => ({
  tb_bank_charge_agreement: [], tb_financial: [], tb_bank_slip: [], tb_bank_slip_title: [], tb_bank_slip_event: [],
  tb_bank_slip_registration: [], tb_bank_slip_registration_event: [],
})
/** A `uk_bank_slip_registration_request` das migrations: o mesmo código do banco nunca fica em duas tentativas da empresa. */
const assertUniqueRequestCode = (t: Tables) => {
  const codes = t.tb_bank_slip_registration.filter(r => r.request_code != null).map(r => `${r.tb_institution_id}-${r.request_code}`)
  const twice = codes.find((c, i) => codes.indexOf(c) !== i)
  if (twice) throw Object.assign(new Error(`Duplicate entry '${twice}' for key 'uk_bank_slip_registration_request'`), { code: 'ER_DUP_ENTRY', errno: 1062 })
}
/** Instante do banco de dados: UTC, 'AAAA-MM-DD HH:MM:SS'. */
const stamp = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')

export class BankSlipBatchDb {
  private data: Tables = empty()
  /** Formas de boleto habilitadas da empresa. */
  slipTypes: { id: number; description: string }[] = [{ id: 6, description: 'Boleto' }]
  /** Canal API por conta corrente; conta sem canal não tem entrada. */
  channels = new Map<number, { environment: 'S' | 'P'; clientId: string | null; active: 'S' | 'N' }>()
  /** Todo SQL executado, na ordem (`conn` = a posição da conexão em `connections`; sem ele, pelo pool). */
  log: { sql: string; params: any[]; conn?: number }[] = []
  connections: FakeConnection[] = []
  private returnedOpen: string[] = []
  commits = 0
  private connects = 0

  /** Roda quando alguém pede uma conexão ao pool; lançar = o banco não atende. Recebe a contagem (1, 2, …). */
  onConnect: (attempt: number) => void = () => {}
  /** Roda antes de cada SQL; lançar = o banco recusou ou a conexão caiu. */
  onQuery: (sql: string, params: any[], conn?: number) => void = () => {}
  /** Roda no COMMIT, duas vezes. Lançar em `before` = nada foi gravado; em `after` = gravou, e foi a RESPOSTA que se perdeu. */
  onCommit: (moment: 'before' | 'after', conn: number) => void = () => {}

  readonly pool = {
    query: jest.fn(async (sql: string, params: any[] = []) => this.answer(String(sql), params, () => this.data)),
    getConnection: jest.fn(async () => this.connection()),
    on: jest.fn(),
  }

  reset(): void {
    this.data = empty()
    this.data.tb_bank_charge_agreement.push({
      id: 3, tb_institution_id: INSTITUTION, tb_bank_account_id: 3, tb_bank_charge_kind_id: 1, active: 'S', our_number_next: 1000, deleted: 'N',
    })
    this.slipTypes = [{ id: 6, description: 'Boleto' }]
    this.channels = new Map([[3, { environment: 'P', clientId: 'app-1', active: 'S' }]])
    this.log = []
    this.connections = []
    this.returnedOpen = []
    this.commits = 0
    this.connects = 0
    this.onConnect = () => {}
    this.onQuery = () => {}
    this.onCommit = () => {}
  }

  title(t: TitleSeed): this {
    this.data.tb_financial.push({
      tb_institution_id: INSTITUTION, tb_order_id: t.orderId, terminal: 0, parcel: t.parcel ?? 1, deleted: 'N',
      tag_value: t.value ?? 100, dt_expiration: t.dtExpiration === undefined ? '2099-02-10' : t.dtExpiration,
      tb_payment_types_id: t.paymentTypeId ?? 6,
      paid: t.paid ?? 0, operation: t.operation ?? 'C', customerId: t.customerId ?? 263,
    })
    return this
  }

  slip(b: SlipSeed): this {
    const audit = { tb_institution_id: INSTITUTION, deleted: 'N' }
    this.data.tb_bank_slip.push({
      ...audit, id: b.id, tb_bank_account_id: b.bankAccountId ?? 3, our_number: b.ourNumber ?? String(b.id), value: b.value ?? 100,
      dt_expiration: b.dtExpiration ?? '2099-02-10',
    })
    this.data.tb_bank_slip_title.push({ ...audit, tb_bank_slip_id: b.id, tb_order_id: b.id, terminal: 0, parcel: 1, value: b.value ?? 100, customerId: b.customerId ?? 900 })
    this.data.tb_bank_slip_event.push({ ...audit, tb_bank_slip_id: b.id, event: 1, kind: 'E' })
    if (b.last && b.last !== 'E') this.data.tb_bank_slip_event.push({ ...audit, tb_bank_slip_id: b.id, event: 2, kind: b.last })
    return this
  }

  registration(r: RegistrationSeed): this {
    const key = { tb_institution_id: INSTITUTION, tb_bank_slip_id: r.slipId, attempt: r.attempt ?? 1, deleted: 'N' }
    this.data.tb_bank_slip_registration.push({
      ...key, environment: r.environment ?? 'P', request_code: r.requestCode ?? null, created_at: stamp(Date.now() - (r.minutesAgo ?? 30) * 60_000),
    })
    ;(r.kinds ?? []).forEach((kind, i) => this.data.tb_bank_slip_registration_event.push({ ...key, event: i + 1, kind, bank_status: null, dt_bank_status: null, slip_event: 1 }))
    return this
  }

  /** As tentativas de um boleto, com as vozes de cada uma: `[[1, 'F'], [2, 'S']]`. */
  attemptsOf(slipId: number): [number, string][] {
    return this.data.tb_bank_slip_registration.filter(r => r.tb_bank_slip_id === slipId).map(r => [r.attempt, this.kindsOf(this.data, slipId, r.attempt).map(e => e.kind).join('')])
  }
  private kindsOf(t: Tables, slipId: number, attempt: number): Row[] {
    return t.tb_bank_slip_registration_event.filter(e => e.tb_bank_slip_id === slipId && e.attempt === attempt).sort((a, b) => a.event - b.event)
  }

  /** O que está GRAVADO, para conferir o efeito (cópia). */
  rows(table: Table): Row[] { return structuredClone(this.data[table]) }
  /** Edita o gravado por fora: o que outra pessoa fez. */
  edit(table: Table, fn: (rows: Row[]) => void): void { fn(this.data[table]) }
  /** Boletos vigentes de um título (último evento que não é L nem C). */
  openSlipsOf(orderId: number, parcel = 1): number[] {
    return this.data.tb_bank_slip_title.filter(t => t.tb_order_id === orderId && t.parcel === parcel)
      .map(t => t.tb_bank_slip_id).filter(id => !['L', 'C'].includes(this.lastEvent(this.data, id)?.kind))
  }

  /** Conexões que o código não devolveu direito ao pool; todo teste termina com isto vazio. */
  badReturns(): string[] {
    const count = (c: FakeConnection) => c.release.mock.calls.length + c.destroy.mock.calls.length
    return [...this.returnedOpen, ...this.connections.flatMap((c, i) => (count(c) === 1 ? [] : [`conexão ${i}: devolvida ${count(c)} vezes`]))]
  }

  private connection(): FakeConnection {
    this.onConnect(++this.connects)
    const position = this.connections.length
    let open = false
    let writes: Write[] = []
    const savepoints = new Map<string, number>()
    let dead = false
    const view = (): Tables => { if (!writes.length) return this.data; const t = structuredClone(this.data); for (const w of writes) w(t); return t }
    const alive = async <T>(run: () => T | Promise<T>): Promise<T> => {
      if (dead) throw Object.assign(new Error("Can't add new command when connection is in closed state"), { fatal: true })
      try { return await run() } catch (err) { if ((err as any)?.fatal) dead = true; throw err }
    }
    const conn: FakeConnection = {
      beginTransaction: jest.fn(() => alive(() => { writes = []; open = true })),
      query: jest.fn((sql: string, params: any[] = []) => alive(() => {
        const point = /^(ROLLBACK TO )?SAVEPOINT (\w+)$/.exec(String(sql))
        if (point?.[1]) { writes = writes.slice(0, savepoints.get(point[2])); return [{}] }
        if (point) { savepoints.set(point[2], writes.length); return [{}] }
        return this.answer(String(sql), params, view, position, w => { writes.push(w) })
      })),
      commit: jest.fn(() => alive(() => {
        this.onCommit('before', position)
        for (const w of writes) w(this.data)
        writes = []
        open = false
        this.commits++
        this.onCommit('after', position)
      })),
      rollback: jest.fn(() => alive(() => { writes = []; open = false })),
      release: jest.fn(() => { if (open) this.returnedOpen.push(`conexão ${position}: devolvida com a transação aberta`) }),
      destroy: jest.fn(),
    }
    this.connections.push(conn)
    return conn
  }

  private lastEvent(t: Tables, slipId: number): Row | undefined {
    return t.tb_bank_slip_event.filter(e => e.tb_bank_slip_id === slipId).sort((a, b) => b.event - a.event)[0]
  }

  private async answer(
    sql: string, params: any[], view: () => Tables, conn?: number, write?: (w: Write) => void
  ): Promise<any> {
    this.log.push({ sql, params, conn })
    for (const [, table] of sql.matchAll(/\b(?:FROM|JOIN|INTO|(?<!KEY )(?<!FOR )UPDATE)\s+(?!\()(\S+)/g)) {
      if (!table.startsWith(`\`${SCHEMA}\`.`) && !table.startsWith('setes_central.')) throw new Error(`Tabela fora do schema do cliente: ${table}`)
    }
    if (conn === undefined && /FOR UPDATE/.test(sql)) throw new Error('Trava pedida pelo pool, fora de transação')
    this.onQuery(sql, params, conn)
    if (/^\s*INSERT/.test(sql)) { write!(this.insert(sql, params)); return [{ affectedRows: 1 }] }
    if (/^\s*UPDATE/.test(sql)) {
      const w = this.update(sql, params)
      const after = structuredClone(view())
      w(after)
      assertUniqueRequestCode(after)
      write!(w)
      return [{ affectedRows: 1 }]
    }
    return [this.select(sql, params, view())]
  }

  /** INSERT … VALUES lido do próprio SQL: a coluna sem valor, ou o valor sem coluna, aparece no teste. */
  private insert(sql: string, params: any[]): Write {
    const m = /INSERT INTO `\w+`\.(\w+)\s*\(([^)]*)\)\s*VALUES\s*\(([\s\S]*)\)\s*$/.exec(sql)
    if (!m) throw new Error(`INSERT que o banco dublado não lê: ${sql}`)
    const values = [...params]
    const cols = m[2].split(',').map(c => c.trim())
    const exprs = m[3].replace(/NOW\(\)/g, 'NOW').split(',').map(v => v.trim())
    if (cols.length !== exprs.length) throw new Error(`INSERT com ${cols.length} colunas e ${exprs.length} valores: ${m[1]}`)
    const row = Object.fromEntries(cols.map((col, i) => [col, this.value(exprs[i], values)]))
    if (values.length) throw new Error(`INSERT com parâmetro sobrando: ${m[1]}`)
    return t => { t[m[1] as Table].push({ ...row }) }
  }

  private update(sql: string, params: any[]): Write {
    const m = /UPDATE `\w+`\.(\w+)\s+SET ([\s\S]*?)\s+WHERE ([\s\S]*)$/.exec(sql)
    if (!m) throw new Error(`UPDATE que o banco dublado não lê: ${sql}`)
    const values = [...params]
    const sets = m[2].split(/,(?![^(]*\))/).map(s => {
      const [, col, expr] = /^\s*(\w+)\s*=\s*([\s\S]*?)\s*$/.exec(s)!
      if (/^\w+ \+ 1$/.test(expr)) return (r: Row) => { r[col] = Number(r[col]) + 1 }
      const keep = /^COALESCE\((\w+|\?),\s*(\w+|\?)\)$/.exec(expr)
      if (keep) {
        const v = values.shift()
        return keep[1] === '?' ? (r: Row) => { r[col] = v ?? r[keep[2]] } : (r: Row) => { r[col] = r[keep[1]] ?? v }
      }
      const v = this.value(expr.replace('NOW()', 'NOW'), values)
      return (r: Row) => { r[col] = v }
    })
    const match = this.where(m[3], values)
    return t => { for (const r of t[m[1] as Table].filter(match)) for (const set of sets) set(r) }
  }

  private value(expr: string, values: any[]): any {
    if (expr === '?') { if (!values.length) throw new Error('parâmetro faltando'); return values.shift() }
    if (expr === 'NOW') return stamp()
    if (expr === 'NULL') return null
    return /^'.*'$/.test(expr) ? expr.slice(1, -1) : Number(expr)
  }

  /** WHERE de igualdades, na ordem em que estão escritas; condição que ele não conhece derruba o teste. */
  private where(text: string, values: any[]): (r: Row) => boolean {
    const conds = text.replace(/\s+FOR UPDATE\s*$/, '').replace(/\s+ORDER BY[\s\S]*$/, '').split(/\s+AND\s+/).map(c => {
      const isNull = /^\s*(\w+) IS NULL\s*$/.exec(c)
      if (isNull) return (r: Row) => r[isNull[1]] == null
      const m = /^\s*(?:\w+\.)?(\w+)\s*=\s*(\?|'[^']*'|\d+)\s*$/.exec(c)
      if (!m) throw new Error(`condição que o banco dublado não conhece: ${c}`)
      const v = this.value(m[2], values)
      return (r: Row) => String(r[m[1]]) === String(v)
    })
    return r => conds.every(c => c(r))
  }

  private select(sql: string, params: any[], t: Tables): any[] {
    const s = `\`${SCHEMA}\`.`
    const from = (table: string) => sql.includes(`FROM ${s}${table}`)
    const wanted = () => this.where(sql.slice(sql.lastIndexOf('WHERE') + 5), [...params])

    if (from('tb_bank_charge_agreement a')) {
      return t.tb_bank_charge_agreement.filter(wanted()).map(a => ({
        id: a.id, bankAccountId: a.tb_bank_account_id, chargeKindId: a.tb_bank_charge_kind_id, active: a.active, ourNumberNext: a.our_number_next,
      }))
    }
    if (/SELECT 1 FROM `\w+`\.tb_bank_account\s/.test(sql)) return [{ 1: 1 }]
    if (from('tb_institution_has_payment_types')) {
      const one = /tb_payment_types_id (?:= \?|IN \(\?\))/.test(sql) ? Number(params[1]) : null
      return this.slipTypes.filter(p => one === null || p.id === one).map(p => ({ ...p, kind: 'B', maxParcels: 1 }))
    }
    if (from('tb_financial_payment p') && !from('tb_financial f')) {
      const [institution, orderId, parcel] = params
      return [{ principalPaid: t.tb_financial.find(f => f.tb_institution_id === institution && f.tb_order_id === orderId && f.parcel === parcel)?.paid ?? 0 }]
    }
    if (from('tb_financial f')) {
      const [institution, orderId, parcel] = params
      return t.tb_financial.filter(f => f.tb_institution_id === institution && f.tb_order_id === orderId && f.parcel === parcel && f.deleted === 'N')
        .map(f => ({
          orderId: f.tb_order_id, parcel: f.parcel, tagValue: f.tag_value, paymentTypeId: f.tb_payment_types_id,
          dtExpiration: f.dt_expiration, operation: f.operation, customerId: f.customerId, principalPaid: f.paid,
        }))
    }
    if (/SELECT bs\.id, [\s\S]* AS lastKind/.test(sql)) {
      const [institution, orderId, parcel] = params
      return t.tb_bank_slip_title.filter(l => l.tb_institution_id === institution && l.tb_order_id === orderId && l.parcel === parcel)
        .map(l => ({ id: l.tb_bank_slip_id, lastKind: this.lastEvent(t, l.tb_bank_slip_id)?.kind ?? null }))
    }
    if (/AS nextId/.test(sql)) return [{ nextId: Math.max(0, ...t.tb_bank_slip.map(b => b.id)) + 1 }]
    if (/AS nextEvent/.test(sql)) {
      return [{ nextEvent: Math.max(0, ...t.tb_bank_slip_event.filter(e => e.tb_bank_slip_id === params[1]).map(e => e.event)) + 1 }]
    }
    if (from('tb_bank_account_channel c')) {
      const c = this.channels.get(Number(params[0]))
      return c ? [{ bankAccountId: params[0], institutionId: params[1], ...c, inboundToken: 'token-de-entrada', bankNumber: '077', accountNumber: '123', accountNumberDv: '4' }] : []
    }
    if (from('tb_bank_slip_registration r')) {
      const all = t.tb_bank_slip_registration.map(r => {
        const last = this.kindsOf(t, r.tb_bank_slip_id, r.attempt).pop()
        return {
          institutionId: r.tb_institution_id, slipId: r.tb_bank_slip_id, attempt: r.attempt, environment: r.environment,
          requestCode: r.request_code, createdAt: r.created_at, lastEvent: last?.event ?? null, lastKind: last?.kind ?? null,
          lastBankStatus: last?.bank_status ?? null, lastDtBankStatus: last?.dt_bank_status ?? null,
        }
      })
      // as duas listas da consulta em bloco: os envios interrompidos, e os vivos a consultar (destes, aqui, nenhum está na vez)
      if (/r\.request_code IS NULL AND le\.event IS NULL/.test(sql)) {
        return all.filter(r => r.requestCode == null && r.lastEvent == null && r.createdAt < stamp(Date.now() - Number(params[1]) * 60_000))
      }
      if (/r\.request_code IS NOT NULL/.test(sql)) return []
      return all.filter(r => r.slipId === params[1]).sort((x, y) => y.attempt - x.attempt).slice(0, 1)
    }
    const voices = () => t.tb_bank_slip_registration_event.filter(e => e.tb_bank_slip_id === params[1])
    if (/SELECT COUNT\(\*\) AS n FROM/.test(sql) && from('tb_bank_slip_registration_event')) {
      if (/slip_event IS NULL/.test(sql)) return [{ n: voices().filter(e => ['R', 'C', 'V'].includes(e.kind) && e.slip_event == null).length }]
      return [{ n: voices().filter(e => e.attempt === params[2] && e.kind === params[3] && (params.length === 4 ? e.dt_bank_status == null : params.slice(4).includes(e.dt_bank_status))).length }]
    }
    if (/AS next FROM/.test(sql)) {
      const rows = from('tb_bank_slip_registration_event') ? voices().filter(e => e.attempt === params[2]).map(e => e.event)
        : t.tb_bank_slip_registration.filter(r => r.tb_bank_slip_id === params[1]).map(r => r.attempt)
      return [{ next: Math.max(0, ...rows) + 1 }]
    }
    if (/SELECT request_code AS requestCode/.test(sql)) {
      return t.tb_bank_slip_registration.filter(r => r.tb_bank_slip_id === params[1] && r.request_code).map(r => ({ requestCode: r.request_code }))
    }
    if (/FROM setes_central\.tb_state/.test(sql)) return [{ abbreviation: 'PR' }]
    if (/ AS entityId/.test(sql)) return t.tb_bank_slip_title.filter(l => l.tb_bank_slip_id === params[1]).map(l => ({ entityId: l.customerId }))
    if (/SELECT event, kind, settled_code/.test(sql)) {
      const last = this.lastEvent(t, Number(params[1]))
      return last ? [{ event: last.event, kind: last.kind, settledCode: last.settled_code ?? null }] : []
    }
    // as baixas de uma liquidação: aqui não há nenhuma, quem as desfaz tem os testes dela
    if (/FROM `\w+`\.tb_financial_payment\s+WHERE[\s\S]*settled_code = \?/.test(sql)) return []
    if (from('tb_bank_slip bs') || from('tb_bank_slip WHERE')) {
      return t.tb_bank_slip.filter(wanted()).map(b => ({ id: b.id, bankAccountId: b.tb_bank_account_id, ourNumber: b.our_number, value: b.value, dtExpiration: b.dt_expiration }))
    }
    if (from('tb_bank_slip_title')) {
      return t.tb_bank_slip_title.filter(wanted()).map(l => ({ orderId: l.tb_order_id, parcel: l.parcel, value: l.value }))
    }
    throw new Error(`SQL sem resposta no banco dublado: ${sql}`)
  }
}
