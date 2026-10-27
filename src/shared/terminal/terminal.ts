import type { PoolConnection } from 'mysql2/promise'
import pool from '@shared/db/connection'
import { assertSchema } from '@shared/db/schema'
import { lockInstitutionCounters } from '@shared/db/counters'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { WEB_TERMINAL } from 'fiscal-api/reading'
import {
  TERMINAL_KINDS, SOURCE_KINDS, TerminalKind, SourceKind, TerminalRow, TerminalLookupRow, TerminalInput,
} from './terminal.types'

/**
 * Peça @shared/terminal — o REGISTRO dos espaços de numeração do estabelecimento (frente tb_terminal, onda 0 —
 * Infra-IA/prompts/prompt_frente_terminal.md §9, D-TM8…D-TM22; migration 074).
 *
 * - `WEB_TERMINAL` é UMA definição só, reexportada do núcleo fiscal (`fiscal-api/reading` — D-NE12): o setes-api ainda carrega
 *   ~146 literais `terminal = 0`/`terminal: 0` e uma constante local em cashier.repository.ts — a troca TOTAL pela peça é a
 *   D-TM16 e executa DEPOIS do merge de `privilegios-crud` e `merchandise` (dívida congelada pela cerca
 *   `src/__tests__/terminal-fence.test.ts`: só pode diminuir).
 * - Quem CUNHA o número do terminal trava a institution ANTES (PADROES §9 regra 7) e conta TODAS as linhas, excluídas inclusive
 *   (A-TM4 — nada se apaga, PADROES §3.1): o número nunca volta.
 * - O vínculo `tb_terminal_holder` tem produtor PRÓPRIO (o setes-sync, no pareamento — D-TM11): aqui só se LÊ. A cerca
 *   `terminal-fence.test.ts` reprova qualquer INSERT/UPDATE/DELETE nela dentro do setes-api.
 * - A coerência `kind` × origem dos cadastros (D-TM9 × D-PR47) é a regra PURA `terminalKindVerdict`; o banco fecha a corrida com o
 *   UNIQUE `uq_terminal_local_server` (coluna gerada — D-TM10, PADROES §9 regra 10: INSERT puro, colisão = 409 tipado).
 */

export { WEB_TERMINAL }

/** Rótulo do terminal 0 nas telas (D-TM16, Valdo: "Internet") — a web não tem linha em tb_terminal. */
export const WEB_TERMINAL_LABEL = 'Internet'

export function isWebTerminal(terminal: number): boolean {
  return terminal === WEB_TERMINAL
}

/** Rotas de cadastro recebendo `:id` = 0: o 0 é constante do sistema, não registro (D-TM16) — 409 tipado, nunca 404 ambíguo. */
export function assertNotWebTerminal(id: number): void {
  if (!isWebTerminal(id)) return
  throw new HttpError(409,
    `O terminal 0 é a web ("${WEB_TERMINAL_LABEL}"): constante do sistema, não um registro — nada a ler, editar ou excluir`,
    [{ field: 'id', message: 'Terminal 0 é reservado à web' }], ErrorCodes.TERMINAL_WEB_RESERVED)
}

/** Qualquer coisa que execute SQL: o pool ou a CONEXÃO da transação em curso. */
export interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<any>
}

// ---------------------------------------------------------------------------------------------------------------------
// Origem dos cadastros da institution (o FATO da D-PR47 — `tb_institution.source_kind`, migration 072 da branch `merchandise`)
// ---------------------------------------------------------------------------------------------------------------------

/** A sonda da coluna vale por TTL (gate socrático §10.8): um processo vivo que atravessa a aplicação da 072 por OUTRO processo
 *  (árvore viva × worktree no mesmo dev) passa a ler o fato declarado em até 60 s — nunca "duas verdades até o restart". */
export const SOURCE_KIND_PROBE_TTL_MS = 60_000
let sourceKindColumnKnown: { value: boolean; expires: number } | null = null

/** Testes / injeção: esquece a sonda da coluna `source_kind`. */
export function resetSourceKindProbe(): void { sourceKindColumnKnown = null }

