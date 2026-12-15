import pool from '@shared/db/connection'
import { ListQuery, PagedRows, SearchCriterion, escapeLike } from '@shared/list'
import { USER_KINDS } from './users.dto'
import { updateEntity } from '@shared/entity/entity.repository'
import {
  UserListRow, InstitutionLookupRow, UserRow, UserInput, UserInstitutionGrant,
  UserInterfacePrivileges, UserPrivilegeGrant,
} from './users.interface'

// Peça centralizada em @shared/db/schema (2026-08-04).
import { assertSchema } from '@shared/db/schema'
// Nascimento da credencial promovido a @shared/user em 2026-08-15 (A2 — o
// onboarding do Estabelecimento também cria usuário). O módulo REEXPORTA
// para manter estável o contrato do cadastro (service e testes).
import { LOGIN_GROUP_ID, findLoginEmailOwner, insertUserCascade } from '@shared/user'
import { pendingInviteSql, INVITE_STATE_SQL, LinkInviteState } from '@shared/user/invite'
export type { LinkInviteState } from '@shared/user/invite'

export { findLoginEmailOwner, insertUserCascade }

/**
 * SQL do cadastro de Usuário — cadeia do LOGIN em setes_central:
 * tb_entity (peça shared, herança por PK) + tb_user + email de login
 * (tb_mailing × tb_entity_has_mailing GRUPO 2 'sistema') +
 * tb_institution_has_user (vínculos). Escrita em transação única.
 */

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — Onda 2 §12, D-BA21/D-BA23/D-BA24):
 * lista branca da lista de usuários. `kind` é atributo do VÍNCULO em foco (alias ihu da
 * query base — só servido com foco, service). `institution` = "pertence a X": a expressão
 * devolve o CONJUNTO das instituições do usuário (shape 'set' → `? IN (…)`), escopada em
 * active/deleted do vínculo; só o Super a recebe.
 */
export const USER_INSTITUTION_IDS =
  `(SELECT uih.tb_institution_id FROM setes_central.tb_institution_has_user uih
     WHERE uih.tb_user_id = u.id AND uih.active = 'S' AND uih.deleted = 'N')`


/**
 * A-UC4 (CONV.E2.P2.T3): o vínculo EM FOCO nascido de convite e nunca aceito (pendente ou retirado) não mostra o NOME da pessoa —
 * só o e-mail e o estado; nem a busca por nome o acha (senão o filtro revelaria o nome por tentativa). Sem foco (Super global) o
 * `ihu` é nulo e o nome aparece.
 */
const NEVER_ACCEPTED_IN_FOCUS = '(ihu.invited_at IS NOT NULL AND ihu.accepted_at IS NULL)'
const NAME_IN_FOCUS = (col: string) => `CASE WHEN ${NEVER_ACCEPTED_IN_FOCUS} THEN NULL ELSE ${col} END`

export const USER_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'name', kind: 'text', labelKey: 'search.users.name', expr: [NAME_IN_FOCUS('e.nick_trade'), NAME_IN_FOCUS('e.name_company')] },
  { key: 'email', kind: 'text', labelKey: 'search.users.email', expr: 'm.email' },
  { key: 'kind', kind: 'options', labelKey: 'search.users.kind', expr: 'ihu.kind', options: USER_KINDS },
  { key: 'institution', kind: 'lookup', labelKey: 'search.users.institution', shape: 'set',
    expr: USER_INSTITUTION_IDS, lookup: '/api/users/institution-lookup' },
  // D-PV19/D-UC2: "ativo" é do VÍNCULO em foco (alias ihu da query base); sem foco (Super global) cai na credencial
  { key: 'active', kind: 'bool', labelKey: 'search.users.active', expr: "COALESCE(ihu.active, u.active)", boolValues: ['S', 'N'] },
  // A-UC4 (gate P6, X5): a data da credencial também não sai no foco do convite nunca aceito (a busca repetida a revelaria)
  { key: 'createdAt', kind: 'date', labelKey: 'search.users.createdAt', expr: NAME_IN_FOCUS('u.created_at'), storage: 'datetime' },
]

/**
 * [institutionId] null = todos (super); informado = só os vinculados.
 * Lista PAGINADA (shared/list): página + COUNT com a MESMA cláusula WHERE
 * (D2) — o escopo por institution vale para os dois SELECTs por construção.
 * Desempate por u.id (D8) mantém o OFFSET estável.
 */
