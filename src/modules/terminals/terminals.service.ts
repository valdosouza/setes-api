import pool from '@shared/db/connection'
import { assertSchema } from '@shared/db/schema'
import { lockInstitutionCounters } from '@shared/db/counters'
import { withDeadlockRetry } from '@shared/db/deadlock-retry'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { ListQuery, PagedRows, PublicSearchCriterion, publicCriteria } from '@shared/list'
import {
  assertNotWebTerminal, sourceKindOfInstitution, terminalKindVerdict, terminalKindRefusal, hasActiveTerminalOfKind,
  isTerminalPaired, nextTerminalId, insertTerminal, terminalDupToHttpError, TerminalKind,
} from '@shared/terminal'
import { TerminalListRow, TerminalFull, TerminalBodyInput, TerminalLookupRow } from './terminals.interface'
import { listTerminals, getTerminal, listTerminalLookup, TERMINAL_SEARCH_CRITERIA } from './terminals.repository'

/**
 * Regras do módulo terminals (frente tb_terminal, onda 0 — prompt_frente_terminal.md §9/§10):
 * - escopo SEMPRE da institution do JWT; o 0 (web) não é registro — 409 TERMINAL_WEB_RESERVED em qualquer rota com :id 0 (D-TM16);
 * - o número é cunhado pela web: `nextTerminalId` = trava da institution (1º lock — PADROES §9 regra 7) + MAX+1 contando excluídos
 *   (A-TM4); código só leitura na tela;
 * - coerência kind × ORIGEM dos cadastros (D-TM9 × D-PR47) pela regra pura `terminalKindVerdict`, sempre que uma linha NASCE ou TROCA
 *   de kind, e sempre que vira um L ATIVO (criar/trocar/reativar) — 409 TERMINAL_KIND_NOT_ALLOWED; a corrida de dois L é fechada pelo
 *   UNIQUE `uq_terminal_local_server` (coluna gerada — D-TM10) e vira o MESMO 409 pela peça;
 * - descrição viva repetida no estabelecimento = 409 TERMINAL_DESCRIPTION_TAKEN pelo UNIQUE `uq_terminal_live_description` (A-TM2);
 * - **o PAREAMENTO é o que torna o terminal real** (gates socrático/adversarial da onda 0 — ADV-TM-02, A-TM6 revista): terminal NÃO
 *   pareado é livre (kind, active, exclusão — nunca foi distribuído); terminal PAREADO (vínculo vivo em tb_terminal_holder): o `kind`
 *   não muda (A-TM3) e a exclusão é recusada — 409 TERMINAL_PAIRED — e inativar o servidor local pareado é o ATO "encerrar a
 *   transição" (D-PR48/D-TM10 item 4 — `inactivateLocalServerTerminal` da peça, chamado pelo ato na branch `merchandise`), nunca o
 *   cadastro — 409 TERMINAL_LOCAL_SERVER_ACT_REQUIRED. As três saídas (kind, active, exclusão) obedecem à MESMA porta;
 * - exclusão = soft delete (PADROES §3.1); o número nunca volta.
 */

export interface TerminalScope {
  schemaName:    string
  institutionId: number
}

export { TERMINAL_SEARCH_CRITERIA }

export async function fetchTerminalSearchCriteria(): Promise<PublicSearchCriterion[]> {
  return publicCriteria(TERMINAL_SEARCH_CRITERIA)
}

export async function fetchTerminals(query: ListQuery, scope: TerminalScope): Promise<PagedRows<TerminalListRow>> {
  return listTerminals(query, scope.schemaName, scope.institutionId)
}

export async function fetchTerminal(id: number, scope: TerminalScope): Promise<TerminalFull> {
  assertNotWebTerminal(id)
  const row = await getTerminal(id, scope.schemaName, scope.institutionId)
  if (!row) throw new HttpError(404, `Terminal ${id} não encontrado`)
  return row
}

export async function fetchTerminalLookup(filter: string, scope: TerminalScope): Promise<TerminalLookupRow[]> {
  return listTerminalLookup(filter, scope.schemaName, scope.institutionId)
}

function localServerActRequired(): HttpError {
  return new HttpError(409,
    'Inativar o servidor local pareado é o ato "encerrar a transição" do estabelecimento — não se faz pelo cadastro de terminais',
    [{ field: 'active', message: 'Servidor local pareado só é inativado pelo ato de encerrar a transição' }],
    ErrorCodes.TERMINAL_LOCAL_SERVER_ACT_REQUIRED)
}

function pairedRefusal(what: 'kind' | 'delete'): HttpError {
  return new HttpError(409,
    what === 'kind'
      ? 'Terminal já pareado com uma base — o tipo não muda mais (base nova = terminal novo)'
      : 'Terminal já pareado com uma base — não pode ser excluído (base nova = terminal novo)',
    [{ field: what === 'kind' ? 'kind' : 'id', message: 'Terminal pareado' }],
    ErrorCodes.TERMINAL_PAIRED)
}

