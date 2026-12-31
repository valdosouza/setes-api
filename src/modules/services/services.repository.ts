import { PoolConnection } from 'mysql2/promise'
import pool from '@shared/db/connection'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { assertSchemaName } from '@shared/field-config'
import { ListQuery, ListSorting, PagedRows, SearchCriterion, escapeLike, orderBySql } from '@shared/list'
import { todayFor } from '@shared/time-zone'
import { allocateProductId, assertIdentifierFree, identifierOrId, lockForIdentifierChange } from '@shared/product-id'
import { assertPriceListsAlive, listProductPrices, syncProductPrices } from '@shared/price'
import { serviceCategorySql } from '@shared/category-kind'
import {
  assertServiceClassification, classificationAcceptance, classificationForDisplay, deriveCst,
  nbsAcceptedSql,
} from '@shared/ibscbs-classification'
import {
  ServiceListRow, ServiceFull, ServiceInput, ServicePriceRow,
  ServiceLookupRow, ServiceIbscbsRow, ServiceFiscalClassificationInput,
} from './services.interface'

/**
 * Repositório do cadastro de Serviços — tb_product com kind='S' FIXO (D5:
 * caminho individual do serviço; o kind entra no INSERT e em TODO WHERE de
 * leitura/escrita — este módulo nunca enxerga nem toca mercadoria).
 * Grade de preços (D4/D7): tb_price sincronizada na MESMA transação
 * (presença = sincroniza; priceTag null remove).
 */

/**
 * PESQUISA AVANÇADA (prompt_pesquisa_avancada.md — D-BA2/D-BA3, Onda 2 §12):
 * lista branca dos critérios desta lista. Vive AQUI (D-BA12) porque as expressões
 * dependem dos aliases da query base. O operador é da peça @shared/list (D-BA4).
 */
export const SERVICE_SEARCH_CRITERIA: readonly SearchCriterion[] = [
  { key: 'description', kind: 'text', labelKey: 'search.services.description', expr: 'p.description' },
  { key: 'identifier', kind: 'text', labelKey: 'search.services.identifier', expr: 'p.identifier' },
  { key: 'category', kind: 'lookup', labelKey: 'search.services.category',
    expr: 'p.tb_category_id', lookup: '/api/services/categories' },
  { key: 'active', kind: 'bool', labelKey: 'search.services.active', expr: "COALESCE(p.active, 'S')", boolValues: ['S', 'N'] },
]

/** Por que campos a lista ordena (SETES-APP#54). O identificador é texto de tamanho variável: o LPAD (até o tamanho da coluna) ordena como número. */
export const SERVICE_LIST_SORTING: ListSorting = {
  options: [
    { key: 'code', labelKey: 'sort.services.code', expr: 'p.id', initialDirection: 'asc' },
    { key: 'description', labelKey: 'sort.services.description', expr: 'p.description', initialDirection: 'asc' },
    { key: 'identifier', labelKey: 'sort.services.identifier',
      expr: "LPAD(NULLIF(p.identifier, ''), 50, '0')", initialDirection: 'asc' },
    { key: 'categoryDescription', labelKey: 'sort.services.categoryDescription',
      expr: 'c.description', initialDirection: 'asc' },
  ],
  defaultOrder: 'p.description',
  tieBreak:     'p.id',
}

/** Lista PAGINADA (shared/list): página + COUNT com a MESMA where. */
export async function listServices(
  query: ListQuery, schemaName: string, institutionId: number
): Promise<PagedRows<ServiceListRow>> {
  assertSchemaName(schemaName)
  const like = query.filter ? `%${escapeLike(query.filter)}%` : null
  const where =
    `FROM \`${schemaName}\`.tb_product p
     LEFT JOIN \`${schemaName}\`.tb_category c
       ON c.id = p.tb_category_id AND c.tb_institution_id = p.tb_institution_id
     WHERE p.tb_institution_id = ? AND p.deleted = 'N' AND p.kind = 'S'
       AND (? IS NULL OR p.description LIKE ? OR p.identifier LIKE ?)${query.criteria.sql}`
  const params = [institutionId, like, like, like,
                  ...query.criteria.params]

  const [rows] = await pool.query<any[]>(
    `SELECT p.id, p.identifier, p.description,
            p.tb_category_id AS categoryId,
            c.description    AS categoryDescription,
            COALESCE(p.active, 'S') AS active
     ${where}
     ORDER BY ${orderBySql(SERVICE_LIST_SORTING, query.sort)}
     LIMIT ? OFFSET ?`,
    [...params, query.pageSize, query.offset]
  )
  const [count] = await pool.query<any[]>(
    `SELECT COUNT(*) AS total ${where}`, params
  )
  return { rows, total: Number(count[0].total) }
}

