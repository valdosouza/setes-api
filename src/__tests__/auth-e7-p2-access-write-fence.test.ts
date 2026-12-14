/// <reference types="jest" />
// setes-api:AUTH.E7.P2 (T1, mudança 3 — D-AU25/D-AU27): CERCA de texto — a escrita de ACESSO saiu do setes-api. Nenhum SQL de produção
// em `src/` grava (INSERT/REPLACE/UPDATE/DELETE/TRUNCATE) o registro (`tb_interface`, `tb_privilege`, `tb_interface_has_privilege`), o
// vínculo (`tb_institution_has_user`), a licença (`tb_institution_has_interface`) nem a concessão (`tb_user_has_privilege`) — quem grava é
// a auth-api (e, na janela, os gatilhos de lista positiva da D-AU27 recusam no banco).
// Exceções NOMEADAS (ficha `ficha-auth-e7-p2-escrita-de-acesso-sai.md` §5/§6 item 3):
//   - `src/modules/auth/` até a janela (`auth-api:AUTH.E2.P7.T4` apaga o `/auth/*`) — e só os escritores de HOJE (lista fixa abaixo: um
//     escritor novo ali também é vermelho);
//   - `src/migrations/sql/*.sql` (DDL e seeds versionados), `src/__tests__/` e `src/test-setup/` (fora da varredura).
// O nome da tabela também não circula como texto solto (`'tb_privilege'`, `'setes_central.tb_interface'`): é o único jeito de ele chegar
// aos escritores que recebem a tabela por variável (`INSERT INTO ${schema}.${table}` — `central-catalog`, `ibscbs-catalog`, `tax-rule`…).
import fs from 'fs'
import path from 'path'

const SRC = path.resolve(__dirname, '..')
const ACCESS_TABLES = [
  'tb_interface', 'tb_privilege', 'tb_interface_has_privilege',
  'tb_institution_has_user', 'tb_institution_has_interface', 'tb_user_has_privilege',
] as const
const SCANNED_EXT = /\.(ts|js|mjs|cjs|sql)$/

/** `src/` de produção: fora `__tests__/`, `test-setup/` e os `.sql` de `migrations/sql/`. Caminhos relativos com `/`. */
function productionFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    const rel = path.relative(SRC, p).split(path.sep).join('/')
    if (e.isDirectory()) return rel === '__tests__' || rel === 'test-setup' || rel === 'migrations/sql' ? [] : productionFiles(p)
    return SCANNED_EXT.test(e.name) ? [rel] : []
  })
}

/** O nome da tabela de um alvo de SQL (`setes_central.tb_x`, `\`${s}\`.tb_x`, `${C}.\`tb_x\``) — o último segmento, sem crases. */
function tableOf(target: string): string {
  const clean = target.replace(/\\`/g, '').replace(/`/g, '')
  return clean.slice(clean.lastIndexOf('.') + 1)
}
const isAccessTable = (name: string) => (ACCESS_TABLES as readonly string[]).includes(name)
const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length
/** O código sem os comentários (`/* … *\/` e `// …` depois de espaço ou no início da linha) — as quebras ficam, para o número da linha. */
export function withoutComments(text: string): string {
  return text
    .replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, (m, lead: string) => lead + m.slice(lead.length).replace(/[^\n]/g, ''))
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

export interface AccessWrite { file: string; line: number; table: string; sql: string }

/**
 * Os escritores das tabelas de acesso num texto. Duas passadas, ambas conservadoras:
 *  (a) o texto inteiro: verbo de escrita seguido do alvo (o 1º alvo de INSERT/REPLACE/UPDATE/TRUNCATE; o 1º depois do FROM no DELETE);
 *  (b) cada literal de template: UPDATE de várias tabelas (`UPDATE a JOIN tb_x … SET`) e DELETE de várias (`DELETE x FROM a JOIN tb_x … WHERE`).
 */
