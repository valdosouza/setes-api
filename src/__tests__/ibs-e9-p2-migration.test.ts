/// <reference types="jest" />
// IBS.E9.P2 — migration 092: o ATO da conferência dos títulos da NFS-e (ficha projetos/setes-api/SUBJECT/FATURAMENTO/
// ficha-ibs-e9-p2-conferencia-titulos-nfse.md, mudança 2; D-IB148, D-IB150, A-2, A-5). Nada é aplicado aqui: o teste lê os
// arquivos e cerca a FORMA decidida, e o espelho no canônico do repositório `sql`.
import fs from 'fs'
import path from 'path'

const MIGRATION = path.join(__dirname, '..', 'migrations', 'sql', '092_invoice_title_check_act.sql')
const SQL_DIR = path.resolve(process.env.SQL_DIR ?? path.join(__dirname, '../../../sql'))
const CANONICAL = path.join(SQL_DIR, '03_schema_cliente_ddl.sql')
const TABLE = 'tb_invoice_title_check_act'

const sqlOf = (file: string): string =>
  fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(l => !l.trim().startsWith('--')).join('\n')

function createOf(sql: string, table: string): string {
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS \`${table}\``)
  if (start < 0) throw new Error(`CREATE TABLE de ${table} não achado`)
  return sql.slice(start, sql.indexOf(';', start) + 1)
}

const columnsOf = (create: string): string[] =>
  create.split('\n').map(l => l.trim()).filter(l => l.startsWith('`')).map(l => l.slice(1, l.indexOf('`', 1)))

const COLUMNS = [
  'tb_institution_id', 'tb_invoice_id', 'terminal', 'attempt', 'life_event', 'act_kind',
  'total_invoice_value', 'ibs_total_value', 'cbs_value', 'erp_net_value', 'complements_value', 'difference_value',
  'complement_parcel', 'tb_user_id', 'created_at', 'updated_at', 'deleted',
]
// Com SQL_DIR informado o espelho é OBRIGATÓRIO (arquivo ausente = teste vermelho); sem ele, vale o caminho padrão do repositório irmão.
const withSql = process.env.SQL_DIR || fs.existsSync(CANONICAL) ? it : it.skip

describe('migration 092 — ato da conferência dos títulos da NFS-e', () => {
  const sql = sqlOf(MIGRATION)
  const create = createOf(sql, TABLE)

  it('é re-executável e só cria: um CREATE TABLE IF NOT EXISTS, nada de DROP, UPDATE, DELETE ou INSERT', () => {
    const statements = sql.split(';').map(s => s.trim()).filter(Boolean)
    expect(statements).toHaveLength(1)
    expect(statements[0].startsWith(`CREATE TABLE IF NOT EXISTS \`${TABLE}\``)).toBe(true)
    expect(sql).not.toMatch(/DROP |TRUNCATE|DELETE FROM|^\s*UPDATE |INSERT INTO/m)
  })

  it('as colunas são as do ato (A-2): a tentativa conferida, o tipo, os valores vistos, a parcela e o usuário', () => {
    expect(columnsOf(create)).toEqual(COLUMNS)
  })

  it('um ato por TENTATIVA conferida: a chave é a nota e a tentativa (contínua, atravessa as vidas); sem FK', () => {
    expect(create).toContain('PRIMARY KEY (`tb_institution_id`, `tb_invoice_id`, `terminal`, `attempt`)')
    expect(create).not.toContain('FOREIGN KEY')
  })

  it('dinheiro em DECIMAL(17,2), o mesmo do fisco (fato V3), e nada de status de conferência (o veredito é calculado)', () => {
    for (const c of ['total_invoice_value', 'ibs_total_value', 'cbs_value', 'erp_net_value', 'complements_value', 'difference_value']) {
      expect(create).toMatch(new RegExp('`' + c + '`\\s+DECIMAL\\(17,2\\) NOT NULL'))
    }
    expect(create).not.toMatch(/`(status|verdict|situation)`/)
  })

  it('domínio fechado por CHECK binário: o tipo, a parcela só no complemento e a diferença para mais', () => {
    expect(create).toMatch(/CHECK \(`act_kind` COLLATE utf8mb4_bin IN \('acknowledged', 'complement'\)\)/)
    expect(create).toMatch(/CHECK \(\(`act_kind` COLLATE utf8mb4_bin = 'complement'\) = \(`complement_parcel` IS NOT NULL\)\)/)
    expect(create).toMatch(/CHECK \(`difference_value` > 0\.01\)/)
  })

  withSql('o espelho no canônico do `sql` é IGUAL à migration', () => {
    expect(createOf(sqlOf(CANONICAL), TABLE)).toBe(create)
  })
})