/** Grade de preços: TODAS as tabelas vivas + o preço e a comissão atuais do serviço — peça `@shared/price` (D4/D-PR2/D-PR9). */
async function listServicePrices(
  serviceId: number, schemaName: string, institutionId: number
): Promise<ServicePriceRow[]> {
  return listProductPrices(schemaName, institutionId, serviceId)
}

/** `today` (data do estabelecimento): nome e vigência do cClassTrib vêm da linha que o CADASTRO
 *  aceita (D-IB29 — a mesma regra da lista e do salvar); sem ela, a futura mais próxima ou a mais
 *  recente — o GET nunca esconde o que está gravado. */
export async function getService(
  id: number, schemaName: string, institutionId: number, today: string | null = null
): Promise<ServiceFull | null> {
  assertSchemaName(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT p.id, p.identifier, p.description,
            p.tb_category_id        AS categoryId,
            c.description           AS categoryDescription,
            p.tb_financial_plans_id AS financialPlansId,
            f.description           AS financialPlansDescription,
            COALESCE(p.promotion, 'N')  AS promotion,
            COALESCE(p.highlights, 'N') AS highlights,
            COALESCE(p.published, 'N')  AS published,
            COALESCE(p.active, 'S')     AS active,
            CAST(p.note AS CHAR)        AS note,
            sv.tb_service_tax_rule_id   AS serviceTaxRuleId,
            CASE WHEN r.id IS NULL THEN NULL ELSE
              CONCAT(r.tb_service_list_id, ' \u00b7 ', COALESCE(ct.name, ''), '/', COALESCE(st.abbreviation, ''),
                     ' \u00b7 ', FORMAT(r.aliq, 2), '%') END AS serviceTaxRuleLabel,
            sv.nbs                  AS nbs,
            nb.description          AS nbsDescription,
            -- D-IB40: a NBS gravada segue na lista oficial? — regra da peça (o JOIN abaixo NÃO filtra
            -- deleted: a descrição da NBS que saiu da lista segue exibida)
            CASE WHEN sv.nbs IS NULL THEN NULL
                 WHEN ${nbsAcceptedSql('nb')} THEN 1 ELSE 0 END AS nbsAcceptedToday,
            si.classification_code  AS ibsClassificationCode,
            si.place_indicator_code AS ibsPlaceIndicatorCode,
            pi.description          AS ibsPlaceIndicatorDescription
     FROM \`${schemaName}\`.tb_product p
     LEFT JOIN \`${schemaName}\`.tb_service sv
       ON sv.id = p.id AND sv.tb_institution_id = p.tb_institution_id AND sv.deleted = 'N'
     LEFT JOIN setes_central.tb_nbs nb ON nb.code = sv.nbs
     LEFT JOIN \`${schemaName}\`.tb_service_ibscbs si
       ON si.id = p.id AND si.tb_institution_id = p.tb_institution_id AND si.deleted = 'N'
     LEFT JOIN setes_central.tb_ibscbs_place_indicator pi ON pi.code = si.place_indicator_code
     LEFT JOIN \`${schemaName}\`.tb_service_tax_rule r
       ON r.id = sv.tb_service_tax_rule_id AND r.tb_institution_id = sv.tb_institution_id AND r.deleted = 'N'
     LEFT JOIN setes_central.tb_city ct ON ct.id = r.tb_city_id
     LEFT JOIN setes_central.tb_state st ON st.id = ct.tb_state_id
     LEFT JOIN \`${schemaName}\`.tb_category c
       ON c.id = p.tb_category_id AND c.tb_institution_id = p.tb_institution_id
     LEFT JOIN \`${schemaName}\`.tb_financial_plans f
       ON f.id = p.tb_financial_plans_id AND f.tb_institution_id = p.tb_institution_id
     WHERE p.id = ? AND p.tb_institution_id = ? AND p.deleted = 'N'
       AND p.kind = 'S'`,
    [id, institutionId]
  )
  if (!rows[0]) return null
  const prices = await listServicePrices(id, schemaName, institutionId)
  const {
    ibsClassificationCode, ibsPlaceIndicatorCode, ibsPlaceIndicatorDescription, nbsAcceptedToday,
    ...base
  } = rows[0]
  // D-IB29: a tela mostra "vale a partir de"/"válida até" da linha exibida (sem data = a mais recente).
  const shown = ibsClassificationCode
    ? await classificationForDisplay(pool, ibsClassificationCode, today)
    : null
  // D-IB37 por componente (sem data = não avaliado)
  const accepted = ibsClassificationCode && today
    ? await classificationAcceptance(pool, ibsClassificationCode, ibsPlaceIndicatorCode, today)
    : null
  const ibscbs: ServiceIbscbsRow | null = ibsClassificationCode ? {
    classificationCode:        ibsClassificationCode,
    cst:                       deriveCst(ibsClassificationCode),
    classificationName:        shown?.name ?? null,
    validFrom:                 shown?.validFrom ?? null,
    validUntil:                shown?.validUntil ?? null,
    // D-IB37: aceita HOJE pela regra do cadastro? — o par e cada código (o selo aponta o campo)
    acceptedToday:               accepted ? accepted.classification && accepted.placeIndicator : null,
    classificationAcceptedToday: accepted ? accepted.classification : null,
    placeIndicatorAcceptedToday: accepted ? accepted.placeIndicator : null,
    placeIndicatorCode:        ibsPlaceIndicatorCode,
    placeIndicatorDescription: ibsPlaceIndicatorDescription ?? null,
  } : null
  return {
    ...base, prices, ibscbs,
    nbsAcceptedToday: nbsAcceptedToday == null ? null : Number(nbsAcceptedToday) === 1,
  }
}

