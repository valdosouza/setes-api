/**
 * PROVA da migration 074 (frente tb_terminal, onda 0 — prompt_frente_terminal.md §9/§10) em SCHEMA DESCARTÁVEL: cria
 * `setes_term_probe_<pid>` com cópias VAZIAS de `tb_order` e `tb_devices` do schema de origem (CREATE TABLE … LIKE), aplica a 074
 * pelo DIVISOR DO RUNNER — primeiro com uma linha em tb_devices (a migration tem de FALHAR ALTO — D-TM22), depois DUAS vezes
 * (re-executável) — e confere: CHECK/UNIQUE pelo NOME + a sonda do boot (`assertTerminalSchemaFor`), os UNIQUE de negócio
 * (um L ativo por institution; descrição viva única, inclusive por caixa; a excluída libera o nome), o vínculo (uma base, um
 * terminal — PK e UNIQUE —, uuid de forma, nunca o 0, FK), o EXPLAIN do MAX+1 pelo prefixo da PK e o EXPLAIN da lista com todos
 * os critérios, a ausência de tb_devices e a presença do índice de tb_order. Apaga o schema no fim (inclusive em falha).
 * NUNCA escreve no schema de origem nem na central (a FK só LÊ a institution 1).
 *
 * Uso: npx tsx --require tsconfig-paths/register scripts/prove-074-terminal.ts [schema-origem=setes_setes] [institutionId=1]
 */
import fs from 'fs'
import path from 'path'
import pool from '@shared/db/connection'
import { splitStatements } from '../src/migrations/runner'
import { assertTerminalSchemaFor } from '../src/shared/terminal'
import { compileCriteria, SearchCriterion } from '../src/shared/list'

const SOURCE = process.argv[2] ?? 'setes_setes'
const INST = Number(process.argv[3] ?? 1)
const PROBE = `setes_term_probe_${process.pid}`
const MIGRATION = path.join(__dirname, '..', 'src', 'migrations', 'sql', '074_terminal.sql')
const UUID_A = '6F9619FF-8B86-D011-B42D-00C04FC964FF'
const UUID_B = '0e2b9f0c-1a7c-4b6e-9c1d-2f3a4b5c6d7e'

type Outcome = { ok: true } | { ok: false; key: string }