export async function listUsers(
  query: ListQuery, institutionId: number | null
): Promise<PagedRows<UserListRow>> {
  const like = `%${escapeLike(query.filter)}%`
  // Vínculo EM FOCO (parecer do guardião, Onda 2): o escopo entra na query base como
  // LEFT JOIN 1:1 (PK institution × user) — a coluna `kind` da linha e o critério `kind`
  // são a MESMA expressão (ihu.kind), e nenhum subselect correlacionado sobra.
  // institutionId NULL (Super sem foco) = join vazio: kind NULL, todos os usuários.
  const where =
    `FROM setes_central.tb_user u
       INNER JOIN setes_central.tb_entity e ON e.id = u.id
       LEFT JOIN setes_central.tb_entity_has_mailing ehm
         ON ehm.tb_entity_id = u.id
        AND ehm.tb_mailing_group_id = ${LOGIN_GROUP_ID}
        AND ehm.deleted = 'N'
       LEFT JOIN setes_central.tb_mailing m
         ON m.id = ehm.tb_mailing_id AND m.deleted = 'N'
       LEFT JOIN setes_central.tb_institution_has_user ihu
         ON ihu.tb_user_id = u.id AND ihu.tb_institution_id = ?
        AND ihu.deleted = 'N'
     WHERE u.deleted = 'N'
       AND (? = '' OR ${NAME_IN_FOCUS('e.nick_trade')} LIKE ? OR ${NAME_IN_FOCUS('e.name_company')} LIKE ? OR m.email LIKE ?)
       AND (? IS NULL OR ihu.tb_user_id IS NOT NULL)${query.criteria.sql}`
  const params = [institutionId, query.filter, like, like, like, institutionId,
                  ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT u.id,
            ${NAME_IN_FOCUS('COALESCE(e.nick_trade, e.name_company)')} AS name,
            m.email,
            COALESCE(ihu.active, u.active) AS active,
            ihu.kind,
            CASE WHEN ihu.tb_user_id IS NULL THEN NULL ELSE ${INVITE_STATE_SQL('ihu.')} END AS invite
     ${where}
     ORDER BY name, u.id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows: rows as UserListRow[], total: Number(count[0].total) }
}

/** Instituições para o critério "instituição" (D-BA24 — lookup do PRÓPRIO módulo, só Super). */
export async function listInstitutionLookup(filter: string): Promise<InstitutionLookupRow[]> {
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT i.id, COALESCE(NULLIF(e.nick_trade, ''), e.name_company) AS name
       FROM setes_central.tb_institution i
       INNER JOIN setes_central.tb_entity e ON e.id = i.id
      WHERE i.deleted = 'N'
        AND (? IS NULL OR e.nick_trade LIKE ? OR e.name_company LIKE ?)
      ORDER BY name, i.id
      LIMIT 50`,
    [like, like, like]
  )
  return rows as InstitutionLookupRow[]
}

/**
 * TODOS os vínculos do usuário, vivos ou adormecidos (estabelecimento + perfil + se está vivo) — o login é GLOBAL
 * (`setes_central.tb_user`). Re-prova do gate adversarial da D-PV11: contar só os vivos deixava o admin de um cliente trocar a senha
 * de quem tinha um vínculo SUPER revogado — e o Super, ao reativá-lo, entregava a conta (o `setInstitutionLinks` revive a linha).
 */
export async function listActiveUserLinks(userId: number): Promise<Array<{
  institutionId: number; kind: string; alive: boolean; deleted: boolean; invite: LinkInviteState; creator: boolean
}>> {
  const [rows] = await pool.query<any[]>(
    `SELECT tb_institution_id AS institutionId, kind, (active = 'S' AND deleted = 'N') AS alive, (deleted = 'S') AS deleted,
            ${INVITE_STATE_SQL('')} AS invite,
            ((invited_at IS NULL AND BINARY kind <> 'SYNC') OR invited_at = accepted_at) AS creator
       FROM setes_central.tb_institution_has_user
      WHERE tb_user_id = ?`,
    [userId]
  )
  return rows.map(r => ({
    institutionId: Number(r.institutionId), kind: String(r.kind ?? ''), alive: Boolean(Number(r.alive)),
    deleted: Boolean(Number(r.deleted ?? 0)), invite: (r.invite ?? null) as LinkInviteState,
    // A-UC7: o vínculo de CRIAÇÃO grava convite e aceite no MESMO instante (D-UC14); os de antes do 75 não têm convite. O interceptado é
    // aceito depois, no login — e o aceite grava no mínimo 1 s depois do convite (`acceptPendingInvites`), então só a criação tem os dois iguais.
    // O vínculo `SYNC` (o setes-sync o grava sem convite, até ativo, pelo CPF — anterior à onda) nunca é criador (re-gate adversarial, D2b).
    creator: Boolean(Number(r.creator ?? 0)),
  }))
}

/**
 * Usuário tem vínculo ATIVO com a institution? (escopo do admin). CONV.E2.P6 (gate socrático, HIGH — D-UC12 item 2: "o admin segue no
 * MESMO formulário definindo perfil e privilégios"): o CONVITE PENDENTE também vale para os privilégios — o vínculo pendente é inativo
 * por construção (CHECK do 75), e sem isto o formulário do convite parava no 400. Os privilégios gravados ficam inertes até o aceite (o
 * veredito lê só vínculo ativo — `vw_user_link`); convite retirado nunca vale.
 */
export async function userLinkedToInstitution(
  userId: number, institutionId: number
): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT 1 FROM setes_central.tb_institution_has_user
     WHERE tb_user_id = ? AND tb_institution_id = ? AND deleted = 'N'
       AND (active = 'S' OR ${pendingInviteSql()})`,
    [userId, institutionId]
  )
  return rows.length > 0
}