/** FKs do form validadas DENTRO da transação — 400 com fields[]. */
async function assertRefs(
  conn: PoolConnection, input: ServiceInput,
  schemaName: string, institutionId: number, serviceId: number | null = null, storedCategoryId: number | null = null
): Promise<void> {
  const check = async (
    table: string, id: number, field: string, label: string
  ) => {
    const [rows] = await conn.query<any[]>(
      `SELECT 1 FROM \`${schemaName}\`.${table}
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [id, institutionId]
    )
    if (rows.length === 0) {
      throw new HttpError(400, `${label} inexistente`,
        [{ field, message: `${label} não encontrada` }])
    }
  }
  await check('tb_category', input.categoryId, 'categoryId', 'Categoria')
  // Q-PR38' (a) + Q-PR49 (a): a categoria que NASCE ou MUDA tem de servir ao serviço — o MESMO predicado do lookup (A-PR1: a gravada,
  // inalterada, não bloqueia editar o resto)
  if (serviceId === null || input.categoryId !== storedCategoryId) {
    const [ok] = await conn.query<any[]>(
      `SELECT 1 FROM \`${schemaName}\`.tb_category c
        WHERE c.id = ? AND c.tb_institution_id = ? AND c.deleted = 'N' AND ${serviceCategorySql(schemaName, 'c')}`,
      [input.categoryId, institutionId])
    if ((ok as any[]).length === 0) {
      throw new HttpError(400, 'Categoria não é de serviço',
        [{ field: 'categoryId', message: 'Escolha uma categoria de serviço' }], ErrorCodes.CATEGORY_NOT_FOR_SERVICE)
    }
  }
  if (input.financialPlansId != null) {
    await check('tb_financial_plans', input.financialPlansId,
      'financialPlansId', 'Plano financeiro')
  }
  await assertPriceListsAlive(conn, schemaName, institutionId, input.prices ?? [])
  await assertServiceTaxRuleRef(conn, input.serviceTaxRuleId ?? null, schemaName, institutionId)
  await assertClassificationIfChanged(conn, input, schemaName, institutionId, serviceId)
}

/** FK literal da regra de ISS (D1 da regra de serviço) conferida na transação — 400 com fields[]. Usada pelo PUT do cadastro e pela rota
 *  própria do enquadramento (D-PR45). */
