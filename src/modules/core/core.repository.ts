import pool from '@shared/db/connection'

// A institution vem do JWT: o schema NÃO a identifica — matriz e filial podem dividir o schema
// (frente do grupo, D-GE4); o schema fica como conferência (os dois saem do MESMO vínculo no login).
export async function getInstitutionInfo(institutionId: number, schemaName: string) {
  const conn = await pool.getConnection()
  try {
    const [rows] = await conn.query<any[]>(
      `SELECT i.id, e.nick_trade AS name, e.name_company AS companyName, i.active
       FROM setes_central.tb_institution i
       INNER JOIN setes_central.tb_entity e ON (e.id = i.id)
       WHERE i.id = ? AND i.schema_name = ? AND i.deleted = 'N'`,
      [institutionId, schemaName]
    )
    return rows[0] ?? null
  } finally {
    conn.release()
  }
}

// Nome de exibição do usuário logado (tb_user herda PK de tb_entity — decisão 1 Fase 2)
export async function getUserName(userId: number): Promise<string | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT e.nick_trade AS nickTrade, e.name_company AS nameCompany
     FROM setes_central.tb_entity e
     WHERE e.id = ? AND e.deleted = 'N'`,
    [userId]
  )
  if (!rows.length) return null
  return rows[0].nickTrade || rows[0].nameCompany || null
}

// ---------------------------------------------------------------------
// Preferências do usuário — setes_central.tb_user_has_preference
// (setes-app Fase 1, decisão 14)
// ---------------------------------------------------------------------

export async function getPreferences(userId: number): Promise<Record<string, string>> {
  const [rows] = await pool.query<any[]>(
    `SELECT preference_key AS prefKey, preference_value AS prefValue
     FROM setes_central.tb_user_has_preference
     WHERE tb_user_id = ? AND deleted = 'N'`,
    [userId]
  )
  const prefs: Record<string, string> = {}
  for (const row of rows) prefs[row.prefKey] = row.prefValue
  return prefs
}

export async function upsertPreference(userId: number, key: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO setes_central.tb_user_has_preference
       (tb_user_id, preference_key, preference_value, created_at, updated_at)
     VALUES (?, ?, ?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       preference_value = VALUES(preference_value),
       updated_at = NOW(),
       deleted = 'N'`,
    [userId, key, value]
  )
}

// ---------------------------------------------------------------------
// Tema por institution — setes_central.tb_institution_theme
// (setes-app Fase 1, decisão 16 — herança por PK: id = tb_institution.id)
// ---------------------------------------------------------------------

export interface ThemeRow {
  primaryColor:   string | null
  secondaryColor: string | null
  logoPath:       string | null
}

export async function getTheme(institutionId: number): Promise<ThemeRow | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT primary_color AS primaryColor, secondary_color AS secondaryColor, logo_path AS logoPath
     FROM setes_central.tb_institution_theme
     WHERE id = ? AND deleted = 'N'`,
    [institutionId]
  )
  return rows[0] ?? null
}

export async function upsertTheme(
  institutionId: number,
  theme: { primaryColor?: string | null; secondaryColor?: string | null; logoPath?: string | null }
): Promise<void> {
  await pool.query(
    `INSERT INTO setes_central.tb_institution_theme
       (id, primary_color, secondary_color, logo_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       primary_color   = COALESCE(VALUES(primary_color),   primary_color),
       secondary_color = COALESCE(VALUES(secondary_color), secondary_color),
       logo_path       = COALESCE(VALUES(logo_path),       logo_path),
       updated_at = NOW(),
       deleted = 'N'`,
    [institutionId, theme.primaryColor ?? null, theme.secondaryColor ?? null, theme.logoPath ?? null]
  )
}

// ---------------------------------------------------------------------
// Menus dinâmicos (setes-app Fase 1, decisões 18 e 21)
// Config do institution vive no setes_<schema>; catálogo na central.
// schemaName vem do JWT assinado — ainda assim validado (defesa em profundidade).
// ---------------------------------------------------------------------

// Peça centralizada em @shared/db/schema (2026-08-04).
import { assertSchema } from '@shared/db/schema'
import { SQL_CLIENT_INTERFACE, SQL_VENDOR_INTERFACE } from '@shared/catalog/vendor-only'

// Telas EXCLUSIVAS da Setes (definição por perfil do Valdo, 2026-07-12: admin = tudo EXCETO o que é do Super; D-PV55) nunca entram no
// menu de não-super — mesmo que estejam no contrato ou num módulo do cliente (o superGuard já dá 403 na API; aqui evitamos até exibi-las).
// MENU.E3.P6 (PM-42, SETES-APP#40): a regra lê a MARCA da tela no catálogo central (`vendor_only`, script central 89), e não mais o
// nome do grupo padrão — o `group_default` é só o rótulo do arranjo, e trocá-lo não muda quem vê a tela.
const CLIENT_INTERFACE_ONLY = `AND ${SQL_CLIENT_INTERFACE}`

// Framework de Configurações (decisão 13): só interface-TELA vai a menu.
// kind 'R' = recurso/aba vendável — a tela pai consulta o contrato para
// montar/omitir; NUNCA aparece no menu, em NENHUM perfil (nem super).
const ONLY_SCREEN_KIND = `AND i.kind = 'T'`

export interface MenuInterfaceRow {
  moduleId:             number | null
  moduleDescription:    string | null
  moduleIcon:           string | null // nome de ícone Material (D4 do prompt_modulo_menus.md)
  interfaceId:          number
  interfaceDescription: string | null
  i18nKey:              string | null  // decisão 26: chave de tradução; app faz fallback para description
  buttonAction:         string | null
  imgIndex:             number | null
}

// ---------------------------------------------------------------------
// Costura A1 da frente auth-api (D-AU3/D-AU6, Valdo 2026-10-31): o menu deixou de REFAZER o veredito (era a 4ª cópia — filtro de
// VISUALIZAR em SQL, contrato lido aqui, três trilhas por perfil). Aqui fica só o ARRANJO (módulos do grupo, `group_default`,
// `position`, a regra da tela da Setes — D-PV55, pela marca `vendor_only` —, só telas kind 'T'); QUAIS telas e QUAIS botões vêm de UMA leitura da
// `vw_user_access` (VISUALIZAR dá o item, os verbos dão os botões) pela biblioteca única (`@shared/access`) — em `core.service`.
// ---------------------------------------------------------------------

/** Telas do catálogo vinculadas a módulos do schema (do GRUPO — D-GE5), na ordem do menu. Quem filtra o que o usuário vê é a view. */
export async function getModuleInterfaces(schemaName: string): Promise<MenuInterfaceRow[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT m.id            AS moduleId,
            m.description   AS moduleDescription,
            m.image_icon    AS moduleIcon,
            i.id            AS interfaceId,
            i.description   AS interfaceDescription,
            i.i18n_key      AS i18nKey
     FROM \`${s}\`.tb_module m
     INNER JOIN \`${s}\`.tb_module_has_interface mhi
       ON (mhi.tb_module_id = m.id AND mhi.active = 'S' AND mhi.deleted = 'N')
     INNER JOIN setes_central.tb_interface i
       ON (i.id = mhi.tb_interface_id AND i.deleted = 'N')
     WHERE m.deleted = 'N' ${CLIENT_INTERFACE_ONLY} ${ONLY_SCREEN_KIND}
     ORDER BY COALESCE(m.position, 999999), m.id,
              COALESCE(mhi.position, 999999), i.description`
  )
  return rows
}

