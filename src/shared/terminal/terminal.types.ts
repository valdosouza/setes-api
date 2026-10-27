/**
 * Tipos da peça @shared/terminal (frente tb_terminal — Infra-IA/prompts/prompt_frente_terminal.md §9, onda 0).
 *
 * Um TERMINAL é o ESPAÇO DE NUMERAÇÃO do movimento de um estabelecimento (parecer do guardião, §3): quem cunha os ids de
 * pedido, nota e título. O 0 é a WEB — CONSTANTE sem linha (D-TM16); cada INSTALAÇÃO que sincroniza é uma linha `id >= 1`
 * de `tb_terminal` com o seu `kind` (D-TM9): L = servidor local do desktop · P = PDV. Terminal não é a máquina, não é a
 * instalação do sincronizador e não é a base Firebird — a base é o DETENTOR (`tb_terminal_holder`, escrito só pelo
 * setes-sync no pareamento — D-TM11).
 */

/** L = servidor local do desktop (escreve os cadastros quando a institution é L) · P = PDV (só movimento). */
export const TERMINAL_KINDS = ['L', 'P'] as const
export type TerminalKind = typeof TERMINAL_KINDS[number]

/** A ORIGEM dos cadastros da institution (D-PR47 — `tb_institution.source_kind`, branch `merchandise`): W nativo web ·
 *  L transição do desktop legado · P PDV. Mesmas letras do kind do terminal, de propósito (parecer do guardião da Rodada 7).
 *  ⚠️ Definição INTERINA: na fusão com a `merchandise` este alfabeto passa a ser REEXPORTADO de `@shared/catalog-owner`
 *  (UMA definição — guardião, 2026-10-21), nunca redefinido aqui. */
export const SOURCE_KINDS = ['W', 'L', 'P'] as const
export type SourceKind = typeof SOURCE_KINDS[number]

export interface TerminalRow {
  id:          number
  description: string
  kind:        TerminalKind
  active:      'S' | 'N'
  /** true = uma base já detém este terminal (linha viva em tb_terminal_holder — D-TM11). */
  paired:      boolean
  /** Instante do pareamento (UTC do banco; a fronteira HTTP converte para a zona — PADROES §10) ou null. */
  pairedAt:    string | Date | null
}

export interface TerminalInput {
  description: string
  kind:        TerminalKind
  active:      'S' | 'N'
}

/** Contrato `{ id, name }` das listas de apoio (D-BA21) + o que a tela precisa para rotular. */
export interface TerminalLookupRow {
  id:     number
  name:   string
  kind:   TerminalKind
  active: 'S' | 'N'
}
