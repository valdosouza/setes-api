import pool from '@shared/db/connection'

/**
 * Peça `user` — o CONVITE no vínculo (`setes_central.tb_institution_has_user`, script central 75; D-UC10, D-UC14, D-UC15).
 *
 * Estado DERIVADO das quatro colunas (nunca coluna própria):
 *   aguardando aceite = `invited_at` preenchido E `accepted_at` vazio E `invite_withdrawn_at` vazio
 *   convite retirado  = `invite_withdrawn_at` preenchido
 *   sem convite       = `invited_at` vazio (vínculos de antes do 75 e os do setes-sync) — o login nunca os ativa (D-UC14)
 * Os quatro CHECKs do 75 são a rede de segurança no banco: convite pendente nunca ativo (A-UC8), aceite só depois do convite, retirada
 * só de convite nunca aceito.
 */

/** As quatro colunas do script 75 que o código lê e grava. */
export const INVITE_COLUMNS = ['tb_user_inviter_id', 'invited_at', 'accepted_at', 'invite_withdrawn_at'] as const

/** Os quatro CHECKs do script 75 (nome no banco). */
export const INVITE_CHECKS = [
  'ck_ihu_inviter_has_invite', 'ck_ihu_pending_inactive', 'ck_ihu_accept_after_invite', 'ck_ihu_withdraw_pending',
] as const

/** SQL (sem alias) do "aguardando aceite" sobre `tb_institution_has_user` — o prefixo é o alias da tabela, com o ponto. */
export function pendingInviteSql(alias = ''): string {
  return `(${alias}invited_at IS NOT NULL AND ${alias}accepted_at IS NULL AND ${alias}invite_withdrawn_at IS NULL)`
}

const SCRIPT = 'sql/75_institution_user_invite_ddl.sql'

/**
 * Boot (recomendação do guardião no CONV.E2.P1): sem as colunas do 75 o setes-api NÃO sobe — senão o cadastro viraria 500 na 1ª
 * criação; sem os CHECKs ele também não sobe — eles são a trava de que convite pendente nunca fica ativo, e o código conta com ela.
 * A conta é de quem chama, sem padrão: o boot passa a de MIGRAÇÃO (setes-api:AUTH.E7.P4, PM-57). No MariaDB 10.4 o
 * `information_schema.CHECK_CONSTRAINTS` só mostra o central a quem tem privilégio NO BANCO, e a conta do app só tem privilégio por
 * tabela: por ela a sonda veria 0 CHECKs.
 */
export async function assertInviteSchema(q: Pick<typeof pool, 'query'>): Promise<string> {
  try {
    await q.query(`SELECT ${INVITE_COLUMNS.join(', ')} FROM setes_central.tb_institution_has_user LIMIT 0`)
  } catch (err: any) {
    if (err?.errno === 1054 || err?.code === 'ER_BAD_FIELD_ERROR') {
      throw new Error(`setes_central.tb_institution_has_user sem as colunas do convite — aplique o script ${SCRIPT} `
        + 'em setes_central ANTES do setes-api (D-UC14/D-UC15)')
    }
    throw err
  }
  const [rows] = await q.query<any[]>(
    `SELECT CONSTRAINT_NAME AS name, CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = 'setes_central' AND TABLE_NAME = 'tb_institution_has_user'`)
  const present = new Set((rows as any[]).map(r => String(r.name)))
  // re-gate adversarial do CONV.E2.P6 (D3a): a versão antiga do 75 recusava só o PENDENTE ativo; a nova recusa todo convite NUNCA aceito
  // (pendente OU retirado). O corpo antigo cita `invite_withdrawn_at` — com ele o boot não sobe
  const pending = (rows as any[]).find(r => String(r.name) === 'ck_ihu_pending_inactive')
  if (pending && /invite_withdrawn_at/i.test(String(pending.clause ?? ''))) {
    throw new Error(`setes_central.tb_institution_has_user com a versão ANTIGA do CHECK ck_ihu_pending_inactive — reaplique o script ${SCRIPT} `
      + '(ele troca o CHECK) ANTES do setes-api (A-UC8: convite nunca aceito nunca ativo)')
  }
  const missing = INVITE_CHECKS.filter(name => !present.has(name))
  if (missing.length > 0) {
    throw new Error(`setes_central.tb_institution_has_user sem o(s) CHECK(s) ${missing.join(', ')} — aplique o script ${SCRIPT} `
      + 'em setes_central ANTES do setes-api (A-UC8: convite pendente nunca ativo)')
  }
  return `ok (${INVITE_COLUMNS.length} colunas, ${INVITE_CHECKS.length} CHECKs)`
}

