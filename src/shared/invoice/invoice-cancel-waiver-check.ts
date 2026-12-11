import { checkClauseForm } from '@shared/db/check-clause'

/**
 * O CHECK da chave de acesso do "manter a nota" (`tb_invoice_cancel_waiver.access_key`, criado pela migration 067 e trocado pela 089 —
 * setes-api:CNPJ.E4.P2; D-CJ4 e D-CJ36 em Vault/prompts/prompt_frente_cnpj_alfanumerico.md §6.1 e §14).
 *
 * Corpo: tamanho 44 ou 50 E letras MAIÚSCULAS ou números, em BINÁRIO. A coluna é `utf8mb4_unicode_ci` — sem o COLLATE o REGEXP aceita
 * minúscula; sem o tamanho, a chave seguida de uma quebra de linha (o `$` do REGEXP casa antes dela). A 089 mantém o NOME da 067: o nome
 * sozinho não distingue o CHECK antigo do novo, por isso o boot confere o CORPO.
 */
export const CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY = 'ck_invoice_cancel_waiver_access_key'
/** O corpo como a migration 089 o escreve (o boot compara a FORMA — `checkClauseForm`). */
export const CANCEL_WAIVER_ACCESS_KEY_CLAUSE =
  "CHAR_LENGTH(`access_key`) IN (44, 50) AND `access_key` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"

/** O que a peça precisa do banco (sem importar o pool: o boot o passa, a prova em descartável passa a conexão dela). */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

/** O CHECK num schema de cliente: null = presente com o corpo da 089; senão, o problema (a prova em descartável usa a MESMA função). */
export async function cancelWaiverAccessKeyCheckProblem(q: Queryable, schema: string): Promise<string | null> {
  const [rows] = await q.query(
    `SELECT CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_invoice_cancel_waiver' AND CONSTRAINT_NAME = ?`,
    [schema, CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY])
  const found = rows as Array<{ clause: unknown }>
  if (found.length === 0) return `${schema}: tb_invoice_cancel_waiver sem o CHECK ${CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY}`
  if (checkClauseForm(String(found[0].clause ?? '')) !== checkClauseForm(CANCEL_WAIVER_ACCESS_KEY_CLAUSE)) {
    return `${schema}: tb_invoice_cancel_waiver com o CHECK ${CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY} de outra forma (${String(found[0].clause)})`
  }
  return null
}

/**
 * Boot (D-CJ4 + D-CJ36; PADROES §11 regras 11 e 16), DEPOIS das migrations: em cada schema de cliente vivo, o CHECK da chave existe com o
 * corpo da 089. Faltando ou com o corpo da 067, o setes-api NÃO sobe.
 */
export async function assertCancelWaiverAccessKeyChecks(q: Queryable): Promise<string> {
  const [schemas] = await q.query(
    "SELECT DISTINCT schema_name AS s FROM setes_central.tb_institution WHERE active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
  const bad: string[] = []
  for (const { s } of schemas as Array<{ s: unknown }>) {
    const problem = await cancelWaiverAccessKeyCheckProblem(q, String(s))
    if (problem) bad.push(problem)
  }
  if (bad.length) {
    throw new Error(`D-CJ36: chave do "manter a nota" sem a guarda do banco — ${bad.join(' | ')} — confira a migration 089`)
  }
  return `${CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY} em ${(schemas as unknown[]).length} schema(s)`
}