export function accessWritesIn(file: string, text: string): AccessWrite[] {
  const out: AccessWrite[] = []
  const push = (index: number, table: string, sql: string) =>
    out.push({ file, line: lineOf(text, index), table, sql: sql.replace(/\s+/g, ' ').slice(0, 140) })
  const target = String.raw`([^\s(;,)'"]+)`
  const verbs = new RegExp(String.raw`\b(?:INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+(?:INTO\s+)?|UPDATE\s+(?:IGNORE\s+)?|` +
    String.raw`DELETE\s+(?:\w+(?:\s*,\s*\w+)*\s+)?FROM|TRUNCATE\s+(?:TABLE\s+)?)\s*` + target, 'gi')
  for (const m of text.matchAll(verbs)) {
    const table = tableOf(m[1])
    if (isAccessTable(table)) push(m.index!, table, text.slice(m.index!, m.index! + 160))
  }
  for (const lit of text.matchAll(/`(?:\\[\s\S]|[^`\\])*`/g)) {
    const sql = lit[0]
    for (const span of sql.matchAll(/\b(UPDATE)\b([\s\S]*?)\bSET\b|\b(DELETE)\b([\s\S]*?)\bWHERE\b/gi)) {
      const between = span[2] ?? span[4]
      for (const t of ACCESS_TABLES) {
        if (new RegExp(String.raw`(^|[^\w])` + t + String.raw`(?!\w)`).test(between)
          && !out.some(o => o.table === t && o.line === lineOf(text, lit.index! + span.index!))) {
          push(lit.index! + span.index!, t, span[0])
        }
      }
    }
  }
  return out
}

/** O nome de uma tabela de acesso como literal INTEIRO (`'tb_x'`, `"s.tb_x"`, `` `${C}.tb_x` ``) — fora de um SQL maior. */
export function bareAccessNamesIn(file: string, text: string): Array<{ file: string; line: number; literal: string }> {
  const out: Array<{ file: string; line: number; literal: string }> = []
  for (const m of text.matchAll(/(?<!\\)(['"`])((?:[\w${}]+\.)?(tb_\w+))\1/g)) {
    if (isAccessTable(m[3])) out.push({ file, line: lineOf(text, m.index!), literal: m[0] })
  }
  return out
}

/** `src/modules/auth/` até a janela: os escritores de HOJE, por arquivo × tabela × quantidade (a exceção não cresce em silêncio). */
const AUTH_WINDOW_WRITERS: Record<string, number> = {
  // `acceptPendingInvites` — o aceite do convite no 1º login (o `/auth/*` daqui segue até a auth-api:AUTH.E2.P7.T4)
  'modules/auth/auth.repository.ts tb_institution_has_user': 1,
}
/** Literais soltos com nome de tabela de acesso que NÃO alimentam escritor: leitores nomeados, por arquivo × quantidade (um literal novo
 *  ali também é vermelho — conferir se é leitura antes de subir o número). */
const BARE_NAME_READERS: Record<string, number> = {
  // a forma do UNIQUE de tb_interface/tb_privilege no information_schema (COLUMNS/STATISTICS) e as mensagens do alarme — só leitura
  'shared/auth/catalog-unique.ts': 9,
  // o nome da FK do convite no information_schema (`TABLE_NAME = 'tb_institution_has_user'` dentro do SELECT) — só leitura
  'shared/user/invite.ts': 1,
}

