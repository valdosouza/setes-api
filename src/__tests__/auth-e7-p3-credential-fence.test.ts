/// <reference types="jest" />
// setes-api:AUTH.E7.P3 (T1 e T5; D-AU45, D-AU35): CERCA de texto — a credencial é da auth-api. O setes-api não grava nem lê a senha, o
// instante e o papel de quem a definiu, nem o código de recuperação; não grava as tabelas do login (troca de senha, trava, avisos).
// Substitui a cerca `conv-e2-p7-password-writers-fence` (D-UC19: quem gravava a senha gravava o papel), que existia porque o `/auth/*`
// gravava a senha aqui; o `/auth/*` saiu com o login.
// Onde ela olha:
//   - o `src` de produção, fora `src/__tests__/`, `src/test-setup/` e `src/migrations/sql/` (o DDL versionado tem as colunas);
//   - em `scripts/`, só o SQL que nomeia o `setes_central` (as provas em banco descartável trocam o nome do central ou criam o próprio).
// O que ela prova, em cada comando SQL desses lugares (texto entre crases ou aspas, sem os comentários do código e sem o regex que
// procura o texto de um SQL no fonte, como `src.match(/`(UPDATE …)`/)` em `scripts/adv-a1-probe.ts`, que não é SQL):
//   (a) nenhum grava `password`, `password_set_at`, `password_author_role` ou `activation_key` em `tb_user` — exceção NOMEADA: o INSERT
//       do ator com as três colunas da senha NULL (`shared/user/index.ts`, `insertUserCascade`; D-AU25/D-AU33);
//   (b) nenhum grava `tb_user_password_reset`, `tb_user_password_reset_notice`, `tb_user_login_failure` ou `tb_user_login_block_notice`;
//   (c) nenhum cita `tb_user` junto com a palavra inteira `password` ou `activation_key` (T5: a leitura — o apelido `u.password`, o
//       `CASE`, o `WHERE`); `password_set_at` e `password_author_role` não casam com a palavra inteira.
import fs from 'fs'
import path from 'path'

const SRC = path.resolve(__dirname, '..')
const ROOT = path.resolve(SRC, '..')
const SCANNED_EXT = /\.(ts|js|mjs|cjs|sql)$/

const CREDENTIAL_COLUMNS = ['password', 'password_set_at', 'password_author_role', 'activation_key'] as const
const LOGIN_TABLES = ['tb_user_password_reset', 'tb_user_password_reset_notice', 'tb_user_login_failure', 'tb_user_login_block_notice'] as const

/** A exceção nomeada: o ator nasce sem senha (o texto exato, com os espaços normalizados), só neste arquivo, uma vez. */
const ACTOR_INSERT_FILE = 'src/shared/user/index.ts'
const ACTOR_INSERT = "INSERT INTO setes_central.tb_user (id, password, password_set_at, password_author_role, active, created_at, updated_at) " +
  "VALUES (?, NULL, NULL, NULL, 'S', NOW(), NOW())"

/** Arquivos da varredura, com o caminho relativo à raiz (`/`). */
function walk(dir: string, skip: (rel: string) => boolean): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    const rel = path.relative(ROOT, p).split(path.sep).join('/')
    if (e.isDirectory()) return skip(rel) ? [] : walk(p, skip)
    return SCANNED_EXT.test(e.name) ? [rel] : []
  })
}
const SRC_FILES = walk(SRC, rel => ['src/__tests__', 'src/test-setup', 'src/migrations/sql'].includes(rel))
const SCRIPT_FILES = walk(path.join(ROOT, 'scripts'), () => false)