async function hasSourceKindColumn(q: Queryable): Promise<boolean> {
  if (sourceKindColumnKnown === null || sourceKindColumnKnown.expires <= Date.now()) {
    const [rows] = await q.query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = 'setes_central' AND TABLE_NAME = 'tb_institution' AND COLUMN_NAME = 'source_kind'`)
    sourceKindColumnKnown = { value: Number(rows[0]?.n ?? 0) > 0, expires: Date.now() + SOURCE_KIND_PROBE_TTL_MS }
  }
  return sourceKindColumnKnown.value
}

/**
 * Lê a ORIGEM dos cadastros da institution (W/L/P — D-PR47). INTERINO até o merge da branch `merchandise`: lá o fato é a coluna
 * `tb_institution.source_kind` lida por `sourceKindOf` de `@shared/catalog-owner` — na fusão, esta função passa a DELEGAR àquela
 * (um leitor só; a onda 1 do grupo resolve a FUNDADORA pelo `groupInstitutionId` — D-TM10). Enquanto a coluna não existe no
 * `main`, cai na MESMA regra do backfill da 072: chave do sincronizador VIVA (`deleted = 'N'`, ativa OU pausada — a pausa não
 * muda o dono, D-PR48) = 'L'; sem chave = 'W' ('P' não nasce de inferência — é declarado no cadastro).
 * Dentro de transação passe a conexão dela (nunca 2ª conexão do pool — C1 do gate TZ-1).
 */
export async function sourceKindOfInstitution(q: Queryable, institutionId: number): Promise<SourceKind> {
  if (await hasSourceKindColumn(q)) {
    const [rows] = await q.query(
      `SELECT source_kind AS sourceKind FROM setes_central.tb_institution WHERE id = ? AND deleted = 'N'`, [institutionId])
    const value = rows[0]?.sourceKind
    if (!SOURCE_KINDS.includes(value)) {
      throw new HttpError(409, `Origem dos cadastros do estabelecimento ${institutionId} ilegível (${String(value)}) — fato declarado no cadastro (D-PR47)`,
        undefined, ErrorCodes.TERMINAL_KIND_NOT_ALLOWED)
    }
    return value
  }
  const [rows] = await q.query(
    `SELECT EXISTS(SELECT 1 FROM setes_central.tb_sync_api_key k
                    WHERE k.tb_institution_id = ? AND k.deleted = 'N') AS hasKey`, [institutionId])
  return Number(rows[0]?.hasKey ?? 0) === 1 ? 'L' : 'W'
}

// ---------------------------------------------------------------------------------------------------------------------
// Regra PURA: que terminal cada origem admite (D-TM9, conferida contra a D-PR47 na Rodada 1)
// ---------------------------------------------------------------------------------------------------------------------

export type TerminalKindVerdict =
  | { allowed: true }
  | { allowed: false; reason: 'web-institution' | 'pdv-only' | 'local-server-taken' }

/**
 * institution W não registra terminal >= 1 (a web é a única fonte); institution P só terminais P (a web é dona dos cadastros, os
 * PDVs mandam movimento); institution L admite UM servidor local ATIVO (o escritor dos cadastros) + N PDVs. `hasOtherActiveLocal` =
 * já existe OUTRO terminal L ativo e vivo (lido depois da trava da institution — o UNIQUE do banco decide a corrida).
 */
export function terminalKindVerdict(
  sourceKind: SourceKind, kind: TerminalKind, hasOtherActiveLocal: boolean,
): TerminalKindVerdict {
  if (sourceKind === 'W') return { allowed: false, reason: 'web-institution' }
  if (kind === 'P') return { allowed: true }
  if (sourceKind !== 'L') return { allowed: false, reason: 'pdv-only' }
  if (hasOtherActiveLocal) return { allowed: false, reason: 'local-server-taken' }
  return { allowed: true }
}

const KIND_REFUSAL_MESSAGE: Record<Exclude<TerminalKindVerdict, { allowed: true }>['reason'], string> = {
  'web-institution':    'Estabelecimento nativo da web não registra terminal — a web é a única fonte do movimento (D-TM9/D-PR47)',
  'pdv-only':           'Estabelecimento em modo PDV só registra terminais PDV — o servidor local do desktop não existe nele (D-TM9)',
  'local-server-taken': 'Este estabelecimento já tem um servidor local ativo — só há UM escritor dos cadastros (D-TM10)',
}

/** O MOTIVO vai também em `fields[].message` (gate socrático §10.8): a ponte do app que ancora por campo mostra só a mensagem do
 *  campo — os três motivos do 409 não podem virar uma frase só. */
export function terminalKindRefusal(verdict: Exclude<TerminalKindVerdict, { allowed: true }>): HttpError {
  return new HttpError(409, KIND_REFUSAL_MESSAGE[verdict.reason],
    [{ field: 'kind', message: KIND_REFUSAL_MESSAGE[verdict.reason] }],
    ErrorCodes.TERMINAL_KIND_NOT_ALLOWED)
}

// ---------------------------------------------------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------------------------------------------------

/** Colunas da linha do terminal com o vínculo (LEFT JOIN 1:1 na query base — Onda 2 da pesquisa avançada). Aliases: t, h. */
export const TERMINAL_ROW_FIELDS =
  `t.id, t.description, t.kind, t.active,
   (h.tb_terminal_id IS NOT NULL) AS paired,
   h.created_at AS pairedAt`

export function terminalFrom(schemaName: string): string {
  const s = assertSchema(schemaName)
  return `FROM \`${s}\`.tb_terminal t
          LEFT JOIN \`${s}\`.tb_terminal_holder h
                 ON h.tb_institution_id = t.tb_institution_id AND h.tb_terminal_id = t.id AND h.deleted = 'N'`
}

/** O driver devolve `(x IS NOT NULL)` como 0/1 — a fronteira entrega boolean. */
export function toTerminalRow(r: any): TerminalRow {
  return {
    id: Number(r.id), description: r.description, kind: r.kind, active: r.active,
    paired: Number(r.paired) === 1, pairedAt: r.pairedAt ?? null,
  }
}

export async function findTerminal(
  q: Queryable, schemaName: string, institutionId: number, id: number,
): Promise<TerminalRow | null> {
  const [rows] = await q.query(
    `SELECT ${TERMINAL_ROW_FIELDS} ${terminalFrom(schemaName)}
      WHERE t.tb_institution_id = ? AND t.id = ? AND t.deleted = 'N'`, [institutionId, id])
  return rows[0] ? toTerminalRow(rows[0]) : null
}

/** Lista de apoio (`{ id, name }` — D-BA21): terminais vivos e ATIVOS do estabelecimento; o 0 não está aqui (constante). */
export async function listTerminalsLookup(
  q: Queryable, schemaName: string, institutionId: number, like: string | null,
): Promise<TerminalLookupRow[]> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT t.id, t.description AS name, t.kind, t.active
       FROM \`${s}\`.tb_terminal t
      WHERE t.tb_institution_id = ? AND t.deleted = 'N' AND t.active = 'S'
        AND (? IS NULL OR t.description LIKE ?)
      ORDER BY t.id
      LIMIT 100`, [institutionId, like, like])
  return rows.map((r: any) => ({ id: Number(r.id), name: r.name, kind: r.kind, active: r.active }))
}