describe('AUTH.E7.P2 — cerca: o setes-api não grava acesso (registro, vínculo, licença, concessão)', () => {
  const files = productionFiles()
  const code = (f: string) => withoutComments(fs.readFileSync(path.join(SRC, f), 'utf8'))
  const writes = files.flatMap(f => accessWritesIn(f, code(f)))
  const isAuth = (f: string) => f.startsWith('modules/auth/')

  it('a varredura cobre o src de produção (o roteador, os módulos, as peças) e pula só o que a ficha nomeia', () => {
    expect(files).toEqual(expect.arrayContaining([
      'app.ts', 'server.ts', 'modules/users/users.repository.ts', 'modules/institutions/institutions.repository.ts',
      'shared/user/index.ts', 'shared/institution-interfaces/index.ts', 'modules/interfaces/interfaces.repository.ts',
      'modules/privileges/privileges.repository.ts', 'migrations/runner.ts',
    ]))
    expect(files.filter(f => f.startsWith('__tests__/') || f.startsWith('test-setup/') || f.startsWith('migrations/sql/'))).toEqual([])
  })

  it('nenhum SQL de produção grava uma tabela de acesso fora de src/modules/auth/', () => {
    expect(writes.filter(w => !isAuth(w.file)).map(w => `${w.file}:${w.line} ${w.table} — ${w.sql}`)).toEqual([])
  })

  it('src/modules/auth/ (até a janela) só tem os escritores de hoje — a cerca acha o que existe (cerca que não acha nada não cerca)', () => {
    const counted: Record<string, number> = {}
    for (const w of writes.filter(w => isAuth(w.file))) counted[`${w.file} ${w.table}`] = (counted[`${w.file} ${w.table}`] ?? 0) + 1
    expect(counted).toEqual(AUTH_WINDOW_WRITERS)
  })

  it('o nome de uma tabela de acesso não circula solto (o caminho até um escritor de tabela por variável) — só leitores nomeados', () => {
    const bare = files.flatMap(f => bareAccessNamesIn(f, code(f)))
    expect(bare.filter(b => !(b.file in BARE_NAME_READERS)).map(b => `${b.file}:${b.line} ${b.literal}`)).toEqual([])
    const counted: Record<string, number> = {}
    for (const b of bare) counted[b.file] = (counted[b.file] ?? 0) + 1
    expect(counted).toEqual(BARE_NAME_READERS)                                  // leitor que sumiu sai da lista; literal novo sobe o número
  })

  it('a varredura morde as formas de escrita (texto plantado — a troca temporária num arquivo real está no §9 da ficha)', () => {
    const planted = [
      "await conn.query(`INSERT INTO setes_central.tb_user_has_privilege (a) VALUES (?)`, [1])",
      "await conn.query(`INSERT IGNORE INTO \\`${s}\\`.tb_institution_has_interface (a) VALUES (?)`, [1])",
      "await conn.query('REPLACE INTO setes_central.tb_interface_has_privilege (a) VALUES (?)', [1])",
      'await conn.query("UPDATE setes_central.tb_privilege SET description = ? WHERE id = ?", [1, 2])',
      "await conn.query(`UPDATE ${C}.\\`tb_interface\\` SET deleted = 'S' WHERE id = ?`, [1])",
      "await conn.query(`DELETE FROM setes_central.tb_institution_has_user WHERE id = ?`, [1])",
      "await conn.query(`DELETE ihu FROM setes_central.tb_institution_has_user ihu WHERE ihu.id = ?`, [1])",
      "await conn.query(`TRUNCATE TABLE setes_central.tb_user_has_privilege`)",
      "await conn.query(`UPDATE setes_central.tb_user u\n  JOIN setes_central.tb_institution_has_user ihu ON ihu.tb_user_id = u.id\n SET ihu.active = 'N'`)",
      "await conn.query(`DELETE uhp FROM setes_central.tb_user u JOIN ${s}.tb_user_has_privilege uhp ON uhp.tb_user_id = u.id WHERE u.id = ?`)",
    ]
    for (const p of planted) expect([p, accessWritesIn('x.ts', p).length > 0]).toEqual([p, true])
    expect(bareAccessNamesIn('x.ts', "const T = 'setes_central.tb_institution_has_user'")).toHaveLength(1)
    expect(bareAccessNamesIn('x.ts', 'conn.query(`INSERT INTO ${s}.${table} (a) VALUES (?)`); f(`tb_interface`)')).toHaveLength(1)
  })

  it('a leitura, as tabelas vizinhas e a prosa não são escrita (sem falso positivo)', () => {
    const fine = [
      "`SELECT id FROM setes_central.tb_interface WHERE i18n_key = ? AND deleted = 'N'`",
      "`INSERT INTO setes_central.tb_interface_has_config (a) VALUES (?)`",                       // config segue do setes-api (mudança 1)
      "`UPDATE setes_central.tb_interface_has_field SET x = ? WHERE id = ?`",
      "`INSERT INTO setes_central.tb_user (a) SELECT b FROM setes_central.tb_institution_has_user WHERE c = ?`",  // lê o vínculo
      "`UPDATE setes_central.tb_user SET x = ? WHERE id IN (SELECT tb_user_id FROM setes_central.tb_institution_has_user)`",
      "// delete the link from tb_institution_has_user (prosa)",
      "`INSERT INTO ${s}.tb_institution_has_brand (a) VALUES (?)`",
    ]
    for (const f of fine) expect([f, accessWritesIn('x.ts', withoutComments(f))]).toEqual([f, []])
    expect(bareAccessNamesIn('x.ts', withoutComments('/** o vínculo `tb_institution_has_user` */\nconst a = 1 // e a `tb_privilege`'))).toEqual([])
    expect(withoutComments("const u = 'https://x.y/z' // `tb_interface`")).toBe("const u = 'https://x.y/z' ")
    expect(bareAccessNamesIn('x.ts', "`SELECT 1 FROM \\`tb_interface\\` WHERE TABLE_NAME = 'tb_interfaces'`")).toEqual([])
  })
})