/** Telas do cliente no catálogo (marca `vendor_only` = 'N') SEM módulo no schema, agrupadas por `group_default` (workflow do prompt, passo 2). */
export async function getUngroupedInterfaces(schemaName: string): Promise<MenuInterfaceRow[]> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT NULL            AS moduleId,
            i.group_default AS moduleDescription,
            NULL            AS moduleIcon,
            i.id            AS interfaceId,
            i.description   AS interfaceDescription,
            i.i18n_key      AS i18nKey
     FROM setes_central.tb_interface i
     WHERE i.deleted = 'N' ${CLIENT_INTERFACE_ONLY} ${ONLY_SCREEN_KIND}
       AND NOT EXISTS (SELECT 1 FROM \`${s}\`.tb_module_has_interface mhi
                       INNER JOIN \`${s}\`.tb_module m2
                          ON (m2.id = mhi.tb_module_id AND m2.deleted = 'N')
                       WHERE mhi.tb_interface_id = i.id
                         AND mhi.active = 'S' AND mhi.deleted = 'N')
     ORDER BY i.group_default, i.description`
  )
  return rows
}

/** Superusuário: TODAS as telas do catálogo central (inclusive o grupo Super), agrupadas por `group_default`. */
export async function getAllCentralInterfaces(): Promise<MenuInterfaceRow[]> {
  const [rows] = await pool.query<any[]>(
    `SELECT NULL            AS moduleId,
            i.group_default AS moduleDescription,
            NULL            AS moduleIcon,
            i.id            AS interfaceId,
            i.description   AS interfaceDescription,
            i.i18n_key      AS i18nKey,
            NULL            AS buttonAction,
            NULL            AS imgIndex
     FROM setes_central.tb_interface i
     WHERE i.deleted = 'N' ${ONLY_SCREEN_KIND}
     ORDER BY i.group_default, i.position, i.description`
  )
  return rows
}

/**
 * D-PV11: telas da Setes DELEGÁVEIS (fora do `CLIENT_INTERFACE_ONLY` por construção — só estas chaves, e só com a marca `vendor_only` =
 * 'S': delegável sem a marca seria tela do cliente com concessão só do Super; o boot o recusa — `assertInterfaceVendorOnly`). Quem decide
 * se o usuário da Setes as vê é a view (a delegável só pelo verbo marcado pelo Super, até para o admin).
 */
export async function getDelegableSuperInterfaces(keys: readonly string[]): Promise<MenuInterfaceRow[]> {
  if (keys.length === 0) return []
  const [rows] = await pool.query<any[]>(
    `SELECT NULL            AS moduleId,
            i.group_default AS moduleDescription,
            NULL            AS moduleIcon,
            i.id            AS interfaceId,
            i.description   AS interfaceDescription,
            i.i18n_key      AS i18nKey,
            NULL            AS buttonAction,
            NULL            AS imgIndex
       FROM setes_central.tb_interface i
      WHERE i.deleted = 'N' ${ONLY_SCREEN_KIND} AND ${SQL_VENDOR_INTERFACE} AND i.i18n_key IN (?)
      ORDER BY i.position, i.description`,
    [keys]
  )
  return rows
}