/** Existe OUTRO terminal `kind` ativo e vivo? Leitura CONSISTENTE depois da trava da institution (regra 13 do §9). */
export async function hasActiveTerminalOfKind(
  q: Queryable, schemaName: string, institutionId: number, kind: TerminalKind, exceptId: number | null = null,
): Promise<boolean> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT 1 FROM \`${s}\`.tb_terminal
      WHERE tb_institution_id = ? AND kind = ? AND active = 'S' AND deleted = 'N' AND (? IS NULL OR id <> ?)
      LIMIT 1`, [institutionId, kind, exceptId, exceptId])
  return rows.length > 0
}

/** Uma base detém este terminal (vínculo vivo — D-TM11)? Lido depois da trava da linha do terminal. */
export async function isTerminalPaired(
  q: Queryable, schemaName: string, institutionId: number, id: number,
): Promise<boolean> {
  const s = assertSchema(schemaName)
  const [rows] = await q.query(
    `SELECT 1 FROM \`${s}\`.tb_terminal_holder
      WHERE tb_institution_id = ? AND tb_terminal_id = ? AND deleted = 'N' LIMIT 1`, [institutionId, id])
  return rows.length > 0
}

// ---------------------------------------------------------------------------------------------------------------------
// Cunhagem e escrita
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Número do terminal = MAX+1 sobre TODAS as linhas do estabelecimento (excluídas inclusive — A-TM4), SOB a trava da institution
 * (`lockInstitutionCounters` = 1º lock da transação — PADROES §9 regra 7) e pelo prefixo da PK (institution, id) — regra 5.
 */
