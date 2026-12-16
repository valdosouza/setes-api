import pool from '@shared/db/connection'
import { assertSchema } from '@shared/db/schema'
import { escapeLike, ListQuery, PagedRows } from '@shared/list'

/**
 * Vínculo ESTABELECIMENTO × INTERFACES (`tb_institution_has_interface` — o "contrato de interfaces": quais telas cada cliente tem;
 * decisões 17/18/23 da Fase 1). Peça ÚNICA de LEITURA desde a D-PV11 (2026-10-18 — prompt_privilegios_interfaces.md):
 * dois consumidores — a aba Interfaces do cadastro de Estabelecimento (Super, `/api/admin`) e a tela "Interfaces dos clientes"
 * (`/api/institution-interfaces`, delegável pelo Super a usuário da Setes).
 *
 * AUTH.E7.P2 (D-AU25, 2026-12-14): a ESCRITA da licença saiu do setes-api — a marca (D-PV34/D-PV35), a concessão das estruturais no
 * onboarding e o passo do boot (D-TM29/D-TM31) são da auth-api; o banco recusa a escrita de outra conta (migration 091).
 *
 * O contrato da institution ALVO é lido pela chave DELA — nunca o schema inteiro (D-GE4: com 2 institutions no schema, sem o filtro
 * a tela mostraria o contratado da outra e o salvar o copiaria). Hoje 1 institution por schema; na onda 1 do grupo a chave vira a do
 * grupo (D-GE22).
 *
 * Rodada 2026-10-20 (Valdo):
 *  - D-PV34/D-PV35: a marca do contrato e a lista das ESTRUTURAIS saíram com a escrita (AUTH.E7.P2 — são da auth-api); aqui fica
 *    "vendável" = kind T/R fora do grupo Super (`sellableOnly` da lista) — a porta delegada só LISTA as vendáveis.
 *  - D-PV37/D-PV38: "a própria Setes" é a constante `SETES_INSTITUTION_ID` / o predicado `isOwnVendorInstitution`, re-exportados
 *    daqui para as portas de leitura (lista, leitura) — definidos em `@shared/auth/roles` (módulo-folha, sem ciclo).
 *  - D-AU8 (costura A1, 2026-10-31): sem cache do veredito — toda gravação do contrato vale na hora (a view é lida viva).
 */

export { SETES_INSTITUTION_ID, isOwnVendorInstitution } from '@shared/auth/roles'

/** Grupo do catálogo que NUNCA vai ao menu de cliente nem se vende (regra do menu — `NOT_SUPER_GROUP` do core.repository). */
export const SUPER_GROUP = 'Super'

export async function getInstitutionSchemaName(institutionId: number): Promise<string | null> {
  const [rows] = await pool.query<any[]>(
    `SELECT schema_name AS schemaName
     FROM setes_central.tb_institution
     WHERE id = ? AND deleted = 'N'`,
    [institutionId]
  )
  return rows[0]?.schemaName ?? null
}

export interface InterfaceGrantRow {
  id:           number
  description:  string | null
  groupDefault: string | null
  kind:         string | null
  granted:      boolean
}

export interface ListGrantOptions {
  /** D-PV35: só as VENDÁVEIS (a porta delegada não mostra o grupo Super). */
  sellableOnly?: boolean
}

/** Catálogo completo (central) + situação do contrato da institution ALVO (pela chave dela — D-GE4). */
export async function listInterfacesWithGrant(
  schemaName: string, institutionId: number, opts: ListGrantOptions = {}
): Promise<InterfaceGrantRow[]> {
  const s = assertSchema(schemaName)
  const sellable = opts.sellableOnly
    ? ` AND i.kind IN ('T', 'R') AND (i.group_default IS NULL OR i.group_default <> ?)`
    : ''
  const params: unknown[] = [institutionId]
  if (opts.sellableOnly) params.push(SUPER_GROUP)
  const [rows] = await pool.query<any[]>(
    `SELECT i.id,
            i.description,
            i.group_default AS groupDefault,
            i.kind,
            CASE WHEN ihi.tb_interface_id IS NOT NULL THEN TRUE ELSE FALSE END AS granted
     FROM setes_central.tb_interface i
     LEFT JOIN \`${s}\`.tb_institution_has_interface ihi
       ON (ihi.tb_interface_id = i.id AND ihi.tb_institution_id = ?
           AND ihi.active = 'S' AND ihi.deleted = 'N')
     WHERE i.deleted = 'N'${sellable}
     ORDER BY i.group_default, i.description`,
    params
  )
  return rows.map(r => ({ ...r, granted: Boolean(r.granted) }))
}

export interface ClientInstitutionRow { id: number; name: string | null; active: string }

/**
 * Estabelecimentos clientes, PAGINADO (regra: lista nova nasce paginada). `excludeId` tira um estabelecimento da lista (a tela
 * delegada não mostra a própria Setes — D-PV11 (c)/D-PV38).
 */
export async function listClientInstitutions(
  query: ListQuery, excludeId: number | null
): Promise<PagedRows<ClientInstitutionRow>> {
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM setes_central.tb_institution i
     INNER JOIN setes_central.tb_entity e ON e.id = i.id
     WHERE i.deleted = 'N'
       AND (? IS NULL OR i.id <> ?)
       AND (? IS NULL OR e.nick_trade LIKE ? OR e.name_company LIKE ?)`
  const params = [excludeId, excludeId, like, like, like]
  const [rows] = await pool.query<any[]>(
    `SELECT i.id, COALESCE(NULLIF(e.nick_trade, ''), e.name_company) AS name, i.active
     ${where}
     ORDER BY name, i.id
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(`SELECT COUNT(*) AS total ${where}`, params)
  return { rows: rows.map(r => ({ id: Number(r.id), name: r.name ?? null, active: String(r.active) })), total: Number(count[0].total) }
}
