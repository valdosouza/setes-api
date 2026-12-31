/// <reference types="jest" />
// NFE.E3.P1 (PM-69) — migration 093: as colunas de valor do item passam de `decimal(10,6)` a `DECIMAL(19,6)` (ficha
// projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e3-p1-valor-do-item-inteiro.md, mudança 2; assunções A-1 a A-3). Nada é
// aplicado aqui: o teste lê os arquivos e cerca a FORMA decidida, a classificação de cada `decimal(10,6)` do baseline e o espelho
// no canônico do repositório `sql`. A prova no motor é `scripts/prove-093-order-item-value-precision.ts`.
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'

const SQL = path.join(__dirname, '..', 'migrations', 'sql')
const MIGRATION = path.join(SQL, '093_order_item_value_precision.sql')
const BASELINE = path.join(SQL, '001_baseline.sql')
const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const CANONICAL = path.join(SQL_DIR, '03_schema_cliente_ddl.sql')

const read = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** ENTRAM na 093 (A-1): valor em reais que algum código do ERP web, do setes-sync ou da nfe-api lê ou grava. */
const WIDENED: Record<string, string[]> = {
  tb_order_item: ['unit_value', 'discount_value'],
  tb_order_item_icms: [
    'base_value', 'value', 'base_value_st', 'value_st',
    'withheld_base_value', 'withheld_value', 'withheld_base_value_st', 'withheld_value_st', 'cred_expl_value',
  ],
  tb_order_shipping: ['value'],
  tb_promotion: ['price_tag'],
}

/** FICAM em `decimal(10,6)`, cada uma com o motivo (A-2 e A-3). */
const KEPT: Record<string, string> = {
  'tb_order_item_icms.mva': 'percentual (pMVAST), não valor em reais',
  'tb_ctrl_icms_st.vbc_st_ret': 'nenhum código lê ou grava; vazia',
  'tb_ctrl_icms_st.vicms_substituto': 'nenhum código lê ou grava; vazia',
  'tb_ctrl_icms_st.vicms_st_ret': 'nenhum código lê ou grava; vazia',
  'tb_order_item_detached.unit_value': 'nenhum código lê ou grava; vazia',
  'tb_order_job.cost_value': 'nenhum código lê ou grava; vazia',
  'tb_order_job_scope.value_forecast': 'nenhum código lê ou grava; vazia',
  'tb_order_production_mp.unit_value': 'nenhum código lê ou grava; vazia',
  'tb_stock_reserved.quantity': 'nenhum código lê ou grava; vazia (e é quantidade)',
  'tb_shipping.value': 'nenhum código lê ou grava; vazia',
}

const widenedKeys = Object.entries(WIDENED).flatMap(([table, columns]) => columns.map(c => `${table}.${c}`))

/** As colunas `tabela.coluna` de um tipo, lidas dos CREATE TABLE do baseline. */
function baselineColumnsOf(type: string): string[] {
  const found: string[] = []
  let table = ''
  for (const line of read(BASELINE).split('\n')) {
    const create = /^CREATE TABLE IF NOT EXISTS `([^`]+)`/.exec(line)
    if (create) { table = create[1]; continue }
    const column = /^\s+`([^`]+)`\s+(\S+)/.exec(line)
    if (table && column && column[2].toLowerCase() === type) found.push(`${table}.${column[1]}`)
  }
  return found
}

/** `ALTER TABLE t MODIFY COLUMN c DEF, ...` → a tabela e cada coluna com a definição. */
function parseAlter(statement: string): { table: string; columns: { name: string; definition: string }[] } {
  const head = /^ALTER TABLE `([^`]+)`\s+([\s\S]+)$/.exec(statement)
  if (!head) throw new Error(`comando que não é ALTER TABLE: ${statement.slice(0, 60)}`)
  const columns = head[2].split(/,\s*\n/).map(part => {
    const m = /^MODIFY COLUMN `([^`]+)`\s+(.+)$/.exec(part.trim())
    if (!m) throw new Error(`cláusula que não é MODIFY COLUMN: ${part.trim()}`)
    return { name: m[1], definition: m[2].trim() }
  })
  return { table: head[1], columns }
}

// Com SQL_DIR informado o espelho é OBRIGATÓRIO (arquivo ausente = teste vermelho); sem ele, vale o caminho padrão do repositório irmão.
const withSql = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip

describe('migration 093 — o valor do item cabe inteiro (NFE.E3.P1)', () => {
  const statements = splitStatements(read(MIGRATION))

  it('só alarga: quatro ALTER TABLE ... MODIFY COLUMN, nada de DROP, UPDATE, DELETE, INSERT nem AFTER', () => {
    expect(statements).toHaveLength(4)
    for (const s of statements) {
      expect(s.startsWith('ALTER TABLE `')).toBe(true)
      expect(s).not.toMatch(/\b(DROP|UPDATE|DELETE|INSERT|TRUNCATE|AFTER|FIRST|ADD|CHANGE|RENAME)\b/i)
    }
    expect(statements.map(s => parseAlter(s).table)).toEqual(Object.keys(WIDENED))
  })

  // Aqui só a FORMA: o MODIFY repete a definição inteira da coluna, e por isso pode rodar de novo. Que a segunda aplicação não dá
  // erro nem muda nada é medido no motor, pela prova (`scripts/prove-093-order-item-value-precision.ts`), não por este teste.
  it('as treze colunas da ficha, e só elas, cada uma com a definição inteira DECIMAL(19,6) DEFAULT NULL', () => {
    const got: Record<string, string[]> = {}
    for (const s of statements) {
      const { table, columns } = parseAlter(s)
      for (const c of columns) expect(c.definition).toBe('DECIMAL(19,6) DEFAULT NULL')
      got[table] = columns.map(c => c.name)
    }
    expect(got).toEqual(WIDENED)
    expect(widenedKeys).toHaveLength(13)
    expect(read(MIGRATION).split('\n').filter(l => !l.startsWith('--')).join('\n')).not.toMatch(/`mva`/)
  })

  it('toda coluna alargada era `decimal(10,6) DEFAULT NULL` no baseline, sem comentário a perder', () => {
    const baseline = read(BASELINE)
    for (const [table, columns] of Object.entries(WIDENED)) {
      const start = baseline.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
      expect(start).toBeGreaterThan(-1)
      const create = baseline.slice(start, baseline.indexOf('\n)', start))
      for (const c of columns) expect(create).toMatch(new RegExp('\\n\\s+`' + c + '` decimal\\(10,6\\) DEFAULT NULL,\\n'))
    }
  })

  it('cada `decimal(10,6)` do baseline está classificada: entra na 093 ou fica, com o motivo — coluna nova sem classificação reprova', () => {
    const all = baselineColumnsOf('decimal(10,6)')
    expect(all).toHaveLength(23)
    const kept = Object.keys(KEPT)
    expect(kept.filter(k => widenedKeys.includes(k))).toEqual([])
    expect([...all].sort()).toEqual([...widenedKeys, ...kept].sort())
    for (const reason of Object.values(KEPT)) expect(reason.length).toBeGreaterThan(10)
  })

  it('nenhuma migration depois do baseline mexe no tipo dessas colunas, além da 093', () => {
    const others = fs.readdirSync(SQL).filter(f => f.endsWith('.sql') && !f.startsWith('001_') && !f.startsWith('093_'))
    for (const file of others) {
      for (const s of splitStatements(read(path.join(SQL, file)))) {
        for (const [table, columns] of Object.entries(WIDENED)) {
          if (!new RegExp('ALTER TABLE `' + table + '`').test(s)) continue
          for (const c of columns) expect({ file, hit: new RegExp('(MODIFY|CHANGE)( COLUMN)? `' + c + '`').test(s) }).toEqual({ file, hit: false })
        }
      }
    }
  })

  withSql('o espelho no canônico do `sql` traz os mesmos quatro comandos, depois de tudo o que cria as tabelas', () => {
    const canonical = splitStatements(read(CANONICAL)).map(norm)
    const mirrored = statements.map(norm)
    const positions = mirrored.map(s => canonical.indexOf(s))
    expect(positions.every(p => p >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    for (const s of mirrored) expect(canonical.filter(c => c === s)).toHaveLength(1)
    const lastCreate = canonical.reduce((last, s, i) => (/^CREATE TABLE/.test(s) ? i : last), -1)
    expect(positions[0]).toBeGreaterThan(lastCreate)
  })

  withSql('e SÓ esses quatro: no espelho eles vêm juntos, e nenhum outro comando do canônico mexe no tipo de uma `decimal(10,6)` do baseline', () => {
    const canonical = splitStatements(read(CANONICAL)).map(norm)
    const positions = statements.map(norm).map(s => canonical.indexOf(s))
    expect(positions).toEqual(positions.map((_, i) => positions[0] + i))   // contíguos: nenhum comando estranho no meio do bloco
    const mine = new Set(positions)
    const classified = [...widenedKeys, ...Object.keys(KEPT)].map(k => k.split('.'))
    const strangers: string[] = []
    canonical.forEach((s, i) => {
      if (mine.has(i)) return
      const alter = /^ALTER TABLE `([^`]+)`/.exec(s)
      if (!alter) return
      for (const [table, column] of classified) {
        if (alter[1] === table && new RegExp('(MODIFY|CHANGE)( COLUMN)? `' + column + '`').test(s)) strangers.push(`${table}.${column}`)
      }
    })
    expect(strangers).toEqual([])
  })
})