async function assertServiceTaxRuleRef(
  conn: PoolConnection, serviceTaxRuleId: number | null, schemaName: string, institutionId: number
): Promise<void> {
  if (serviceTaxRuleId == null) return
  const [rows] = await conn.query<any[]>(
    `SELECT 1 FROM \`${schemaName}\`.tb_service_tax_rule WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
    [serviceTaxRuleId, institutionId])
  if (rows.length === 0) {
    throw new HttpError(400, 'Regra de tributação de serviço inexistente',
      [{ field: 'serviceTaxRuleId', message: 'Regra de tributação de serviço não encontrada' }])
  }
}

/** Fase IBS/CBS (D-IB6): NBS e classificação conferidas no catálogo central pela peça, na data de HOJE do estabelecimento (PADROES §10 —
 *  conexão da transação). 422 com fields[]. D-IB30: só o que MUDOU em relação ao gravado (precedente D-G34) — a classificação inalterada
 *  que venceu não bloqueia uma edição de preço; quem barra a vencida é o faturamento (D-IB8). */
async function assertClassificationIfChanged(
  conn: PoolConnection, input: ServiceFiscalClassificationInput,
  schemaName: string, institutionId: number, serviceId: number | null
): Promise<void> {
  const changed = await changedClassification(conn, input, schemaName, institutionId, serviceId)
  if (changed.nbs != null || changed.ibscbs != null) {
    const today = await todayFor(schemaName, institutionId, conn)
    await assertServiceClassification(conn, { nbs: changed.nbs, ibscbs: changed.ibscbs }, today, undefined, changed.checks)
  }
}

interface ChangedClassification {
  nbs?:    string | null
  ibscbs?: { classificationCode: string; placeIndicatorCode: string } | null
  /** Qual código do par mudou (ausente = serviço novo: confere os dois). */
  checks?: { classification: boolean; placeIndicator: boolean }
}

/** D-IB30: a parte de NBS/classificação do payload que DIFERE do gravado (lida na transação —
 *  o serviço já está travado pelo FOR UPDATE do tb_product no PUT). Serviço novo = tudo. */
async function changedClassification(
  conn: PoolConnection, input: ServiceFiscalClassificationInput,
  schemaName: string, institutionId: number, serviceId: number | null
): Promise<ChangedClassification> {
  if (serviceId === null) return { nbs: input.nbs, ibscbs: input.ibscbs }
  const out: ChangedClassification = {}
  if (input.nbs != null) {
    const [rows] = await conn.query<any[]>(
      `SELECT nbs FROM \`${schemaName}\`.tb_service WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [serviceId, institutionId])
    if (rows[0]?.nbs !== input.nbs) out.nbs = input.nbs
  }
  if (input.ibscbs != null) {
    const [rows] = await conn.query<any[]>(
      `SELECT classification_code AS c, place_indicator_code AS p FROM \`${schemaName}\`.tb_service_ibscbs
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [serviceId, institutionId])
    const stored = rows[0]
    // por COMPONENTE: trocar só o cIndOp não reconfere o cClassTrib inalterado (gate adversarial do delta)
    const classification = !stored || stored.c !== input.ibscbs.classificationCode
    const placeIndicator = !stored || stored.p !== input.ibscbs.placeIndicatorCode
    if (classification || placeIndicator) {
      out.ibscbs = input.ibscbs
      out.checks = { classification, placeIndicator }
    }
  }
  return out
}

/** Fase IBS/CBS (D-IB6/D-IB22): NBS em tb_service e a peça 1:1 tb_service_ibscbs, na MESMA
 *  transação do serviço. Ausente = não mexe; null = remove; valor = grava (presença). */
async function syncServiceClassification(
  conn: PoolConnection, serviceId: number, input: ServiceFiscalClassificationInput,
  schemaName: string, institutionId: number, userId: number | null
): Promise<void> {
  if (input.nbs !== undefined) {
    await conn.query(
      `UPDATE \`${schemaName}\`.tb_service SET nbs = ?, updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ?`,
      [input.nbs, serviceId, institutionId]
    )
  }
  if (input.ibscbs === null) {
    await conn.query(
      `UPDATE \`${schemaName}\`.tb_service_ibscbs SET deleted = 'S', tb_user_id = ?, updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`,
      [userId, serviceId, institutionId]
    )
  } else if (input.ibscbs !== undefined) {
    await conn.query(
      `INSERT INTO \`${schemaName}\`.tb_service_ibscbs
         (id, tb_institution_id, classification_code, place_indicator_code, tb_user_id, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         -- AUTOR e data só mudam quando a classificação MUDA (o app reenvia o par em todo
         -- salvar — re-score socrático da IB-1). As atribuições são avaliadas da esquerda
         -- para a direita: autor/data comparam o estado ANTIGO, por isso vêm primeiro.
         tb_user_id = IF(deleted = 'N' AND classification_code = VALUES(classification_code)
                         AND place_indicator_code = VALUES(place_indicator_code), tb_user_id, VALUES(tb_user_id)),
         updated_at = IF(deleted = 'N' AND classification_code = VALUES(classification_code)
                         AND place_indicator_code = VALUES(place_indicator_code), updated_at, NOW()),
         classification_code = VALUES(classification_code),
         place_indicator_code = VALUES(place_indicator_code),
         deleted = 'N'`,
      [serviceId, institutionId, input.ibscbs.classificationCode, input.ibscbs.placeIndicatorCode, userId]
    )
  }
}

