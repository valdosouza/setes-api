/**
 * ORDENAÇÃO DAS LISTAS escolhida pelo usuário (SETES-APP#52 a #55; PAG.E3.P1).
 *
 * O módulo DECLARA por que campos a sua lista ordena (catálogo em código, ao lado
 * da query base — o mesmo lugar dos critérios da pesquisa avançada, D-BA12); o
 * usuário só escolhe uma CHAVE e uma direção (`?sort=<chave>:asc|desc`). O texto
 * recebido nunca chega ao SQL: ele só procura uma opção da declaração.
 *
 * Regras da forma:
 * - chave desconhecida ou `sort` malformado = ordem padrão, sem erro (SETES-APP#54):
 *   a escolha fica GRAVADA na preferência do usuário e não pode travar a lista se o
 *   campo sair da tela;
 * - por ficar gravada, a `key` é contrato permanente: não se renomeia nem se reusa
 *   com outro sentido;
 * - `expr` ordena o que a LINHA mostra (o mesmo COALESCE do SELECT), sem `?` nem
 *   schema, e nunca sai da API (`publicSortOptions`);
 * - o desempate é acrescentado SEMPRE, também na ordem padrão, e é a chave completa
 *   da linha: sem ele o OFFSET repete ou pula registros (D8 da paginação);
 * - vazio (NULL) vai para o fim nas duas direções; a ordem padrão não ganha essa
 *   regra, para continuar igual à de antes.
 */

export type SortDirection = 'asc' | 'desc'

export interface SortOption {
  key:      string
  /** Chave i18n do rótulo (`sort.<modulo>.<key>`) — o app traduz. */
  labelKey: string
  /** Expressão SQL confiável (código). NUNCA sai da API. */
  expr:     string
  /** Direção com que o campo entra quando o usuário o escolhe. */
  initialDirection: SortDirection
}

/** Declaração da ordenação de uma lista — constante do repository. */
export interface ListSorting {
  options:      readonly SortOption[]
  /** Ordem de quem nunca escolheu, SEM o desempate. */
  defaultOrder: string
  /** Chave completa da linha. */
  tieBreak:     string
}

/** A ordem que vale neste request. */
export interface AppliedSort {
  key:       string
  direction: SortDirection
}

/** Projeção pública (o que o app recebe). */
export type PublicSortOption = Pick<SortOption, 'key' | 'labelKey' | 'initialDirection'>

const SORT_RE = /^([A-Za-z][A-Za-z0-9]*):(asc|desc)$/

/** Lê o `sort` da query contra a declaração; null = ordem padrão. */
export function parseSort(raw: unknown, sorting: ListSorting): AppliedSort | null {
  if (typeof raw !== 'string') return null
  const match = SORT_RE.exec(raw)
  if (!match || !sorting.options.some(o => o.key === match[1])) return null
  return { key: match[1], direction: match[2] as SortDirection }
}

/** Conteúdo do `ORDER BY` da lista, com o desempate. */
export function orderBySql(sorting: ListSorting, applied?: AppliedSort | null): string {
  const option = applied && sorting.options.find(o => o.key === applied.key)
  if (!option) return `${sorting.defaultOrder}, ${sorting.tieBreak}`
  const direction = applied.direction === 'desc' ? 'DESC' : 'ASC'
  return `(${option.expr}) IS NULL, (${option.expr}) ${direction}, ${sorting.tieBreak}`
}

export function publicSortOptions(sorting: ListSorting): PublicSortOption[] {
  return sorting.options.map(({ key, labelKey, initialDirection }) => ({ key, labelKey, initialDirection }))
}
