import { checkClauseForm } from '@shared/db/check-clause'
import { ibscbsPpmFromPercent } from '@shared/ibscbs-calculation'

/**
 * Registro da reforma tributária do ESTABELECIMENTO (`tb_taxes_ibscbs`, migration 090 — passo setes-api:IBS.E10.P2; decisões 2.1,
 * 2.3, 2.4 e 2.5 da frente "item sem classificação de IBS/CBS", Vault projetos/setes-api/SUBJECT/FATURAMENTO/
 * frente-item-sem-classificacao-ibscbs.md §2). Uma ou muitas regras de tributação apontam para o registro pelo elo
 * `tb_tax_rule.tb_taxes_ibscbs_id` (FK composta pela institution); o registro guarda a classificação (cClassTrib) e o percentual de
 * diferimento por tributo (`tb_taxes_ibscbs_deferral`; linha ausente = sem diferimento, o zero nunca é gravado — A-CLS4).
 *
 * Peça usada pelo módulo `taxes-ibscbs` (cadastro) e pelo `tax-rules` (o elo) — módulo nunca importa módulo. Só LÊ e TRAVA: o único
 * escritor das duas tabelas é `modules/taxes-ibscbs/taxes-ibscbs.repository.ts` (cerca adversarial-r7-gate; A-CLS9).
 */

/** O que a peça precisa do banco (sem importar o pool: o boot o passa; o cadastro passa a conexão da transação). */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

// ─── Guardas do banco (boot) ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Os três CHECK da 090, com o corpo como a migration o escreve. O boot confere o NOME e o CORPO de cada um (PADROES §11 regra 11 (f),
 * pela `checkClauseForm`): sem eles, SQL direto gravaria um código fora da forma, um tributo que o código leria como outro (a coluna é
 * `_ci`: sem o COLLATE binário, `u` passaria por `U`) ou um percentual zero ou acima de 100.
 */
export const TAXES_IBSCBS_CHECKS: ReadonlyArray<readonly [table: string, name: string, clause: string]> = Object.freeze([
  ['tb_taxes_ibscbs', 'ck_taxes_ibscbs_code', "`classification_code` REGEXP '^[0-9]{6}$'"],
  ['tb_taxes_ibscbs_deferral', 'ck_taxes_ibscbs_deferral_tax', "`tax` COLLATE utf8mb4_bin IN ('U', 'M', 'C')"],
  ['tb_taxes_ibscbs_deferral', 'ck_taxes_ibscbs_deferral_rate', '`rate` > 0 AND `rate` <= 100'],
] as const)

/** Os CHECK num schema de cliente: [] = os três presentes com o corpo da 090; senão, um problema por CHECK (a prova usa a MESMA função). */
export async function taxesIbscbsCheckProblems(q: Queryable, schema: string): Promise<string[]> {
  const [rows] = await q.query(
    `SELECT TABLE_NAME AS t, CONSTRAINT_NAME AS n, CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME IN ('tb_taxes_ibscbs', 'tb_taxes_ibscbs_deferral')`, [schema])
  const found = new Map((rows as Array<{ t: unknown; n: unknown; clause: unknown }>).map(r => [`${r.t}.${r.n}`, String(r.clause ?? '')]))
  const problems: string[] = []
  for (const [table, name, clause] of TAXES_IBSCBS_CHECKS) {
    const stored = found.get(`${table}.${name}`)
    if (stored === undefined) problems.push(`${schema}: ${table} sem o CHECK ${name}`)
    else if (checkClauseForm(stored) !== checkClauseForm(clause)) problems.push(`${schema}: ${table} com o CHECK ${name} de outra forma (${stored})`)
  }
  return problems
}

/**
 * Boot (IBS.E10.P2; PADROES §11 regra 11), DEPOIS das migrations: em cada schema de cliente vivo, os três CHECK da 090 existem com o
 * corpo da migration. Faltando ou de outra forma, o setes-api NÃO sobe.
 */
