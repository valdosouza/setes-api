/// <reference types="jest" />
// IBS.E9.P2 — CERCA do ato da conferência (ficha projetos/setes-api/SUBJECT/FATURAMENTO/ficha-ibs-e9-p2-conferencia-titulos-nfse.md,
// suposição A-5): `tb_invoice_title_check_act` é SÓ INSERT. A conta do app tem DML no schema inteiro e o MariaDB 10.4 não revoga
// por tabela (`tenant-grant.ts`), então a garantia é desta cerca: nenhum UPDATE, DELETE, REPLACE ou TRUNCATE da tabela em src/,
// scripts/ e nas migrations; o INSERT só na peça @shared/service-title-check; e o cancelamento da nota não a cita (o ato é o
// histórico da tentativa e fica). Limite conhecido, o mesmo da cerca D-IB71: tabela por VARIÁVEL (`${table}`) não é vista.
import fs from 'fs'
import path from 'path'
import { splitStatements } from '../migrations/runner'

const ROOT = path.join(__dirname, '..', '..')
const SRC = path.join(ROOT, 'src')
const SCRIPTS = path.join(ROOT, 'scripts')
const MIGRATIONS = path.join(SRC, 'migrations', 'sql')
const WRITER_DIR = path.join(SRC, 'shared', 'service-title-check')
const CANCEL = path.join(SRC, 'shared', 'invoice', 'invoice-cancel.ts')
const TABLE = /tb_invoice_title_check_act(?![_a-z0-9])/
const CHANGE = /\b(UPDATE|DELETE|REPLACE|TRUNCATE)\b/i
const INSERT = /\bINSERT\b/i

function tsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : tsFiles(p)
    return e.name.endsWith('.ts') ? [p] : []
  })
}

/** Chamadas `.query(…)`/`.execute(…)` (SQL + parâmetros, até a próxima chamada) que citam a tabela e casam `verb`. */
function callsOn(text: string, verb: RegExp): string[] {
  const found: string[] = []
  const call = /\.(query|execute)(?:<[^>]*>)?\s*\(/g
  for (let m = call.exec(text); m; m = call.exec(text)) {
    const rest = text.slice(m.index + 6)
    const nextRel = rest.search(/\.(query|execute)(?:<[^>]*>)?\s*\(/)
    const window = text.slice(m.index, Math.min(nextRel < 0 ? text.length : m.index + 6 + nextRel, m.index + 3000))
    if (TABLE.test(window) && verb.test(window)) found.push(window.slice(0, 90).replace(/\s+/g, ' '))
  }
  return found
}

describe('cerca do ato da conferência — só INSERT (A-5)', () => {
  const files = [...tsFiles(SRC), ...tsFiles(SCRIPTS)]

  it('nenhum código de src/ ou scripts/ faz UPDATE, DELETE, REPLACE ou TRUNCATE da tabela', () => {
    const offenders = files.flatMap(f => callsOn(fs.readFileSync(f, 'utf8'), CHANGE).map(w => `${path.relative(ROOT, f)}: ${w}`))
    expect(offenders).toEqual([])
  })

  it('o INSERT só existe na peça @shared/service-title-check', () => {
    const offenders = files
      .filter(f => !f.startsWith(WRITER_DIR + path.sep))
      .flatMap(f => callsOn(fs.readFileSync(f, 'utf8'), INSERT).map(w => `${path.relative(ROOT, f)}: ${w}`))
    expect(offenders).toEqual([])
  })

  it('nenhuma migration .sql escreve na tabela (a 092 só a cria)', () => {
    const offenders = fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).flatMap(f =>
      splitStatements(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'))
        .filter(st => /^\s*(INSERT|REPLACE|UPDATE|DELETE|TRUNCATE)\b/i.test(st) && TABLE.test(st))
        .map(st => `${f}: ${st.slice(0, 90).replace(/\s+/g, ' ')}`))
    expect(offenders).toEqual([])
  })

  it('o cancelamento da nota não cita a tabela: o ato fica como histórico da tentativa', () => {
    expect(TABLE.test(fs.readFileSync(CANCEL, 'utf8'))).toBe(false)
  })

  it('a cerca pega a forma que deve recusar (prova da própria cerca)', () => {
    expect(callsOn("await conn.query(`UPDATE ${s}.tb_invoice_title_check_act SET deleted = 'S'`, [x])", CHANGE)).toHaveLength(1)
    expect(callsOn('await conn.query(`DELETE FROM tb_invoice_title_check_act WHERE 1`)', CHANGE)).toHaveLength(1)
    expect(callsOn('await conn.query(`INSERT INTO tb_invoice_title_check_act (a) VALUES (?)`, [1])', INSERT)).toHaveLength(1)
    expect(callsOn('await conn.query(`UPDATE tb_invoice_title_check_act_other SET x = 1`)', CHANGE)).toHaveLength(0)
  })
})