/** Situação do convite de um vínculo: `null` = sem convite (anterior ao 75, do setes-sync). */
export type LinkInviteState = 'pending' | 'withdrawn' | 'accepted' | null

/** CASE do estado do convite sobre `tb_institution_has_user` — o prefixo é o alias da tabela, com o ponto. */
export const INVITE_STATE_SQL = (a: string) =>
  `CASE WHEN ${a}invited_at IS NULL THEN NULL
        WHEN ${a}accepted_at IS NOT NULL THEN 'accepted'
        WHEN ${a}invite_withdrawn_at IS NOT NULL THEN 'withdrawn'
        ELSE 'pending' END`

// AUTH.E7.P2 (D-AU25, 2026-12-14): o CONVITE (gravar, renovar, retirar), o aviso dele e a recusa de conta de super no onboarding saíram
// com a escrita do vínculo — são da auth-api. Aqui ficam a leitura do estado e as conferências do boot.

/**
 * Boot (D-UC19 — script central 76): sem a coluna do papel de quem definiu a senha, ou sem os dois CHECKs dela, o setes-api NÃO sobe — o
 * login a lê na linha travada e todo escritor da senha a grava. A conta é de quem chama: o boot passa a de MIGRAÇÃO, pelo mesmo motivo
 * da `assertInviteSchema` (setes-api:AUTH.E7.P4, PM-57).
 */
export async function assertPasswordAuthorSchema(q: Pick<typeof pool, 'query'>): Promise<string> {
  try {
    await q.query(`SELECT password_author_role FROM setes_central.tb_user LIMIT 0`)
  } catch (err: any) {
    if (err?.errno === 1054 || err?.code === 'ER_BAD_FIELD_ERROR') {
      throw new Error('setes_central.tb_user sem a coluna password_author_role — aplique o script sql/76_user_password_author_ddl.sql '
        + 'em setes_central ANTES do setes-api (D-UC19)')
    }
    throw err
  }
  const [rows] = await q.query<any[]>(
    `SELECT CONSTRAINT_NAME AS name, CHECK_CLAUSE AS clause FROM information_schema.CHECK_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = 'setes_central' AND TABLE_NAME = 'tb_user'
       AND CONSTRAINT_NAME IN ('ck_user_password_author_role', 'ck_user_password_author_has_password')`)
  // re-gate socrático do P7 (LOW): o corpo do domínio é BINÁRIO ('t' minúscula recusada) — o nome sozinho não prova o corpo (lição do 75)
  const domain = (rows as any[]).find(r => String(r.name) === 'ck_user_password_author_role')
  if (domain && !/utf8mb4_bin/i.test(String(domain.clause ?? ''))) {
    throw new Error('setes_central.tb_user com o CHECK ck_user_password_author_role sem a colação binária — reaplique o script '
      + 'sql/76_user_password_author_ddl.sql (D-UC19)')
  }
  if ((rows as any[]).length !== 2) {
    throw new Error('setes_central.tb_user sem os CHECKs do papel da senha — aplique o script sql/76_user_password_author_ddl.sql (D-UC19)')
  }
  return 'ok (coluna e 2 CHECKs)'
}

