/**
 * PROVA do passo setes-api:MENU.E3.P6 (PM-42, SETES-APP#40) em BANCOS DESCARTÁVEIS (prefixo `zz_tmp_me3p6_`): o script central 89
 * (`tb_interface.vendor_only`, a marca "tela só da Setes") sobre a `tb_interface` do 01 da worktree do sql. O 89 é lido do repositório
 * `sql` (SQL_DIR) e aplicado comando a comando pelo MESMO quebrador do executor (`splitStatements`), trocando SÓ o comando
 * `USE setes_central` pelo banco descartável. A conferência é a MESMA função do boot (`interfaceVendorOnlyProblem`), com a lista das
 * delegáveis do código (`DELEGABLE_SUPER_INTERFACES`). Ficha: Vault/projetos/setes-api/SUBJECT/MENU/ficha-menu-e3-p6-marca-tela-da-setes.md §5.
 *
 * Roda tudo DUAS vezes, sem modo estrito (o servidor do dev) e com `STRICT_ALL_TABLES`, nesta ordem:
 *  (iv) 13 linhas (10 do Super, uma delas excluída; uma 'super '; duas do cliente): o 89 PARA pela causa da grafia, nada mudado, sem coluna;
 *       a linha 'super ' sai;
 *  (v)  o ato pela metade (só o ADD COLUMN com DEFAULT, à mão): a função recusa pelo DEFAULT; o 89 inteiro completa o ato;
 *  (i)  as 10 do Super em 'S' (a excluída inclusive) e as 2 do cliente em 'N';
 *  (ii) DEFAULT ausente e CHECK presente: a função devolve null;
 *  (iii) uma desmarcação deliberada (uma do Super para 'N', nunca a delegável) e o 89 de novo: nada muda, a desmarcada segue 'N';
 *  (vi) INSERT sem `vendor_only`: estrito = 1364; sem estrito = '' recusado pelo CHECK (4025). 'X': 4025 nos dois modos.
 * E, uma vez: `setes_central.tb_interface` (SHOW CREATE TABLE + contagem) igual antes e depois. Apaga os bancos de prova no fim (inclusive
 * em falha), só os do prefixo. NUNCA escreve em `setes_central` nem em schema de cliente.
 *
 * Pela conta de MIGRAÇÃO (`migrationPool()`, DB_MIGRATION_USER do .env): a conta da API não cria banco.
 *
 * Uso (Git Bash, na pasta do setes-api, com o .env do servidor e o SQL_DIR do repositório `sql`):
 *   SQL_DIR=D:/Analise/Gestao2027/sql-menu-e3-p6 npx tsx --require tsconfig-paths/register scripts/prove-menu-e3-p6-vendor-only.ts
 */
import fs from 'fs'
import path from 'path'
import { migrationPool } from '../src/migrations/migration-pool'
import { splitStatements } from '../src/migrations/runner'
import { DELEGABLE_SUPER_INTERFACES } from '../src/shared/auth/delegable-interfaces'
import { CK_INTERFACE_VENDOR_ONLY, interfaceVendorOnlyProblem } from '../src/shared/catalog/vendor-only'

const SQL_DIR = process.env.SQL_DIR
if (!SQL_DIR) throw new Error('SQL_DIR obrigatório (o 89 e o 01 vêm do repositório sql da worktree do passo)')
const S89 = path.join(SQL_DIR, '89_interface_vendor_only_ddl.sql')
const S01 = path.join(SQL_DIR, '01_setes_central_ddl.sql')
const PREFIX = 'zz_tmp_me3p6_'
const RUN = Date.now().toString(36)
const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')

/** O bloco `CREATE TABLE IF NOT EXISTS tb_interface (…)` do 01, sem as linhas de comentário (que têm ';' no texto). */
function interfaceFrom01(): string {
  const lines = read(S01).split('\n')
  const start = lines.findIndex(l => l.startsWith('CREATE TABLE IF NOT EXISTS `tb_interface` ('))
  if (start < 0) throw new Error('CREATE TABLE de tb_interface não achado no 01')
  const out: string[] = []
  for (const l of lines.slice(start)) {
    if (/^\s*--/.test(l)) continue
    out.push(l)
    if (/;\s*$/.test(l)) break
  }
  return out.join('\n').replace(/;\s*$/, '')
}

/** As 13 linhas de partida: 10 do Super (a delegável viva; a id 6 excluída), uma 'super ', duas do cliente. */
const SUPER_IDS = [1, 2, 3, 4, 5, 6, 15, 25, 35, 41]
const ROWS: Array<[number, string, string, string]> = [
  ...SUPER_IDS.map((id): [number, string, string, string] =>
    [id, 'Super', id === 41 ? DELEGABLE_SUPER_INTERFACES[0] : `super-${id}`, id === 6 ? 'S' : 'N']),
  [50, 'super ', 'grafia-torta', 'N'],
  [60, 'Vendas', 'cliente-a', 'N'],
  [61, null as unknown as string, 'cliente-b', 'N'],
]
const UNMARKED = 15 // a desmarcação deliberada do (iii): do Super, viva, nunca a delegável