/** Comentários fora (o de bloco que começa numa fronteira e o `//` depois de espaço ou no começo da linha); linhas mantidas. */
export function withoutComments(text: string): string {
  return text
    .replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, (m, lead: string) => lead + m.slice(lead.length).replace(/[^\n]/g, ''))
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** O regex que envolve um texto entre crases (`/`…`/flags`, numa linha): procura o SQL no fonte, não o executa. */
export function withoutSqlSearchRegex(text: string): string {
  return text.replace(/\/`[^`\n]*`\/[dgimsuy]*/g, '')
}

/** Os literais do código (crase, aspas simples e duplas), com os espaços normalizados. */
function literalsOf(code: string): string[] {
  return [...withoutSqlSearchRegex(code).matchAll(/`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g)]
    .map(m => m[0].slice(1, -1).replace(/\s+/g, ' ').trim())
}

const WRITE_VERB = /\b(INSERT|REPLACE|UPDATE|DELETE|TRUNCATE)\b/
const SQL_VERB = /\b(SELECT|INSERT|REPLACE|UPDATE|DELETE|TRUNCATE)\b/
const word = (w: string) => new RegExp(`\\b${w}\\b`)
const TB_USER = /\btb_user\b(?!_)/

/** O que um comando SQL fere: (a), (b) ou (c). Vazio = nada. */
export function credentialProblems(sql: string): string[] {
  if (!SQL_VERB.test(sql)) return []
  const out: string[] = []
  const update = /\bUPDATE\b[\s\S]*?\btb_user\b(?!_)[\s\S]*?\bSET\b([\s\S]*)$/.exec(sql)
  const insert = /\b(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+[`\w.${}]*\btb_user\b(?!_)`?\s*\(([^)]*)\)/.exec(sql)
  for (const c of CREDENTIAL_COLUMNS) {
    if ((update && word(c).test(update[1])) || (insert && word(c).test(insert[1]))) { out.push('(a)'); break }
  }
  if (WRITE_VERB.test(sql) && LOGIN_TABLES.some(t => word(t).test(sql))) out.push('(b)')
  if (TB_USER.test(sql) && (word('password').test(sql) || word('activation_key').test(sql))) out.push('(c)')
  return out
}

type Site = { file: string; sql: string; problems: string[] }
function scan(): Site[] {
  const sites: Site[] = []
  const add = (file: string, onlyCentral: boolean) => {
    for (const sql of literalsOf(withoutComments(fs.readFileSync(path.join(ROOT, file), 'utf8')))) {
      if (onlyCentral && !/\bsetes_central\b/.test(sql)) continue
      sites.push({ file, sql, problems: credentialProblems(sql) })
    }
  }
  for (const f of SRC_FILES) add(f, false)
  for (const f of SCRIPT_FILES) add(f, true)
  return sites
}
const SITES = scan()
const isActorInsert = (s: Site) => s.file === ACTOR_INSERT_FILE && s.sql === ACTOR_INSERT

describe('AUTH.E7.P3 — cerca: a credencial é da auth-api (o setes-api não grava nem lê a senha)', () => {
  it('a varredura cobre o src de produção e os scripts, e pula só o que a cerca nomeia', () => {
    expect(SRC_FILES).toEqual(expect.arrayContaining([
      'src/app.ts', 'src/server.ts', 'src/modules/users/users.repository.ts', 'src/shared/user/index.ts', 'src/shared/access/index.ts',
    ]))
    expect(SRC_FILES.filter(f => /^src\/(__tests__|test-setup|migrations\/sql)\//.test(f))).toEqual([])
    expect(SCRIPT_FILES).toEqual(expect.arrayContaining(['scripts/reset-dev-data.ts', 'scripts/pre-deploy-tz-check.ts']))
    expect(SRC_FILES.some(f => f.startsWith('src/modules/auth/'))).toBe(false)
  })

  it('a exceção nomeada existe e é única: o INSERT do ator com a senha NULL (cerca que não acha nada não cerca)', () => {
    const actor = SITES.filter(isActorInsert)
    expect(actor).toHaveLength(1)
    expect(actor[0].problems).toEqual(['(a)', '(c)'])                  // a varredura a acha; só o nome a libera
  })

  it('nenhum comando SQL grava ou lê a credencial, nem grava as tabelas do login — fora a exceção nomeada', () => {
    expect(SITES.filter(s => s.problems.length && !isActorInsert(s)).map(s => `${s.file} ${s.problems.join('')} — ${s.sql.slice(0, 160)}`))
      .toEqual([])
  })

  it('a varredura morde as formas (texto plantado — as trocas temporárias em arquivo real estão no §9 da ficha)', () => {
    const bites: Array<[string, string]> = [
      ['UPDATE setes_central.tb_user SET password = ? WHERE id = ?', '(a)'],
      ['UPDATE setes_central.tb_user SET password_set_at = ?, password_author_role = ? WHERE id = ?', '(a)'],
      ['UPDATE `setes_central`.`tb_user` SET activation_key = NULL WHERE id = ?', '(a)'],
      ['UPDATE setes_central.tb_user u JOIN setes_central.tb_entity e ON e.id = u.id SET u.password = ? WHERE e.id = ?', '(a)'],
      ["INSERT INTO setes_central.tb_user (id, password, active) VALUES (?, ?, 'S')", '(a)'],
      ['INSERT INTO setes_central.tb_user_password_reset (tb_user_id) VALUES (?)', '(b)'],
      ['DELETE FROM setes_central.tb_user_login_failure WHERE tb_user_id = ?', '(b)'],
      ['UPDATE setes_central.tb_user_password_reset_notice SET deleted = ? WHERE id = ?', '(b)'],
      ['INSERT INTO ${C}.tb_user_login_block_notice (tb_user_id) VALUES (?)', '(b)'],
      ['SELECT CASE WHEN u.password IS NULL THEN 0 ELSE 1 END FROM setes_central.tb_user u', '(c)'],
      ['SELECT id FROM setes_central.tb_user WHERE activation_key IS NOT NULL', '(c)'],
      ['SELECT u.id, u.password, u.active FROM setes_central.tb_user u WHERE u.id = ?', '(c)'],
    ]
    for (const [sql, rule] of bites) expect([sql, credentialProblems(sql)]).toEqual([sql, expect.arrayContaining([rule])])
  })

  it('a leitura do resto, as tabelas vizinhas e a prosa não são credencial (sem falso positivo)', () => {
    const fine = [
      "SELECT id, active FROM setes_central.tb_user WHERE id = ? AND deleted = 'N'",
      'SELECT password_set_at FROM setes_central.vw_user_link WHERE tb_user_id = ?',
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_NAME = 'tb_user' AND COLUMN_NAME = 'password_author_role'",
      'INSERT INTO setes_central.tb_user_has_preference (tb_user_id, k, v) VALUES (?, ?, ?)',
      'SELECT tb_user_id FROM setes_central.tb_user_password_reset',
      'a senha é da auth-api (password)',
    ]
    for (const sql of fine) expect([sql, credentialProblems(sql)]).toEqual([sql, []])
  })

  it('o comentário do código não conta (a prosa cita a coluna antiga) — e o texto do SQL conta', () => {
    const code = "// a cópia antiga (`tb_user.password`) não se lê\nconst q = `SELECT id FROM setes_central.tb_user WHERE password IS NULL`"
    const found = literalsOf(withoutComments(code)).map(credentialProblems).filter(p => p.length)
    expect(found).toEqual([['(c)']])
  })

  it('o regex que procura o texto de um SQL no fonte não conta; o SQL que ele acha, sim', () => {
    const probe = "const m = src.match(/`(UPDATE setes_central\\.tb_user SET password = \\?)`/)"
    expect(literalsOf(withoutComments(probe)).map(credentialProblems).filter(p => p.length)).toEqual([])
    const real = "await pool.query(`UPDATE setes_central.tb_user SET password = ?`, [h])"
    expect(literalsOf(withoutComments(real)).map(credentialProblems).filter(p => p.length)).toEqual([['(a)', '(c)']])
  })
})
