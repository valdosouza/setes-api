import { checkClauseForm } from '@shared/db/check-clause'
import { DELEGABLE_SUPER_INTERFACES } from '@shared/auth/delegable-interfaces'

/**
 * A marca "tela só da Setes" no catálogo central (`setes_central.tb_interface.vendor_only`), criada pelo script central 89
 * (setes-api:MENU.E3.P6, PM-42; `SETES-APP#40`; parecer Vault/projetos/setes-api/SUBJECT/MENU/parecer-menu-e3-p6-marca-tela-da-setes.md).
 *
 * A marca diz DE QUEM é a tela — da Setes, a casa que vende —, não quem a vê (isso é a `vw_user_access`). Dela saem três consequências:
 * a tela não vai ao menu do cliente, não se vende e não entra no cadastro de módulos. Antes a regra saía do NOME do grupo padrão
 * ("Super"); o `group_default` agora é só o rótulo do arranjo, que o Super pode renomear sem mudar quem vê a tela.
 *
 * Forma (decisões do Valdo de 2026-12-23, parecer §9): `char(1)` 'S'/'N', `utf8mb4_general_ci`, NOT NULL **sem DEFAULT** (flag de
 * catálogo — PADROES §2; quem grava a tela grava a marca), CHECK BINÁRIO `ck_interface_vendor_only` (PADROES §11 regra 11).
 * As delegáveis da D-PV11 continuam marcadas (são telas da Setes); a lista delas segue no código (`DELEGABLE_SUPER_INTERFACES`).
 */
export const VENDOR_ONLY_COLUMN = 'vendor_only'
export const CK_INTERFACE_VENDOR_ONLY = 'ck_interface_vendor_only'
/** O corpo como o script 89 o escreve (o boot compara a FORMA — `checkClauseForm`). */
export const INTERFACE_VENDOR_ONLY_CLAUSE = "`vendor_only` COLLATE utf8mb4_bin IN ('S','N')"
/** O predicado da tela do CLIENTE, um só para os leitores (menu, cadastro de módulos, "vendável"). */
export const SQL_CLIENT_INTERFACE = "i.vendor_only = 'N'"
/** O predicado da tela da Setes (as delegáveis da D-PV11 são marcadas por construção). */
export const SQL_VENDOR_INTERFACE = "i.vendor_only = 'S'"
const SCRIPT = 'sql/89_interface_vendor_only_ddl.sql'

/** O que a peça precisa do banco (sem importar o pool: o boot passa o da conta de migração, a prova em descartável a conexão dela). */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<any> }

/**
 * A marca num schema central: null = na forma; senão, os problemas. Confere a coluna (`char(1)`, `utf8mb4_general_ci`, NOT NULL, SEM
 * DEFAULT — DEFAULT presente é o ato do 89 pela metade), o CHECK pelo NOME com o corpo pela forma, e que toda chave delegável (`keys`)
 * está viva e marcada (delegável sem a marca seria tela do cliente com concessão só do Super — contradiz a D-PV11 (c)). A prova em
 * schema descartável (scripts/prove-menu-e3-p6-vendor-only.ts) usa a MESMA função.
 */
export async function interfaceVendorOnlyProblem(
  q: Queryable, schema: string, keys: readonly string[] = DELEGABLE_SUPER_INTERFACES,
): Promise<string | null> {
  const problems: string[] = []
  const [cols] = await q.query(
    `SELECT DATA_TYPE AS type, CHARACTER_MAXIMUM_LENGTH AS len, COLLATION_NAME AS coll, IS_NULLABLE AS nullable,
            COLUMN_DEFAULT AS dflt
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tb_interface' AND COLUMN_NAME = ?`, [schema, VENDOR_ONLY_COLUMN])
  const col = (cols as any[])[0]
  if (!col) {
    problems.push(`${schema}.tb_interface sem a coluna ${VENDOR_ONLY_COLUMN}`)
  } else {
    if (String(col.type).toLowerCase() !== 'char' || Number(col.len) !== 1 || col.coll !== 'utf8mb4_general_ci') {
      problems.push(`${schema}.tb_interface.${VENDOR_ONLY_COLUMN} com outra forma (${col.type}(${col.len}) ${col.coll})`)
    }
    if (String(col.nullable).toUpperCase() !== 'NO') problems.push(`${schema}.tb_interface.${VENDOR_ONLY_COLUMN} aceita NULL`)
    // o MariaDB devolve COLUMN_DEFAULT 'NULL' (texto) ou NULL para "sem default" em NOT NULL — qualquer outro valor é DEFAULT presente
    if (col.dflt !== null && col.dflt !== undefined && String(col.dflt).toUpperCase() !== 'NULL') {
      problems.push(`${schema}.tb_interface.${VENDOR_ONLY_COLUMN} com DEFAULT ${String(col.dflt)} (o ato do script 89 ficou pela metade)`)
    }
  }
  const [checks] = await q.query(
    `SELECT CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'tb_interface' AND CONSTRAINT_NAME = ?`, [schema, CK_INTERFACE_VENDOR_ONLY])
  const found = checks as Array<{ clause: unknown }>
  if (found.length === 0) {
    problems.push(`${schema}.tb_interface sem o CHECK ${CK_INTERFACE_VENDOR_ONLY}`)
  } else if (checkClauseForm(String(found[0].clause ?? '')) !== checkClauseForm(INTERFACE_VENDOR_ONLY_CLAUSE)) {
    problems.push(`${schema}.tb_interface com o CHECK ${CK_INTERFACE_VENDOR_ONLY} de outra forma (${String(found[0].clause)})`)
  }
  // a coerência das delegáveis só se lê com a coluna lá (sem ela, o SELECT falharia por outra causa)
  if (col && keys.length > 0) {
    const [rows] = await q.query(
      `SELECT i18n_key AS k, vendor_only AS v FROM \`${schema}\`.tb_interface WHERE deleted = 'N' AND i18n_key IN (?)`, [keys])
    const byKey = new Map((rows as any[]).map(r => [String(r.k), String(r.v)]))
    for (const k of keys) {
      if (!byKey.has(k)) problems.push(`tela delegável ${k} ausente ou excluída em ${schema}.tb_interface (D-PV11)`)
      else if (byKey.get(k) !== 'S') problems.push(`tela delegável ${k} sem a marca ${VENDOR_ONLY_COLUMN} = 'S' (D-PV11)`)
    }
  }
  return problems.length ? problems.join('; ') : null
}

/**
 * Boot (PM-42, `SETES-APP#40`): sem a marca na forma, o setes-api NÃO sobe — o menu do cliente, o cadastro de módulos e o "vendável"
 * leem `vendor_only`, e uma coluna ausente derrubaria cada leitura; com o DEFAULT ainda lá, o ato do 89 não terminou. O boot passa a
 * conta de MIGRAÇÃO (setes-api:AUTH.E7.P4, PM-57): no MariaDB 10.4 o `information_schema.CHECK_CONSTRAINTS` só mostra o central a quem
 * tem privilégio NO BANCO, e a conta do app só tem privilégio por tabela — por ela a sonda veria 0 CHECKs.
 */
export async function assertInterfaceVendorOnly(q: Queryable, schema = 'setes_central'): Promise<string> {
  const problem = await interfaceVendorOnlyProblem(q, schema)
  if (problem) {
    throw new Error(`PM-42: marca "tela só da Setes" fora da forma — ${problem} — aplique o script ${SCRIPT} em ${schema} ANTES do setes-api`)
  }
  return `${CK_INTERFACE_VENDOR_ONLY} ok (${DELEGABLE_SUPER_INTERFACES.length} delegável(is) marcada(s))`
}