/** Linha do terminal travada (FOR UPDATE) — a serialização de kind/active/exclusão × pareamento do setes-sync. */
async function lockTerminalRow(
  conn: any, schemaName: string, institutionId: number, id: number,
): Promise<{ kind: TerminalKind; active: 'S' | 'N' } | null> {
  const s = assertSchema(schemaName)
  const [rows] = await conn.query(
    `SELECT kind, active FROM \`${s}\`.tb_terminal
      WHERE tb_institution_id = ? AND id = ? AND deleted = 'N' FOR UPDATE`, [institutionId, id])
  return rows[0] ?? null
}

/**
 * Veredito da origem dos cadastros para o `kind` (W nada · P só PDV · L só em origem L). `activeLocal` = a linha vai ser um L ATIVO —
 * só então "já há outro L?" decide (um L inativo não é "o L"); lido depois da trava da institution (regra 13).
 */
async function assertKindAllowed(
  conn: any, scope: TerminalScope, kind: TerminalKind, activeLocal: boolean, exceptId: number | null,
): Promise<void> {
  const sourceKind = await sourceKindOfInstitution(conn, scope.institutionId)
  const hasOtherLocal = kind === 'L' && activeLocal && sourceKind === 'L'
    ? await hasActiveTerminalOfKind(conn, scope.schemaName, scope.institutionId, 'L', exceptId)
    : false
  const verdict = terminalKindVerdict(sourceKind, kind, hasOtherLocal)
  if (!verdict.allowed) throw terminalKindRefusal(verdict)
}

export async function createTerminal(input: TerminalBodyInput, scope: TerminalScope): Promise<number> {
  return withDeadlockRetry('terminals.create', { institutionId: scope.institutionId }, 3, async () => {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      const id = await nextTerminalId(conn, scope.schemaName, scope.institutionId)   // 1º lock: a institution (regra 7)
      await assertKindAllowed(conn, scope, input.kind, input.kind === 'L' && input.active === 'S', null)
      await insertTerminal(conn, scope.schemaName, scope.institutionId, id, input)
      await conn.commit()
      return id
    } catch (err) {
      await conn.rollback()
      throw terminalDupToHttpError(err) ?? err
    } finally {
      conn.release()
    }
  })
}

export async function editTerminal(id: number, input: TerminalBodyInput, scope: TerminalScope): Promise<void> {
  assertNotWebTerminal(id)
  await withDeadlockRetry('terminals.update', { institutionId: scope.institutionId, id }, 3, async () => {
    const conn = await pool.getConnection()
    try {
      await conn.beginTransaction()
      await lockInstitutionCounters(conn, scope.institutionId)   // 1º lock: quem decide "o L" serializa com quem cunha
      const current = await lockTerminalRow(conn, scope.schemaName, scope.institutionId, id)
      if (!current) throw new HttpError(404, `Terminal ${id} não encontrado`)

      const paired = await isTerminalPaired(conn, scope.schemaName, scope.institutionId, id)
      const wasActiveLocal = current.kind === 'L' && current.active === 'S'
      const becomesActiveLocal = input.kind === 'L' && input.active === 'S'
      if (paired) {
        if (input.kind !== current.kind) throw pairedRefusal('kind')             // A-TM3: o perfil já foi semeado na base
        if (wasActiveLocal && !becomesActiveLocal) throw localServerActRequired()   // D-TM10 item 4: o L pareado sai pelo ato
      }
      if (input.kind !== current.kind || (becomesActiveLocal && !wasActiveLocal)) {
        await assertKindAllowed(conn, scope, input.kind, becomesActiveLocal, id)
      }

      const s = assertSchema(scope.schemaName)
      await conn.query(
        `UPDATE \`${s}\`.tb_terminal SET description = ?, kind = ?, active = ?, updated_at = NOW()
          WHERE tb_institution_id = ? AND id = ? AND deleted = 'N'`,
        [input.description, input.kind, input.active, scope.institutionId, id])
      await conn.commit()
    } catch (err) {
      await conn.rollback()
      throw terminalDupToHttpError(err) ?? err
    } finally {
      conn.release()
    }
  })
}

/** Soft delete (PADROES §3.1): recusado com vínculo vivo (D-TM11); o número nunca volta (A-TM4). */
export async function removeTerminal(id: number, scope: TerminalScope): Promise<void> {
  assertNotWebTerminal(id)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const current = await lockTerminalRow(conn, scope.schemaName, scope.institutionId, id)
    if (!current) throw new HttpError(404, `Terminal ${id} não encontrado`)
    if (await isTerminalPaired(conn, scope.schemaName, scope.institutionId, id)) throw pairedRefusal('delete')
    const s = assertSchema(scope.schemaName)
    await conn.query(
      `UPDATE \`${s}\`.tb_terminal SET deleted = 'S', updated_at = NOW()
        WHERE tb_institution_id = ? AND id = ? AND deleted = 'N'`, [scope.institutionId, id])
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}