export async function nextTerminalId(conn: PoolConnection, schemaName: string, institutionId: number): Promise<number> {
  const s = assertSchema(schemaName)
  await lockInstitutionCounters(conn, institutionId)
  const [rows] = await conn.query<any[]>(
    `SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM \`${s}\`.tb_terminal WHERE tb_institution_id = ? FOR UPDATE`,
    [institutionId])
  return Number(rows[0].nextId)
}

/** INSERT PURO (regra 10 — a tabela tem UNIQUE além da PK): a colisão sobe como ER_DUP_ENTRY → `terminalDupToHttpError`. */
export async function insertTerminal(
  conn: Queryable, schemaName: string, institutionId: number, id: number, input: TerminalInput,
): Promise<void> {
  const s = assertSchema(schemaName)
  await conn.query(
    `INSERT INTO \`${s}\`.tb_terminal (tb_institution_id, id, description, kind, active, created_at, updated_at, deleted)
     VALUES (?, ?, ?, ?, ?, NOW(), NOW(), 'N')`,
    [institutionId, id, input.description, input.kind, input.active])
}

/**
 * O ato "encerrar a transição" (D-PR48 — `endLegacyTransitionTx`, branch `merchandise`) INATIVA o servidor local (D-TM10 item 4) —
 * esta é a única porta que escreve `active = 'N'` num terminal L. Chamar DENTRO da transação do ato, depois do UPDATE do fato.
 * Devolve quantos terminais L vivos foram inativados (0 = o estabelecimento não tinha servidor local registrado).
 */
export async function inactivateLocalServerTerminal(
  conn: Queryable, schemaName: string, institutionId: number,
): Promise<number> {
  const s = assertSchema(schemaName)
  const [result] = await conn.query(
    `UPDATE \`${s}\`.tb_terminal SET active = 'N', updated_at = NOW()
      WHERE tb_institution_id = ? AND kind = 'L' AND active = 'S' AND deleted = 'N'`, [institutionId])
  return Number(result?.affectedRows ?? 0)
}