export async function assertTaxesIbscbsChecks(q: Queryable): Promise<string> {
  const [schemas] = await q.query(
    "SELECT DISTINCT schema_name AS s FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
  const bad: string[] = []
  for (const { s } of schemas as Array<{ s: unknown }>) bad.push(...await taxesIbscbsCheckProblems(q, String(s)))
  if (bad.length) {
    throw new Error(`IBS.E10.P2: guardas do registro da reforma tributária ausentes ou de outra forma — ${bad.join(' | ')} — confira a migration 090`)
  }
  return `${TAXES_IBSCBS_CHECKS.length} CHECK(s) em ${(schemas as unknown[]).length} schema(s)`
}

// ─── Diferimento (A-CLS4) ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Os tributos do diferimento, com as letras do banco: U = IBS da UF, M = IBS do município, C = CBS. */
export const DEFERRAL_TAXES = ['U', 'M', 'C'] as const
export type DeferralTax = (typeof DEFERRAL_TAXES)[number]

/**
 * O percentual de diferimento (texto ou número) normalizado como o banco o guarda (`DECIMAL(7,4)`: "8.5000"), ou `null` quando é
 * recusado. Domínio: ACIMA de 0 e até 100, com até 4 casas (RF-BC-14 e A-CLS4: o zero é "sem linha", nunca gravado). Molde do
 * `percentText` de `@shared/ibscbs-simples-rate` (privado lá): o número passa por texto, nunca por conta, e o número que o
 * arredondamento a 10 casas mudaria de verdade (`1e-11` virava 0%) é recusado; a conversão é a do motor (`ibscbsPpmFromPercent`,
 * Q-CLS14 (b)), cujo erro é apanhado AQUI — nunca vira 500. Pura: quem recusa com o campo é o DTO do cadastro.
 */
export function deferralRateText(value: unknown): string | null {
  let text: string
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    text = value.toFixed(10).replace(/0+$/, '').replace(/\.$/, '')
    if (Math.abs(Number(text) - value) > 1e-12) return null
  } else if (typeof value === 'string') {
    text = value.trim()
  } else {
    return null
  }
  if (!/^\d{1,3}(?:[.,]\d{1,4})?$/.test(text)) return null
  let ppm: number
  try {
    ppm = ibscbsPpmFromPercent(text)
  } catch {
    return null
  }
  if (ppm === 0) return null
  return `${Math.floor(ppm / 10_000)}.${String(ppm % 10_000).padStart(4, '0')}`
}

// ─── Leitura travante e contagem (cadastro e elo da regra) ───────────────────────────────────────────────────────────────────

/**
 * O registro VIVO do estabelecimento, com leitura travante compartilhada (`LOCK IN SHARE MODE`): quem liga uma regra a ele (tax-rules)
 * segura o registro até o COMMIT, e a exclusão concorrente (que trava `FOR UPDATE`) espera — PADROES §9 regra 14. `null` = inexistente,
 * excluído ou de outro estabelecimento (o filtro é a institution do token). `s` é o nome do schema já conferido (`assertSchema`).
 */
export async function lockLiveTaxesIbscbs(
  conn: Queryable, s: string, institutionId: number, id: number,
): Promise<{ id: number; classificationCode: string } | null> {
  const [rows] = await conn.query(
    `SELECT id, classification_code FROM \`${s}\`.tb_taxes_ibscbs
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' LOCK IN SHARE MODE`, [id, institutionId])
  const r = (rows as any[])[0]
  return r ? { id: Number(r.id), classificationCode: String(r.classification_code) } : null
}

/**
 * Quantas regras VIVAS do estabelecimento apontam para o registro (decisão 2.5: registro com regra ligada não é excluído pela API).
 * Fala de "regras ligadas", sem "de mercadoria": o IBS.E10.P4 soma as regras de serviço aqui (A-CLS6). Quem exclui chama DEPOIS de
 * travar o registro (`FOR UPDATE`), para ler consistente o que o concorrente gravou — PADROES §9 regra 14.
 */
export async function countLinkedRules(conn: Queryable, s: string, institutionId: number, id: number): Promise<number> {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS n FROM \`${s}\`.tb_tax_rule
      WHERE tb_taxes_ibscbs_id = ? AND tb_institution_id = ? AND deleted = 'N'`, [id, institutionId])
  return Number((rows as any[])[0]?.n ?? 0)
}