/** Especialização tb_service (D3) — FK literal para a regra (D1), gravada na
 *  MESMA transação do produto; presença da linha = serviço enquadrado. */
async function upsertServiceRule(
  conn: PoolConnection, serviceId: number, serviceTaxRuleId: number | null,
  schemaName: string, institutionId: number
): Promise<void> {
  await conn.query(
    `INSERT INTO \`${schemaName}\`.tb_service
       (id, tb_institution_id, tb_service_tax_rule_id, created_at, updated_at, deleted)
     VALUES (?, ?, ?, NOW(), NOW(), 'N')
     ON DUPLICATE KEY UPDATE
       tb_service_tax_rule_id = VALUES(tb_service_tax_rule_id), deleted = 'N', updated_at = NOW()`,
    [serviceId, institutionId, serviceTaxRuleId]
  )
}

/** Grade tb_price na MESMA transação — peça `@shared/price` (D4 do serviço executada na onda 1 de produtos — D-PR2). */
async function syncPrices(
  conn: PoolConnection, serviceId: number, input: ServiceInput,
  schemaName: string, institutionId: number
): Promise<void> {
  await syncProductPrices(conn, schemaName, institutionId, serviceId, input.prices ?? [])
}

const PRODUCT_FIELDS = (input: ServiceInput) => [
  input.description, input.categoryId, input.financialPlansId ?? null,
  input.promotion ?? 'N', input.highlights ?? 'N', input.published ?? 'N',
  input.active ?? 'S', input.note ?? null,
]