/** ER_DUP_ENTRY dos UNIQUE de negócio → 409 tipado pelo NOME do índice (nunca "Duplicate entry" cru ao usuário). */
export function terminalDupToHttpError(err: unknown): HttpError | null {
  const e = err as { code?: string; sqlMessage?: string; message?: string } | null
  if (!e || e.code !== 'ER_DUP_ENTRY') return null
  const key = /for key '(?:[^'.]+\.)?([A-Za-z0-9_]+)'/.exec(e.sqlMessage ?? e.message ?? '')?.[1]
  if (key === 'uq_terminal_live_description') {
    return new HttpError(409, 'Já existe um terminal com esta descrição neste estabelecimento',
      [{ field: 'description', message: 'Descrição já usada por outro terminal' }], ErrorCodes.TERMINAL_DESCRIPTION_TAKEN)
  }
  if (key === 'uq_terminal_local_server') {
    return terminalKindRefusal({ allowed: false, reason: 'local-server-taken' })
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// Boot: o CHECK binário e os UNIQUE de cada schema conferidos pelo NOME + sonda (PADROES §11 regra 11 — D-F45/D-IB26)
// ---------------------------------------------------------------------------------------------------------------------

export const TERMINAL_CHECKS = ['ck_terminal_id', 'ck_terminal_kind', 'ck_terminal_active', 'ck_terminal_deleted'] as const
export const TERMINAL_HOLDER_CHECKS = ['ck_terminal_holder_terminal', 'ck_terminal_holder_uuid', 'ck_terminal_holder_deleted'] as const
export const TERMINAL_UNIQUES = ['uq_terminal_local_server', 'uq_terminal_live_description'] as const
export const TERMINAL_HOLDER_UNIQUES = ['uq_terminal_holder_uuid'] as const

const PROBE_ID = 2147483647
const PROBE_DESCRIPTION = '[sonda do boot — D-TM9/D-TM10, nunca gravada]'

function checkNameOf(err: unknown): string | null {
  const e = err as { errno?: number; sqlMessage?: string; message?: string } | null
  if (!e || !(e.errno === 4025 || e.errno === 3819)) return null
  return /ck_[a-z_]+/.exec(e.sqlMessage ?? e.message ?? '')?.[0] ?? '(sem nome)'
}

/**
 * Um schema: nomes das constraints/índices no information_schema + 3 sondas numa transação SEMPRE desfeita — valor fora do domínio
 * ('X'), a minúscula de um válido ('l') e `id = 0` (o 0 nunca é linha — D-TM16), cada uma recusada pela constraint ESPERADA.
 */
export async function assertTerminalSchemaFor(q: Pick<typeof pool, 'getConnection'>, schemaName: string, institutionId: number): Promise<void> {
  const s = assertSchema(schemaName)
  const conn = await q.getConnection()
  try {
    const [cks] = await conn.query<any[]>(
      `SELECT TABLE_NAME AS t, CONSTRAINT_NAME AS c FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME IN ('tb_terminal', 'tb_terminal_holder')`, [s])
    const found = new Set(cks.map((r: any) => `${r.t}.${r.c}`))
    const missingChecks = [
      ...TERMINAL_CHECKS.map(c => `tb_terminal.${c}`),
      ...TERMINAL_HOLDER_CHECKS.map(c => `tb_terminal_holder.${c}`),
    ].filter(c => !found.has(c))
    if (missingChecks.length) throw new Error(`${s}: CHECK ausente em tb_terminal/_holder: ${missingChecks.join(', ')} (migration 074)`)

    const [idx] = await conn.query<any[]>(
      `SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('tb_terminal', 'tb_terminal_holder') AND NON_UNIQUE = 0`, [s])
    const foundIdx = new Set(idx.map((r: any) => `${r.t}.${r.i}`))
    const missingIdx = [
      ...TERMINAL_UNIQUES.map(i => `tb_terminal.${i}`),
      ...TERMINAL_HOLDER_UNIQUES.map(i => `tb_terminal_holder.${i}`),
    ].filter(i => !foundIdx.has(i))
    if (missingIdx.length) throw new Error(`${s}: UNIQUE ausente em tb_terminal/_holder: ${missingIdx.join(', ')} (migration 074)`)

    const probes: Array<{ label: string; id: number; kind: string; expect: string }> = [
      { label: "kind fora do domínio ('X')", id: PROBE_ID, kind: 'X', expect: 'ck_terminal_kind' },
      { label: "kind em minúscula ('l')",    id: PROBE_ID, kind: 'l', expect: 'ck_terminal_kind' },
      { label: 'id = 0 (o 0 é constante — D-TM16)', id: 0, kind: 'P', expect: 'ck_terminal_id' },
    ]
    for (const p of probes) {
      await conn.beginTransaction()
      let refusedBy: string | null = null
      let accepted = false
      try {
        await conn.query(
          `INSERT INTO \`${s}\`.tb_terminal (tb_institution_id, id, description, kind, active, created_at, updated_at, deleted)
           VALUES (?, ?, ?, ?, 'S', NOW(), NOW(), 'N')`, [institutionId, p.id, PROBE_DESCRIPTION, p.kind])
        accepted = true
      } catch (err) {
        refusedBy = checkNameOf(err)
        if (refusedBy === null) throw err
      } finally {
        try { await conn.rollback() } catch { /* conexão pode ter caído — o release resolve */ }
      }
      if (accepted) throw new Error(`${s}: o banco ACEITOU ${p.label} em tb_terminal — o motor não aplica o CHECK (PADROES §11 regra 11)`)
      if (refusedBy !== p.expect) throw new Error(`${s}: ${p.label} recusado por "${refusedBy}", esperado ${p.expect}`)
    }
  } finally {
    conn.release()
  }
}

/** Todos os schemas ATIVOS (server.ts, depois do runner). */
export async function assertTerminalSchema(q: Pick<typeof pool, 'query' | 'getConnection'> = pool): Promise<string> {
  const [rows] = await q.query(
    `SELECT id, schema_name AS schemaName FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N'`)
  for (const r of rows as any[]) await assertTerminalSchemaFor(q, r.schemaName, Number(r.id))
  return `ok (${(rows as any[]).length} schema(s))`
}

export { TERMINAL_KINDS, SOURCE_KINDS }
export type { TerminalKind, SourceKind, TerminalRow, TerminalLookupRow, TerminalInput }
