/**
 * O TIPO do produto (`tb_product.kind`) e quais tipos são MERCADORIA — peça única para quem lê ou grava produto fora do serviço.
 *
 * Domínio fechado (ERP-DESKTOP-SINCRONIZADOR#8, Valdo 2026-11-29; revê a D2 da migration 019 e a D-PR4 —
 * `Vault/prompts/prompt_modulo_products.md`, Rodada 13): P (acabado), M (matéria-prima), C (consumo — "uso e consumo") e S (serviço).
 * Mercadoria é o subconjunto FECHADO P, M e C (o C segue o caminho do M e continua C na web); serviço é o S. A lista e o predicado SQL
 * saem do MESMO array, para o que a web mostra e o que ela aceita nunca divergirem (molde da `@shared/category-kind`). O banco fecha o
 * domínio com o CHECK `ck_product_kind` (migration 087, D-PR80) — com ele, `kind <> 'S'` e a lista de mercadoria são a mesma coisa.
 *
 * Nomes (parecer do `setes-conceito`, A-PR11): o `kind` de PIS/COFINS ('P' | 'C', `@shared/tax-rule/types`) e o tipo do item do pedido
 * (`MERCHANDISE_KINDS` do faturamento: Sale, Purchase, Adjust) são OUTROS domínios — por isso esta peça usa `ProductKind` e
 * `MERCHANDISE_PRODUCT_KINDS`.
 */

/** Todos os tipos de produto, na ordem do domínio. */
export const PRODUCT_KINDS = Object.freeze(['P', 'M', 'C', 'S'] as const)
export type ProductKind = (typeof PRODUCT_KINDS)[number]

/** Os tipos que são MERCADORIA (D-PR79: o cadastro da web cria e edita os três). */
export const MERCHANDISE_PRODUCT_KINDS = Object.freeze(['P', 'M', 'C'] as const)
export type MerchandiseKind = (typeof MERCHANDISE_PRODUCT_KINDS)[number]

export const isProductKind = (value: unknown): value is ProductKind =>
  typeof value === 'string' && (PRODUCT_KINDS as readonly string[]).includes(value)

export const isMerchandiseKind = (value: unknown): value is MerchandiseKind =>
  typeof value === 'string' && (MERCHANDISE_PRODUCT_KINDS as readonly string[]).includes(value)

/** Nome do CHECK que fecha o domínio em `tb_product` (migration 087 — D-PR80); o boot o confere pelo nome em cada schema. */
export const CK_PRODUCT_KIND = 'ck_product_kind'

/** O que a peça precisa do banco (cada peça declara o seu — sem importar o pool, a peça segue pura). */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

/**
 * Boot (PADROES §11 regras 11 e 16), depois das migrations: em cada schema de cliente vivo, o `ck_product_kind` da 087 existe em
 * `tb_product`, pelo NOME. Faltando, o setes-api NÃO sobe: sem ele, o setes-sync ou um SQL direto gravaria uma letra que a lista de
 * mercadoria e o `kind <> 'S'` leriam de jeitos diferentes.
 */
export async function assertProductKindChecks(q: Queryable): Promise<string> {
  const [schemas] = await q.query(
    "SELECT DISTINCT schema_name AS s FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
  const bad: string[] = []
  for (const { s } of schemas as any[]) {
    const [rows] = await q.query(
      `SELECT CONSTRAINT_NAME AS n FROM information_schema.CHECK_CONSTRAINTS
        WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_product' AND CONSTRAINT_NAME = ?`, [String(s), CK_PRODUCT_KIND])
    if ((rows as any[]).length === 0) bad.push(`${s}: tb_product.${CK_PRODUCT_KIND} ausente`)
  }
  if (bad.length) {
    throw new Error(`D-PR80: guarda do tipo do produto ausente — ${bad.join(' | ')} — confira a migration 087`)
  }
  return `${CK_PRODUCT_KIND} em ${(schemas as any[]).length} schema(s)`
}

const ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Predicado "o produto é mercadoria", para o WHERE ou o ON: `kind IN ('P', 'M', 'C')`, ou `<alias>.kind IN (...)` com o apelido da
 * tabela `tb_product` na consulta. O apelido é texto do código (nunca entrada do usuário) e é conferido.
 */
export function merchandiseKindSql(alias?: string): string {
  if (alias != null && !ALIAS.test(alias)) throw new Error(`merchandiseKindSql: apelido inválido "${alias}"`)
  const column = alias ? `${alias}.kind` : 'kind'
  return `${column} IN (${MERCHANDISE_PRODUCT_KINDS.map(k => `'${k}'`).join(', ')})`
}