/**
 * Usuário completo. D-PV19/D-UC2: `active` é o do VÍNCULO com `institutionId` (null = sem foco → `active` null; o vínculo
 * soft-deletado também conta como inativo — a linha deleted='S' não é "vivo").
 */
export async function getUser(id: number, institutionId: number | null = null): Promise<UserRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT u.id,
            ${NAME_IN_FOCUS('e.name_company')} AS nameCompany,
            ${NAME_IN_FOCUS('e.nick_trade')}   AS nickTrade,
            m.email,
            CASE WHEN ihu.tb_user_id IS NULL THEN NULL ELSE ${INVITE_STATE_SQL('ihu.')} END AS invite,
            CASE WHEN ${NEVER_ACCEPTED_IN_FOCUS} THEN 1 ELSE 0 END AS neverAcceptedInFocus,   -- A-UC4 (gate P6): não diz se há senha
            EXISTS (SELECT 1 FROM setes_central.vw_user_link l WHERE l.tb_user_id = u.id) AS credentialLink,
            (u.active = 'S' AND EXISTS (
               SELECT 1 FROM setes_central.tb_institution_has_user r
                 JOIN setes_central.tb_institution ri ON ri.id = r.tb_institution_id AND ri.active = 'S' AND ri.deleted = 'N'
                WHERE r.tb_user_id = u.id AND r.active = 'S' AND r.deleted = 'N')) AS reachable,
            CASE WHEN ? IS NULL THEN NULL
                 WHEN ihu.tb_user_id IS NULL THEN 'N'
                 WHEN ihu.active = 'S' AND ihu.deleted = 'N' THEN 'S' ELSE 'N' END AS active
     FROM setes_central.tb_user u
       INNER JOIN setes_central.tb_entity e ON e.id = u.id
       LEFT JOIN setes_central.tb_entity_has_mailing ehm
         ON ehm.tb_entity_id = u.id
        AND ehm.tb_mailing_group_id = ${LOGIN_GROUP_ID}
        AND ehm.deleted = 'N'
       LEFT JOIN setes_central.tb_mailing m
         ON m.id = ehm.tb_mailing_id AND m.deleted = 'N'
       LEFT JOIN setes_central.tb_institution_has_user ihu
         ON ihu.tb_user_id = u.id AND ihu.tb_institution_id = ?
     WHERE u.id = ? AND u.deleted = 'N'`,
    [institutionId, institutionId, id]
  )
  const row = rows[0]
  if (!row) return null
  const { neverAcceptedInFocus, credentialLink, reachable, ...rest } = row
  return { ...rest, hasCredential: credentialState({ neverAcceptedInFocus, credentialLink, reachable }) } as UserRow
}

/** Os fatos que o SQL do `getUser` traz para o `hasCredential` (1/0 do MariaDB; `null`/ausente vale 0). */
export interface CredentialFacts {
  neverAcceptedInFocus: unknown
  credentialLink: unknown
  reachable: unknown
}

/**
 * `hasCredential` da ficha do usuário (setes-api:AUTH.E7.P3, T5; A-3 da ficha; P-AUTH-3, P-AUTH-9). A credencial é da auth-api, e o
 * setes-api só a vê pela `vw_user_link` (D-AU35), que só tem quem tem vínculo ativo, é ativo e está num estabelecimento ativo. Nada
 * aqui lê a cópia antiga da senha (`tb_user.password`). A ordem vale de cima para baixo:
 *   1. convite nunca aceito no foco → null (A-UC4: quem convida não sabe se a credencial tem senha);
 *   2. linha na `vw_user_link`, em qualquer estabelecimento → true;
 *   3. alcançável (os predicados da view sobre as tabelas base) e sem linha → false;
 *   4. o resto (inativo, sem vínculo ativo) → null: a ficha não diz o que não sabe.
 */
export function credentialState(facts: CredentialFacts): boolean | null {
  const on = (v: unknown): boolean => v !== null && v !== undefined && Number(v) === 1
  if (on(facts.neverAcceptedInFocus)) return null
  if (on(facts.credentialLink)) return true
  if (on(facts.reachable)) return false
  return null
}


/**
 * PUT da PESSOA (setes-api:AUTH.E7.P2 — D-AU25): só o nome. D-PV19 (D-UC1/D-UC2): o e-mail de login NÃO se regrava (o service já recusou
 * qualquer troca); a 1ª senha (A-PV23) e o "ativo" do vínculo são da auth-api.
 */
export async function updateUserCascade(id: number, input: UserInput): Promise<void> {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    await updateEntity(conn, id, {
      nameCompany: input.nameCompany, nickTrade: input.nickTrade,
    })
    await conn.query(`UPDATE setes_central.tb_user SET updated_at = NOW() WHERE id = ?`, [id])
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

export async function userExists(id: number): Promise<boolean> {
  const [rows] = await pool.query<any[]>(
    `SELECT 1 FROM setes_central.tb_user WHERE id = ? AND deleted = 'N'`,
    [id]
  )
  return rows.length > 0
}

// D-PV19/D-UC1 (2026-10-20): a credencial NUNCA é excluída (nem soft delete) — `deleteUser` saiu; inativa-se o vínculo.

/** Todas as institutions vivas + situação do vínculo do usuário. */
export async function listInstitutionLinks(
  userId: number
): Promise<UserInstitutionGrant[]> {
  const [rows] = await pool.query<any[]>(
    `SELECT i.id AS institutionId,
            e.nick_trade AS name,
            i.schema_name AS schemaName,
            ihu.kind,
            CASE WHEN ihu.tb_user_id IS NOT NULL THEN 'S' ELSE 'N' END AS granted,
            CASE WHEN ihu.tb_user_id IS NOT NULL AND ${pendingInviteSql('ihu.')} THEN 'pending' END AS invite
     FROM setes_central.tb_institution i
       INNER JOIN setes_central.tb_entity e ON e.id = i.id
       LEFT JOIN setes_central.tb_institution_has_user ihu
         ON ihu.tb_institution_id = i.id
        AND ihu.tb_user_id = ?
        AND ihu.deleted = 'N'
        AND (ihu.active = 'S' OR ${pendingInviteSql('ihu.')})
     WHERE i.deleted = 'N'
     ORDER BY name`,
    [userId]
  )
  return rows as UserInstitutionGrant[]
}

/** Schema do institution alvo (super opera cross-schema — decisão 23). */
export async function findInstitutionSchema(institutionId: number): Promise<string | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT schema_name AS schemaName FROM setes_central.tb_institution
     WHERE id = ? AND deleted = 'N'`,
    [institutionId]
  )
  return rows.length > 0 ? String(rows[0].schemaName) : null
}

