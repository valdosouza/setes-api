import { checkClauseForm } from '@shared/db/check-clause'

/**
 * O CHECK BINÁRIO de forma da inscrição federal da pessoa jurídica (`setes_central.tb_company.cnpj`) — script central 85
 * (setes-api:CNPJ.E4.P2; D-CJ4, D-CJ30, D-CJ31 em Vault/prompts/prompt_frente_cnpj_alfanumerico.md).
 *
 * A forma canônica: 12 letras MAIÚSCULAS ou números + 2 dígitos, sem máscara (o DV é da peça `FederalId` do núcleo; o banco confere só a
 * forma). A coluna segue `utf8mb4_general_ci` (D-CJ4) — o COLLATE binário no corpo é o que recusa a minúscula. O NOME é contrato com o
 * setes-sync, que traduz a recusa deste CHECK (errno 4025/3819 + o nome na mensagem) em 422 `CNPJ_FORM` (`CNPJ_FORM_CHECK`,
 * setes-sync/src/shared/fiscal/fiscal.repository.ts) — mudar o nome quebra os dois grupos.
 */
export const CK_COMPANY_CNPJ_FORM = 'ck_company_cnpj_form'
/** O corpo como o script 85 o escreve (o boot compara a FORMA — `checkClauseForm`). */
export const COMPANY_CNPJ_FORM_CLAUSE = "`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$'"
const SCRIPT = 'sql/85_company_cnpj_form_ddl.sql'

/** O que a peça precisa do banco (sem importar o pool: o boot o passa, a prova em descartável passa a conexão dela). */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

/**
 * O CHECK num schema central: null = presente com o corpo esperado; senão, o problema. A prova em schema descartável
 * (scripts/prove-cnpj-e4-p2-checks.ts) usa a MESMA função.
 */
export async function companyCnpjFormProblem(q: Queryable, schema: string): Promise<string | null> {
  const [rows] = await q.query(
    `SELECT CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_company' AND CONSTRAINT_NAME = ?`, [schema, CK_COMPANY_CNPJ_FORM])
  const found = rows as Array<{ clause: unknown }>
  if (found.length === 0) return `${schema}.tb_company sem o CHECK ${CK_COMPANY_CNPJ_FORM}`
  if (checkClauseForm(String(found[0].clause ?? '')) !== checkClauseForm(COMPANY_CNPJ_FORM_CLAUSE)) {
    return `${schema}.tb_company com o CHECK ${CK_COMPANY_CNPJ_FORM} de outra forma (${String(found[0].clause)})`
  }
  return null
}

/**
 * Boot (D-CJ4 — "provado no boot pelo NOME"; PADROES §11 regra 11), ANTES das migrations: em `setes_central`, o CHECK existe com o corpo
 * BINÁRIO esperado. Faltando ou diferente (um corpo sem o COLLATE aceitaria a minúscula; um `[0-9a-z]` aceitaria só ela), o setes-api NÃO
 * sobe — sem ele, o setes-sync ou um SQL direto gravaria um CNPJ que a UNIQUE `_ci` igualaria a outro. O boot passa a conta de
 * MIGRAÇÃO (setes-api:AUTH.E7.P4, PM-57): no MariaDB 10.4 o `information_schema.CHECK_CONSTRAINTS` só mostra o central a quem tem
 * privilégio NO BANCO, e a conta do app só tem privilégio por tabela — por ela a sonda veria 0 CHECKs.
 */
export async function assertCompanyCnpjFormCheck(q: Queryable, schema = 'setes_central'): Promise<string> {
  const problem = await companyCnpjFormProblem(q, schema)
  if (problem) {
    throw new Error(`D-CJ4: forma do CNPJ sem a guarda do banco — ${problem} — aplique o script ${SCRIPT} em ${schema} ANTES do setes-api`)
  }
  return `${CK_COMPANY_CNPJ_FORM} ok`
}