async function main() {
  if (!/^setes_[a-z0-9_]+$/.test(SOURCE)) throw new Error(`schema de origem inválido: ${SOURCE}`)
  const conn = await pool.getConnection()
  let ok = true
  const check = (label: string, cond: boolean) => { console.log(`${cond ? 'OK   ' : 'FALHA'} ${label}`); ok &&= cond }
  const attempt = async (sql: string, params: unknown[] = []): Promise<Outcome> => {
    try { await conn.query(sql, params); return { ok: true } } catch (e: any) {
      const m = String(e?.sqlMessage ?? e?.message)
      const key = /for key '(?:[^'.]+\.)?([A-Za-z0-9_]+)'/.exec(m)?.[1] ?? /ck_[a-z_]+/.exec(m)?.[0] ?? (e?.errno === 1452 ? 'fk' : `erro:${m}`)
      return { ok: false, key }
    }
  }
  const statements = splitStatements(fs.readFileSync(MIGRATION, 'utf8'))
  const runMigration = async () => { for (const st of statements) await conn.query(st) }

  try {
    // --- PRÉ-VOO da janela (só leitura): a 074 FALHA ALTO num schema cujo tb_devices tenha linha — e o boot é sequencial para todas
    // as institutions (gate socrático §10.8): ver ANTES do merge quais schemas ativos têm linha (dev: nenhum)
    const [schemas] = await conn.query<any[]>(`SELECT schema_name AS s FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N'`)
    for (const { s } of schemas) {
      const [[t]] = await conn.query<any[]>(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_devices'`, [s])
      const n = Number(t.n) === 0 ? 0 : Number((await conn.query<any[]>(`SELECT COUNT(*) AS n FROM \`${s}\`.tb_devices`))[0][0].n)
      check(`pré-voo: ${s}.tb_devices ${Number(t.n) === 0 ? 'não existe' : `tem ${n} linha(s)`} — a 074 ${n === 0 ? 'passa' : 'FALHARIA ALTO (decida com o Valdo antes do merge)'}`, n === 0)
    }

    await conn.query(`CREATE DATABASE \`${PROBE}\``)
    await conn.query(`CREATE TABLE \`${PROBE}\`.tb_order LIKE \`${SOURCE}\`.tb_order`)
    await conn.query(`CREATE TABLE \`${PROBE}\`.tb_devices LIKE \`${SOURCE}\`.tb_devices`)
    await conn.query(`USE \`${PROBE}\``)

    // --- D-TM22: com linha em tb_devices a migration FALHA ALTO (nada de DROP calado) ---
    await conn.query(`INSERT INTO tb_devices (id, tb_institution_id, identification, created_at, updated_at) VALUES (1, ?, 'x', NOW(), NOW())`, [INST])
    let failed = false
    // a recusa tem de chegar como "tabela inexistente" (1146) com a DECISÃO no nome — nunca 1059 "identifier too long" (gate socrático)
    // (o Windows/lower_case_table_names devolve o nome em minúsculas — comparação sem caixa)
    try { await runMigration() } catch (e: any) { failed = e?.errno === 1146 && /migration_074_recusada_tb_devices_com_linhas_decida_d_tm22/i.test(String(e?.sqlMessage ?? e?.message)) }
    check('tb_devices COM linha: a 074 falha alto no DROP (D-TM22 — decisão humana)', failed)
    const [[devStill]] = await conn.query<any[]>(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_devices'`, [PROBE])
    check('tb_devices continua existindo depois da recusa', Number(devStill.n) === 1)
    await conn.query(`DELETE FROM tb_devices`)   // schema DESCARTÁVEL (exceção de ensaio — PADROES §3.1)

    // --- re-executável: duas vezes sem erro ---
    await runMigration()
    await runMigration()
    check('074 aplicada DUAS vezes sem erro (re-executável; tb_devices já ausente na 2ª)', true)
    const [[devGone]] = await conn.query<any[]>(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_devices'`, [PROBE])
    check('tb_devices DROPADA (vazia)', Number(devGone.n) === 0)
    const [[idx]] = await conn.query<any[]>(`SELECT COUNT(DISTINCT INDEX_NAME) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_order' AND INDEX_NAME = 'idx_order_terminal_counter'`, [PROBE])
    check('idx_order_terminal_counter em tb_order (prepara a D-TM13)', Number(idx.n) === 1)

    // --- CHECK/UNIQUE pelo NOME + sonda do boot ---
    let bootErr: string | null = null
    try { await assertTerminalSchemaFor(pool, PROBE, INST) } catch (e: any) { bootErr = e.message }
    check(`sonda do boot (assertTerminalSchemaFor) passa${bootErr ? ` — ${bootErr}` : ''}`, bootErr === null)

    // --- domínio e numeração ---
    const ins = (id: number, desc: string, kind: string, active = 'S', deleted = 'N') =>
      attempt(`INSERT INTO tb_terminal (tb_institution_id, id, description, kind, active, created_at, updated_at, deleted) VALUES (?, ?, ?, ?, ?, NOW(), NOW(), ?)`,
        [INST, id, desc, kind, active, deleted])
    check('id 0 recusado por ck_terminal_id (o 0 é constante — D-TM16)', (await ins(0, 'Web', 'P')).ok === false && (await ins(0, 'Web', 'P') as any).key === 'ck_terminal_id')
    check("kind 'W' recusado por ck_terminal_kind (a web não tem linha)", (await ins(1, 'Web', 'W') as any).key === 'ck_terminal_kind')
    check("kind 'p' (minúscula) recusado por ck_terminal_kind (CHECK binário)", (await ins(1, 'PDV x', 'p') as any).key === 'ck_terminal_kind')
    check("active 'X' recusado por ck_terminal_active", (await ins(1, 'PDV x', 'P', 'X') as any).key === 'ck_terminal_active')
    check('1º servidor local (L ativo) aceito', (await ins(1, 'Servidor', 'L')).ok)
    check('2º servidor local ATIVO recusado por uq_terminal_local_server (D-TM10)', (await ins(2, 'Servidor 2', 'L') as any).key === 'uq_terminal_local_server')
    check('servidor local INATIVO convive (não é "o L")', (await ins(2, 'Servidor antigo', 'L', 'N')).ok)
    check('PDV aceito', (await ins(3, 'Caixa 1', 'P')).ok)
    check('descrição viva repetida recusada por uq_terminal_live_description (A-TM2)', (await ins(4, 'Caixa 1', 'P') as any).key === 'uq_terminal_live_description')
    check('descrição repetida com outra CAIXA também recusada (colação _ci)', (await ins(4, 'caixa 1', 'P') as any).key === 'uq_terminal_live_description')
    check('descrição de terminal EXCLUÍDO não colide (deleted = S libera o nome)', (await ins(4, 'Caixa 2', 'P', 'S', 'S')).ok && (await ins(5, 'Caixa 2', 'P')).ok)
    await conn.query(`UPDATE tb_terminal SET deleted = 'S' WHERE tb_institution_id = ? AND id = 3`, [INST])
    check('soft delete do PDV 3 libera "Caixa 1" para um terminal novo (número NUNCA volta — A-TM4)', (await ins(6, 'Caixa 1', 'P')).ok)
    const [[mx]] = await conn.query<any[]>(`SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM tb_terminal WHERE tb_institution_id = ?`, [INST])
    check(`MAX+1 conta os excluídos: próximo = ${mx.nextId} (esperado 7)`, Number(mx.nextId) === 7)
    const [explainMax] = await conn.query<any[]>(`EXPLAIN SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM tb_terminal WHERE tb_institution_id = ?`, [INST])
    const maxPlan = JSON.stringify(explainMax)
    check(`EXPLAIN do MAX+1 pelo prefixo da PK (${explainMax[0]?.Extra ?? explainMax[0]?.key})`, /optimized away|PRIMARY/.test(maxPlan))
    // o L ativo pode trocar de active só pelo ato (regra da aplicação); aqui a prova é do BANCO: inativar e reativar outro L
    await conn.query(`UPDATE tb_terminal SET active = 'N' WHERE tb_institution_id = ? AND id = 1`, [INST])
    check('com o L 1 inativado, o L 2 pode ser reativado (o UNIQUE acompanha active)', (await attempt(`UPDATE tb_terminal SET active = 'S' WHERE tb_institution_id = ? AND id = 2`, [INST])).ok)
    check('reativar o L 1 com o L 2 ativo recusado por uq_terminal_local_server', (await attempt(`UPDATE tb_terminal SET active = 'S' WHERE tb_institution_id = ? AND id = 1`, [INST]) as any).key === 'uq_terminal_local_server')

    // --- vínculo (D-TM11) ---
    const bind = (terminal: number, uuid: string) =>
      attempt(`INSERT INTO tb_terminal_holder (tb_institution_id, tb_terminal_id, holder_uuid, created_at, updated_at, deleted) VALUES (?, ?, ?, NOW(), NOW(), 'N')`, [INST, terminal, uuid])
    check('base A detém o PDV 5', (await bind(5, UUID_A)).ok)
    check('2ª base no MESMO terminal recusada pela PK (terminal → 1 base)', (await bind(5, UUID_B) as any).key === 'PRIMARY')
    check('a MESMA base em outro terminal recusada por uq_terminal_holder_uuid (base → 1 terminal)', (await bind(6, UUID_A) as any).key === 'uq_terminal_holder_uuid')
    check('uuid com outra caixa é a MESMA base (colação _ci) — recusado', (await bind(6, UUID_A.toLowerCase()) as any).key === 'uq_terminal_holder_uuid')
    check('terminal 0 nunca é detido (ck_terminal_holder_terminal)', (await bind(0, UUID_B) as any).key === 'ck_terminal_holder_terminal')
    check('uuid fora da forma recusado por ck_terminal_holder_uuid', (await bind(6, 'nao-e-uuid') as any).key === 'ck_terminal_holder_uuid')
    check('terminal inexistente recusado pela FK (1452)', (await bind(99, UUID_B) as any).key === 'fk')
    check('base B detém o PDV 6', (await bind(6, UUID_B)).ok)
    check('holder ANTES do terminal: apagar fisicamente o terminal detido falha (FK 1451 — PADROES §3.1)', !(await attempt(`DELETE FROM tb_terminal WHERE tb_institution_id = ? AND id = 5`, [INST])).ok)

    // --- EXPLAIN da lista com TODOS os critérios (cerca M5 da pesquisa avançada, adaptada ao descartável) ---
    const { TERMINAL_SEARCH_CRITERIA } = await import('../src/modules/terminals/terminals.repository')
    const { terminalFrom, TERMINAL_ROW_FIELDS } = await import('../src/shared/terminal')
    const defs = TERMINAL_SEARCH_CRITERIA as readonly SearchCriterion[]
    const compiled = compileCriteria(JSON.stringify({ description: 'Caixa', kind: ['P'], active: true, paired: true }), defs)
    const [plan] = await conn.query<any[]>(
      `EXPLAIN SELECT ${TERMINAL_ROW_FIELDS} ${terminalFrom(PROBE)}
        WHERE t.tb_institution_id = ? AND t.deleted = 'N' AND (? IS NULL OR t.description LIKE ?)${compiled.sql}
        ORDER BY t.id LIMIT 25 OFFSET 0`, [INST, '%Caixa%', '%Caixa%', ...compiled.params])
    const dependent = plan.filter((r: any) => /DEPENDENT/.test(String(r.select_type)) && /^(ALL|index)$/.test(String(r.type)))
    check(`EXPLAIN da lista com 4 critérios: sem DEPENDENT SUBQUERY varrendo (${plan.map((r: any) => `${r.table}:${r.type}`).join(', ')})`, dependent.length === 0)
    // com `paired = true` o LEFT JOIN vira junção interna e o otimizador pode dirigir pelo vínculo — tanto faz quem dirige,
    // desde que as DUAS tabelas cheguem por chave (ref/eq_ref/const), nunca varridas
    check('terminal e vínculo chegam por chave (ref/eq_ref/const)', plan.every((r: any) => /^(eq_ref|ref|const|system)$/.test(String(r.type))))
  } finally {
    await conn.query(`DROP DATABASE IF EXISTS \`${PROBE}\``).catch(() => undefined)
    conn.release()
    await pool.end()
  }
  console.log(ok ? '\nPROVA OK — schema descartável apagado' : '\nPROVA FALHOU — schema descartável apagado')
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error('FALHA', e?.message ?? e); process.exit(1) })