// ---------------------------------------------------------------------
// Privilégios de acesso (workflow ACL 2026-07-12): interfaces CONTRATADAS
// pelo institution alvo × catálogo de privilégios da interface × concessão
// ao usuário (tb_user_has_privilege no schema do cliente). D-GE3 (migration
// 076): a concessão é POR ESTABELECIMENTO — toda leitura e escrita leva a
// institution alvo (a da matriz nunca vale na filial do mesmo schema).
// ---------------------------------------------------------------------

/** `excludedKeys` (D-PV5): interfaces que o cadastro de privilégios não oferece — a lista é do service. */
export async function listUserPrivileges(
  schemaName: string, institutionId: number, userId: number, excludedKeys: readonly string[]
): Promise<UserInterfacePrivileges[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT i.id            AS interfaceId,
            i.description,
            i.i18n_key      AS i18nKey,
            i.group_default AS groupDefault,
            (SELECT GROUP_CONCAT(m.description ORDER BY m.description SEPARATOR ', ')
               FROM \`${s}\`.tb_module_has_interface mhi
               JOIN \`${s}\`.tb_module m
                 ON m.id = mhi.tb_module_id AND m.deleted = 'N'
              WHERE mhi.tb_interface_id = i.id
                AND mhi.deleted = 'N' AND mhi.active = 'S') AS moduleNames,
            p.id            AS privilegeId,
            p.description   AS privilegeDescription,
            CASE WHEN uhp.tb_user_id IS NULL THEN 'N' ELSE 'S' END AS granted
       FROM \`${s}\`.tb_institution_has_interface ihi
       INNER JOIN setes_central.tb_interface i
         ON i.id = ihi.tb_interface_id AND i.deleted = 'N'
       INNER JOIN setes_central.tb_interface_has_privilege ihp
         ON ihp.tb_interface_id = i.id AND ihp.active = 'S' AND ihp.deleted = 'N'
       INNER JOIN setes_central.tb_privilege p
         ON p.id = ihp.tb_privilege_id AND p.deleted = 'N'
       LEFT JOIN \`${s}\`.tb_user_has_privilege uhp
         ON uhp.tb_user_id = ?
        AND uhp.tb_institution_id = ?
        AND uhp.tb_interface_id = i.id
        AND uhp.tb_privilege_id = p.id
        AND uhp.active = 'S' AND uhp.deleted = 'N'
      WHERE ihi.tb_institution_id = ? AND ihi.active = 'S' AND ihi.deleted = 'N'
        AND i.i18n_key NOT IN (?)
      ORDER BY i.description, p.id`,
    [userId, institutionId, institutionId, excludedKeys.length > 0 ? excludedKeys : ['']]
  )

  return groupByInterface(rows)
}