async function main() {
  let ok = true
  const created: string[] = []
  // pela conta de MIGRAÇÃO: desde a AUTH.E7.P2 a conta da API (setes_api) não cria banco; e o CHECK_CONSTRAINTS só aparece a quem tem
  // privilégio de banco (MariaDB 10.4) — a mesma conta da sonda do boot (`assertInterfaceVendorOnly(migrationPool())`)
  const pool = migrationPool()
  const conn = await pool.getConnection()
  const check = (label: string, cond: boolean, got?: unknown) => {
    console.log(`${cond ? 'OK  ' : 'FALHA'} ${label}${cond || got === undefined ? '' : `  (obtido: ${JSON.stringify(got)})`}`)
    ok &&= cond
  }
  /** 'ACEITOU', `4025:<nome do CHECK>`, `1146:SQL89_FALHOU_<causa>` ou `<errno>:<início da mensagem>`. */
  const errOf = async (fn: () => Promise<unknown>): Promise<string> => {
    try { await fn(); return 'ACEITOU' } catch (e: any) {
      // no Windows (lower_case_table_names=1) a causa vem em minúsculas
      const cause = /SQL89_FALHOU_(\w+)/i.exec(e.message)?.[1]
      const name = /CONSTRAINT `?(\w+)`?/.exec(e.message)?.[1] ?? (cause ? `SQL89_FALHOU_${cause.toLowerCase()}` : undefined)
      return `${e.errno}:${name ?? e.message.slice(0, 90)}`
    }
  }
  const text89 = read(S89)
  if (text89.split('USE `setes_central`;').length !== 2) throw new Error('o 89 tem de ter UMA linha `USE `setes_central`;`')
  const s89 = splitStatements(text89)
  const useAt = s89.findIndex(st => st.trim() === 'USE `setes_central`')
  if (useAt < 0 || s89.filter(st => /setes_central/.test(st)).length !== 1) throw new Error('o 89 tem de nomear o central UMA vez, no USE')
  const ddl = interfaceFrom01()

  const apply89 = (db: string) => errOf(async () => {
    for (const [i, st] of s89.entries()) await conn.query(i === useAt ? `USE \`${db}\`` : st)
  })
  const hasColumn = async (db: string) => ((await conn.query<any[]>(
    `SELECT COUNT(*) n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_interface' AND COLUMN_NAME = 'vendor_only'`,
    [db]))[0] as any[])[0].n > 0
  const data = async (db: string, col = true) => JSON.stringify((await conn.query<any[]>(
    `SELECT id, group_default g, i18n_key k, deleted d${col ? ', vendor_only v' : ''} FROM \`${db}\`.tb_interface ORDER BY id`))[0])
  const marks = async (db: string) => Object.fromEntries(((await conn.query<any[]>(
    `SELECT id, vendor_only v FROM \`${db}\`.tb_interface ORDER BY id`))[0] as any[]).map(r => [Number(r.id), String(r.v)]))
  const centralSnapshot = async () => {
    const [[show]] = await conn.query<any[]>('SHOW CREATE TABLE setes_central.tb_interface') as any
    const [[n]] = await conn.query<any[]>('SELECT COUNT(*) n, MAX(updated_at) u FROM setes_central.tb_interface') as any
    return JSON.stringify([show['Create Table'], n.n, String(n.u)])
  }

  const centralBefore = await centralSnapshot()
  try {
    const [[srv]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
    const serverModes = String(srv.m ?? '').split(',').filter(Boolean)
    console.log(`Modo do servidor: '${serverModes.join(',')}'`)
    const MODES = {
      'sem estrito': serverModes.filter(x => x !== 'STRICT_TRANS_TABLES' && x !== 'STRICT_ALL_TABLES'),
      estrito: [...serverModes.filter(x => x !== 'STRICT_ALL_TABLES'), 'STRICT_ALL_TABLES'],
    }
    const wantCk = `4025:${CK_INTERFACE_VENDOR_ONLY}`
    for (const mode of ['sem estrito', 'estrito'] as const) {
      await conn.query('SET SESSION sql_mode = ?', [MODES[mode].join(',')])
      const [[m]] = await conn.query<any[]>('SELECT @@SESSION.sql_mode AS m') as any
      const strict = /STRICT_(TRANS|ALL)_TABLES/.test(String(m.m))
      console.log(`\n=== modo ${mode}: sql_mode = '${m.m}' ===`)
      check(`[${mode}] 0. a sessão está ${strict ? 'COM' : 'SEM'} modo estrito`, mode === 'estrito' ? strict : !strict, m.m)
      const db = `${PREFIX}${RUN}_${mode === 'estrito' ? 'x' : 's'}_${process.pid}`
      if (!db.startsWith(PREFIX)) throw new Error(`banco de prova fora do prefixo: ${db}`)
      await conn.query(`DROP DATABASE IF EXISTS \`${db}\``)
      await conn.query(`CREATE DATABASE \`${db}\` DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci`)
      created.push(db)
      await conn.query(`USE \`${db}\``)
      await conn.query(ddl)
      for (const [id, g, k, d] of ROWS) {
        await conn.query(`INSERT INTO tb_interface (id, group_default, i18n_key, description, kind, created_at, updated_at, deleted)
          VALUES (?, ?, ?, ?, 'T', NOW(), NOW(), ?)`, [id, g, k, k, d])
      }

      // (iv) a grafia torta para o 89 antes de tudo
      const before = await data(db, false)
      const r4 = await apply89(db)
      check(`[${mode}] (iv) o 89 para pela causa da grafia`, r4 === '1146:SQL89_FALHOU_grafia_do_super_veja_o_relatorio', r4)
      check(`[${mode}] (iv) nada mudou e a coluna não nasceu`, (await data(db, false)) === before && !(await hasColumn(db)))
      await conn.query(`DELETE FROM \`${db}\`.tb_interface WHERE id = 50`) // dado DESCARTÁVEL: a linha 'super ' sai

      // (v) o ato pela metade
      await conn.query(`ALTER TABLE \`${db}\`.tb_interface
        ADD COLUMN vendor_only char(1) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'N' AFTER kind`)
      const p5 = await interfaceVendorOnlyProblem(conn, db)
      check(`[${mode}] (v) ato pela metade: a função do boot recusa pelo DEFAULT`, p5 !== null && /DEFAULT/i.test(p5), p5)
      const r5 = await apply89(db)
      check(`[${mode}] (v) o 89 inteiro completa o ato`, r5 === 'ACEITOU', r5)

      // (i) as marcas
      const mk = await marks(db)
      check(`[${mode}] (i) as 10 do Super em 'S' (a excluída inclusive) e as 2 do cliente em 'N'`,
        SUPER_IDS.every(id => mk[id] === 'S') && mk[60] === 'N' && mk[61] === 'N' && Object.keys(mk).length === 12, mk)

      // (ii) a forma final, pela função do boot
      const p2 = await interfaceVendorOnlyProblem(conn, db)
      check(`[${mode}] (ii) sem DEFAULT e com o CHECK: interfaceVendorOnlyProblem = null`, p2 === null, p2)

      // (iii) desmarcação deliberada e o 89 de novo
      await conn.query(`UPDATE \`${db}\`.tb_interface SET vendor_only = 'N' WHERE id = ?`, [UNMARKED])
      const afterUnmark = await data(db)
      const r3 = await apply89(db)
      check(`[${mode}] (iii) o 89 de novo aceita, nada muda e a desmarcada segue 'N'`,
        r3 === 'ACEITOU' && (await data(db)) === afterUnmark && (await marks(db))[UNMARKED] === 'N', r3)
      check(`[${mode}] (iii) a forma segue a do boot`, (await interfaceVendorOnlyProblem(conn, db)) === null)

      // (vi) quem grava a tela grava a marca
      const ins = (id: number, v?: string) => v === undefined
        ? conn.query(`INSERT INTO \`${db}\`.tb_interface (id, group_default, i18n_key, kind, deleted) VALUES (?, 'Vendas', ?, 'T', 'N')`,
            [id, `nova-${id}`])
        : conn.query(`INSERT INTO \`${db}\`.tb_interface (id, group_default, i18n_key, kind, deleted, vendor_only)
            VALUES (?, 'Vendas', ?, 'T', 'N', ?)`, [id, `nova-${id}`, v])
      const r6 = await errOf(() => ins(70))
      check(`[${mode}] (vi) INSERT sem vendor_only recusado (${strict ? '1364' : wantCk})`,
        strict ? r6.startsWith('1364:') : r6 === wantCk, r6)
      const r6x = await errOf(() => ins(71, 'X'))
      check(`[${mode}] (vi) INSERT com 'X' recusado pelo CHECK (${wantCk})`, r6x === wantCk, r6x)
      const r6n = await errOf(() => ins(72, 'N'))
      check(`[${mode}] (vi) INSERT com 'N' aceito`, r6n === 'ACEITOU', r6n)
    }
  } finally {
    for (const d of created) await conn.query(`DROP DATABASE IF EXISTS \`${d}\``)
    const [left] = await conn.query<any[]>(`SHOW DATABASES LIKE '${PREFIX}${RUN}%'`)
    check('fim: nenhum banco de prova desta rodada sobrando', (left as any[]).length === 0, left)
    check('fim: setes_central.tb_interface igual antes e depois (estrutura, contagem, último updated_at)',
      (await centralSnapshot()) === centralBefore)
    conn.release()
    await pool.end()
  }
  console.log(ok ? '\nTUDO OK' : '\nHÁ FALHAS')
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error(e); process.exit(1) })
