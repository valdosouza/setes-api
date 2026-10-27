import type { TerminalRow, TerminalInput, TerminalLookupRow, TerminalKind } from '@shared/terminal'

/**
 * Tipos do módulo terminals — REGISTRO dos terminais do estabelecimento (frente tb_terminal, onda 0 —
 * Infra-IA/prompts/prompt_frente_terminal.md §9; migration 074). Espelho no app: apps/web/lib/app/modules/terminals/.
 *
 * O terminal 0 (a web, "Internet") é CONSTANTE sem linha (D-TM16): a lista mostra só as INSTALAÇÕES (id >= 1) — servidor local
 * do desktop (L) e PDVs (P). O número é cunhado pela web (MAX+1 contando excluídos — A-TM4; código só leitura na tela). O vínculo
 * "pareado em …" é lido de tb_terminal_holder, que só o setes-sync escreve (D-TM11).
 */

export type TerminalListRow = TerminalRow

export interface TerminalFull extends TerminalRow {
  /** O rótulo do kind é do app (i18n) — aqui só a letra. */
  kind: TerminalKind
}

export type TerminalBodyInput = TerminalInput

export type { TerminalLookupRow }