/** Linhas (interface × privilégio × concedido) → uma entrada por interface, na ordem da consulta. */
function groupByInterface(rows: any[]): UserInterfacePrivileges[] {
  const byInterface = new Map<number, UserInterfacePrivileges>()
  for (const row of rows) {
    let entry = byInterface.get(row.interfaceId)
    if (!entry) {
      entry = {
        interfaceId:  Number(row.interfaceId),
        description:  row.description,
        i18nKey:      row.i18nKey,
        groupDefault: row.groupDefault,
        moduleNames:  row.moduleNames,
        privileges:   [],
      }
      byInterface.set(row.interfaceId, entry)
    }
    entry.privileges.push({
      privilegeId: Number(row.privilegeId),
      description: row.privilegeDescription,
      granted:     row.granted as 'S' | 'N',
    } as UserPrivilegeGrant)
  }
  return Array.from(byInterface.values())
}

/**
 * D-PV11 (Valdo 2026-10-18): telas do grupo Super DELEGÁVEIS (fora do contrato — tela do Super não é vendida), com o catálogo
 * de privilégios delas e o que o usuário já tem. Só o SUPER vê e marca (o service decide quem chama).
 */
export async function listDelegableSuperPrivileges(
  schemaName: string, institutionId: number, userId: number, keys: readonly string[]
): Promise<UserInterfacePrivileges[]> {
  if (keys.length === 0) return []
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT i.id            AS interfaceId,
            i.description,
            i.i18n_key      AS i18nKey,
            i.group_default AS groupDefault,
            NULL            AS moduleNames,
            p.id            AS privilegeId,
            p.description   AS privilegeDescription,
            CASE WHEN uhp.tb_user_id IS NULL THEN 'N' ELSE 'S' END AS granted
       FROM setes_central.tb_interface i
       INNER JOIN setes_central.tb_interface_has_privilege ihp
         ON ihp.tb_interface_id = i.id AND ihp.active = 'S' AND ihp.deleted = 'N'
       INNER JOIN setes_central.tb_privilege p
         ON p.id = ihp.tb_privilege_id AND p.deleted = 'N'
       LEFT JOIN \`${s}\`.tb_user_has_privilege uhp
         ON uhp.tb_user_id = ? AND uhp.tb_institution_id = ? AND uhp.tb_interface_id = i.id AND uhp.tb_privilege_id = p.id
        AND uhp.active = 'S' AND uhp.deleted = 'N'
      WHERE i.deleted = 'N' AND i.i18n_key IN (?)
      ORDER BY i.description, p.id`,
    [userId, institutionId, keys]
  )
  return groupByInterface(rows)
}