/** `userId` (do JWT): autor da classificação IBS/CBS (tb_service_ibscbs.tb_user_id — gate da IB-1). */
export async function insertService(
  input: ServiceInput, schemaName: string, institutionId: number, userId: number | null = null
): Promise<number> {
  assertSchemaName(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    // D-PR2 (onda 1 de produtos): o id sai da peça `@shared/product-id` — 1º statement da transação (trava da institution pela regra 7
    // do PADROES §9 e MAX sem next-key lock nas linhas de produto: sem ciclo com o faturamento).
    const id = await allocateProductId(conn, schemaName, institutionId)
    await assertRefs(conn, input, schemaName, institutionId)
    // D1: identifier em branco recebe o próprio id; D-PR7: único entre todos os produtos vivos (P/M/C/S).
    const identifier = identifierOrId(input.identifier, id)
    await assertIdentifierFree(conn, schemaName, institutionId, identifier, null,
      { automatic: identifier !== (input.identifier ?? '').trim() })

    await conn.query(
      `INSERT INTO \`${schemaName}\`.tb_product
         (id, identifier, tb_institution_id, description, kind,
          tb_category_id, tb_financial_plans_id, promotion, highlights,
          published, active, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'S', ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [id, identifier, institutionId,
       input.description, input.categoryId, input.financialPlansId ?? null,
       input.promotion ?? 'N', input.highlights ?? 'N',
       input.published ?? 'N', input.active ?? 'S', input.note ?? null]
    )
    await syncPrices(conn, id, input, schemaName, institutionId)
    await upsertServiceRule(conn, id, input.serviceTaxRuleId ?? null, schemaName, institutionId)
    await syncServiceClassification(conn, id, input, schemaName, institutionId, userId)

    await conn.commit()
    return id
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

export async function updateService(
  id: number, input: ServiceInput, schemaName: string, institutionId: number, userId: number | null = null
): Promise<boolean> {
  assertSchemaName(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()

    // kind='S' no WHERE: este módulo NUNCA edita mercadoria (D5).
    const [rows] = await conn.query<any[]>(
      `SELECT identifier, tb_category_id AS categoryId FROM \`${schemaName}\`.tb_product
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'
          AND kind = 'S' FOR UPDATE`,
      [id, institutionId]
    )
    if (rows.length === 0) {
      await conn.rollback()
      return false
    }
    const identifier = identifierOrId(input.identifier, id)
    if (identifier !== rows[0].identifier) {
      // D-PR7 + A-PR1: só o código que MUDA é conferido — com o lock da institution antes da 1ª leitura consistente.
      await lockForIdentifierChange(conn, institutionId)
      await assertIdentifierFree(conn, schemaName, institutionId, identifier, id,
        { automatic: identifier !== (input.identifier ?? '').trim() })
    }
    await assertRefs(conn, input, schemaName, institutionId, id,
      rows[0].categoryId == null ? null : Number(rows[0].categoryId))

    await conn.query(
      `UPDATE \`${schemaName}\`.tb_product
          SET identifier = ?, description = ?, tb_category_id = ?,
              tb_financial_plans_id = ?, promotion = ?, highlights = ?,
              published = ?, active = ?, note = ?, updated_at = NOW()
        WHERE id = ? AND tb_institution_id = ? AND kind = 'S'`,
      [identifier, ...PRODUCT_FIELDS(input), id, institutionId]
    )
    await syncPrices(conn, id, input, schemaName, institutionId)
    await upsertServiceRule(conn, id, input.serviceTaxRuleId ?? null, schemaName, institutionId)
    await syncServiceClassification(conn, id, input, schemaName, institutionId, userId)

    await conn.commit()
    return true
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

/**
 * D-PR45 (Rodada 7 de produtos, Valdo 2026-10-20 — fecha a Q-PR52): o ENQUADRAMENTO FISCAL do serviço — o vínculo com a regra de ISS
 * (`tb_service.tb_service_tax_rule_id`) e a presunção IBS/CBS (`tb_service.nbs` + `tb_service_ibscbs`) — tem a WEB como ÚNICA escritora:
 * o legado não produz esses dois fatos. Por isso as duas gravações têm rota PRÓPRIA (`PUT /api/services/:id/tax-rule` e
 * `PUT /api/services/:id/ibscbs`, no roteador do módulo — `services.routes.ts`) — o dono do
 * CADASTRO pode ser o ERP Desktop (origem D), o dono do ENQUADRAMENTO é a web. Os dados do cadastro seguem pelo PUT do cadastro.
 * Mesmo protocolo do PUT: trava da linha do produto (kind S) 1º, FK/catálogo conferidos na transação, e os MESMOS escritores únicos
 * (`upsertServiceRule` / `syncServiceClassification`) — a cerca por varredura (`adversarial-r7-gate.test.ts`) confere que só eles existem.
 */
async function lockServiceRow(conn: PoolConnection, id: number, schemaName: string, institutionId: number): Promise<boolean> {
  const [rows] = await conn.query<any[]>(
    `SELECT id FROM \`${schemaName}\`.tb_product
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' AND kind = 'S' FOR UPDATE`,
    [id, institutionId])
  return rows.length > 0
}

/** D-PR45: só o vínculo serviço → regra de ISS (null = sem regra). false = serviço não encontrado. */
export async function updateServiceTaxRule(
  id: number, serviceTaxRuleId: number | null, schemaName: string, institutionId: number
): Promise<boolean> {
  assertSchemaName(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    if (!(await lockServiceRow(conn, id, schemaName, institutionId))) { await conn.rollback(); return false }
    await assertServiceTaxRuleRef(conn, serviceTaxRuleId, schemaName, institutionId)
    await upsertServiceRule(conn, id, serviceTaxRuleId, schemaName, institutionId)
    await conn.commit()
    return true
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

/** D-PR45: só a presunção IBS/CBS (NBS e/ou o par cClassTrib × cIndOp) — a mesma semântica do PUT (ausente = não mexe · null = remove ·
 *  valor = grava), com a conferência do catálogo só do que MUDOU (D-IB30). false = serviço não encontrado. */
export async function updateServiceFiscalClassification(
  id: number, input: ServiceFiscalClassificationInput, schemaName: string, institutionId: number, userId: number | null = null
): Promise<boolean> {
  assertSchemaName(schemaName)
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    if (!(await lockServiceRow(conn, id, schemaName, institutionId))) { await conn.rollback(); return false }
    await assertClassificationIfChanged(conn, input, schemaName, institutionId, id)
    await syncServiceClassification(conn, id, input, schemaName, institutionId, userId)
    await conn.commit()
    return true
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    conn.release()
  }
}

/** Soft delete (kind='S' no WHERE); usos históricos ficam pelos JOINs. */
export async function softDeleteService(
  id: number, schemaName: string, institutionId: number
): Promise<boolean> {
  assertSchemaName(schemaName)
  const [result] = await pool.query<any>(
    `UPDATE \`${schemaName}\`.tb_product
        SET deleted = 'S', updated_at = NOW()
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'
        AND kind = 'S'`,
    [id, institutionId]
  )
  return result.affectedRows > 0
}

// ---------------------------------------------------------------------
// Lookups de apoio do form (LIMIT 100, escapeLike)
// ---------------------------------------------------------------------

async function lookup(
  table: string, filter: string, schemaName: string, institutionId: number
): Promise<ServiceLookupRow[]> {
  assertSchemaName(schemaName)
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT id, description, description AS name
       FROM \`${schemaName}\`.${table}
      WHERE tb_institution_id = ? AND deleted = 'N'
        AND (? IS NULL OR description LIKE ?)
      ORDER BY description
      LIMIT 100`,
    [institutionId, like, like]
  )
  return rows
}

/** Categorias que servem ao SERVIÇO — pelo FATO (Q-PR49 (a), Rodada 6 de produtos): só as kind 'S' quando o estabelecimento tem
 *  alguma S viva (não excluída e ativa); senão TODAS (as do legado nascem 'P'). Predicado ÚNICO da peça `@shared/category-kind` — o
 *  mesmo do save. */
export async function listCategoriesLookup(
  filter: string, schemaName: string, institutionId: number
): Promise<ServiceLookupRow[]> {
  assertSchemaName(schemaName)
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT c.id, c.description, c.description AS name
       FROM \`${schemaName}\`.tb_category c
      WHERE c.tb_institution_id = ? AND c.deleted = 'N' AND ${serviceCategorySql(schemaName, 'c')}
        AND (? IS NULL OR c.description LIKE ?)
      ORDER BY c.description
      LIMIT 100`,
    [institutionId, like, like]
  )
  return rows
}

export const listFinancialPlansLookup = (
  filter: string, schemaName: string, institutionId: number
) => lookup('tb_financial_plans', filter, schemaName, institutionId)

/** Tabelas de preço vivas — grade do serviço NOVO (o app fala só com
 *  /api/services; nunca com o endpoint do módulo vizinho). */
export async function listPriceListsLookup(
  schemaName: string, institutionId: number
): Promise<ServiceLookupRow[]> {
  assertSchemaName(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT id, description
       FROM \`${schemaName}\`.tb_price_list
      WHERE tb_institution_id = ? AND deleted = 'N'
      ORDER BY description, id
      LIMIT 100`,
    [institutionId]
  )
  return rows
}

/** Regras de tributacao de servico VIVAS/ativas da institution — lookup do
 *  form (FK literal D1). Rotulo: item · cidade/UF · aliquota. */
export async function listServiceTaxRulesLookup(
  filter: string, schemaName: string, institutionId: number
): Promise<ServiceLookupRow[]> {
  assertSchemaName(schemaName)
  const like = filter ? `%${escapeLike(filter)}%` : null
  const [rows] = await pool.query<any[]>(
    `SELECT r.id,
            CONCAT(r.tb_service_list_id, ' \u00b7 ', COALESCE(c.name, ''), '/', COALESCE(st.abbreviation, ''),
                   ' \u00b7 ', FORMAT(r.aliq, 2), '%') AS description
       FROM \`${schemaName}\`.tb_service_tax_rule r
       LEFT JOIN setes_central.tb_city c ON c.id = r.tb_city_id
       LEFT JOIN setes_central.tb_state st ON st.id = c.tb_state_id
       LEFT JOIN setes_central.tb_service_list sl ON sl.id = r.tb_service_list_id
      WHERE r.tb_institution_id = ? AND r.deleted = 'N' AND r.active = 'S'
        AND (? IS NULL OR c.name LIKE ? OR r.tb_service_list_id LIKE ? OR sl.description LIKE ?)
      ORDER BY c.name, r.tb_service_list_id
      LIMIT 100`,
    [institutionId, like, like, like, like]
  )
  return rows
}
