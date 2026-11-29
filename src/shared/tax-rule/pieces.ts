import pool from '@shared/db/connection'
import { merchandiseKindSql } from '@shared/product-kind'
import { assertSchema } from '@shared/db/schema'
import { HttpError } from '@shared/errors/http-error'
import {
  TaxRulePieces, IcmsPiece, IcmsStPiece, IpiPiece, PisCofinsPiece, IiPiece, IbscbsPiece,
} from './types'

/**
 * Peças 1:1 da regra — leitura e escrita TRANSACTION-AWARE (recebem conn).
 * PRESENÇA = incidência: salvar sincroniza (soft-delete geral + upsert das
 * presentes — padrão syncInterfaces do módulo modules); a leitura só devolve
 * as vivas. Decisões 1/23 do prompt da fase.
 *
 * CHAVE = (id, institution) na regra e nas 6 peças (GRUPO.E7.P2, migration 086 — PM-30): com matriz e filial no mesmo schema o
 * mesmo `id` (TRB_CODIGO de cada Firebird, pelo setes-sync) existe nas duas; toda leitura e escrita de peça leva o par.
 */

export async function loadPieces(
  schemaName: string, institutionId: number, ruleId: number
): Promise<TaxRulePieces> {
  const s = assertSchema(schemaName)
  const pieces: TaxRulePieces = {}

  const [icms] = await pool.query<any[]>(
    `SELECT tb_tax_icms_nr_id AS cstNr, tb_tax_icms_sn_id AS csosn,
            tb_deter_base_tax_icms_id AS modBc, tb_discharge_icms_id AS dischargeId,
            aliq, aliq_reduction AS aliqReduction, base_reduction AS baseReduction,
            deferred, deferred_aliq AS deferredAliq, highlight
       FROM \`${s}\`.tb_tax_rule_icms WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`, [ruleId, institutionId])
  if (icms[0]) pieces.icms = icms[0] as IcmsPiece

  const [st] = await pool.query<any[]>(
    `SELECT tb_deter_base_tax_icms_st_id AS modBcSt,
            propagate_base_reduction AS propagateBaseReduction
       FROM \`${s}\`.tb_tax_rule_icms_st WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`, [ruleId, institutionId])
  if (st[0]) pieces.icmsSt = st[0] as IcmsStPiece

  const [ipi] = await pool.query<any[]>(
    `SELECT tb_tax_ipi_id AS cst, aliq
       FROM \`${s}\`.tb_tax_rule_ipi WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`, [ruleId, institutionId])
  if (ipi[0]) pieces.ipi = ipi[0] as IpiPiece

  const [pc] = await pool.query<any[]>(
    `SELECT kind, cst, aliq
       FROM \`${s}\`.tb_tax_rule_pis_cofins
      WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' ORDER BY kind`, [ruleId, institutionId])
  if (pc.length) pieces.pisCofins = pc as PisCofinsPiece[]

  const [ii] = await pool.query<any[]>(
    `SELECT ii_aliq AS iiAliq, irpj_aliq AS irpjAliq, csll_aliq AS csllAliq,
            afrmm_aliq AS afrmmAliq, siscomex_aliq AS siscomexAliq
       FROM \`${s}\`.tb_tax_rule_ii WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`, [ruleId, institutionId])
  if (ii[0]) pieces.ii = ii[0] as IiPiece

  // IBS.E9.P3: a classificação de IBS/CBS que a regra presume (só o cClassTrib — o CST é o prefixo)
  const [ibscbs] = await pool.query<any[]>(
    `SELECT classification_code AS classificationCode
       FROM \`${s}\`.tb_tax_rule_ibscbs WHERE id = ? AND tb_institution_id = ? AND deleted = 'N'`, [ruleId, institutionId])
  if (ibscbs[0]) pieces.ibscbs = { classificationCode: String(ibscbs[0].classificationCode) } as IbscbsPiece

  return pieces
}

/**
 * Sincroniza as peças DENTRO da transação do chamador: soft-delete geral +
 * upsert das presentes (ON DUPLICATE ressuscita — presença = incidência).
 */
export async function savePieces(
  conn: any, schemaName: string, institutionId: number, ruleId: number, p: TaxRulePieces
): Promise<void> {
  const s = assertSchema(schemaName)
  for (const t of ['tb_tax_rule_icms', 'tb_tax_rule_icms_st', 'tb_tax_rule_ipi',
                   'tb_tax_rule_pis_cofins', 'tb_tax_rule_ii']) {
    await conn.query(
      `UPDATE \`${s}\`.${t} SET deleted = 'S', updated_at = NOW() WHERE id = ? AND tb_institution_id = ?`,
      [ruleId, institutionId])
  }

  if (p.icms) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_icms
         (id, tb_institution_id, tb_tax_icms_nr_id, tb_tax_icms_sn_id, tb_deter_base_tax_icms_id,
          tb_discharge_icms_id, aliq, aliq_reduction, base_reduction,
          deferred, deferred_aliq, highlight, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         tb_tax_icms_nr_id = VALUES(tb_tax_icms_nr_id),
         tb_tax_icms_sn_id = VALUES(tb_tax_icms_sn_id),
         tb_deter_base_tax_icms_id = VALUES(tb_deter_base_tax_icms_id),
         tb_discharge_icms_id = VALUES(tb_discharge_icms_id),
         aliq = VALUES(aliq), aliq_reduction = VALUES(aliq_reduction),
         base_reduction = VALUES(base_reduction), deferred = VALUES(deferred),
         deferred_aliq = VALUES(deferred_aliq), highlight = VALUES(highlight),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, p.icms.cstNr ?? null, p.icms.csosn ?? null, p.icms.modBc ?? null,
       p.icms.dischargeId ?? null, p.icms.aliq ?? null,
       p.icms.aliqReduction ?? null, p.icms.baseReduction ?? null,
       p.icms.deferred ?? 'N', p.icms.deferredAliq ?? null,
       p.icms.highlight ?? 'N'])
  }

  if (p.icmsSt) {
    if (!p.icms) {
      // ST sem ICMS próprio não existe no domínio (o delta do ST precisa do
      // próprio — §P3.3 do mapeamento).
      throw new HttpError(422, 'Peça ICMS-ST exige a peça ICMS',
        [{ field: 'icmsSt', message: 'Informe também o ICMS próprio' }])
    }
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_icms_st
         (id, tb_institution_id, tb_deter_base_tax_icms_st_id, propagate_base_reduction,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         tb_deter_base_tax_icms_st_id = VALUES(tb_deter_base_tax_icms_st_id),
         propagate_base_reduction = VALUES(propagate_base_reduction),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, p.icmsSt.modBcSt ?? null,
       p.icmsSt.propagateBaseReduction ?? 'N'])
  }

  if (p.ipi) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_ipi
         (id, tb_institution_id, tb_tax_ipi_id, aliq, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         tb_tax_ipi_id = VALUES(tb_tax_ipi_id), aliq = VALUES(aliq),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, p.ipi.cst, p.ipi.aliq ?? null])
  }

  for (const pc of p.pisCofins ?? []) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_pis_cofins
         (id, tb_institution_id, kind, cst, aliq, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         cst = VALUES(cst), aliq = VALUES(aliq),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, pc.kind, pc.cst, pc.aliq ?? null])
  }

  if (p.ii) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_ii
         (id, tb_institution_id, ii_aliq, irpj_aliq, csll_aliq, afrmm_aliq, siscomex_aliq,
          created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         ii_aliq = VALUES(ii_aliq), irpj_aliq = VALUES(irpj_aliq),
         csll_aliq = VALUES(csll_aliq), afrmm_aliq = VALUES(afrmm_aliq),
         siscomex_aliq = VALUES(siscomex_aliq),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, p.ii.iiAliq ?? null, p.ii.irpjAliq ?? null,
       p.ii.csllAliq ?? null, p.ii.afrmmAliq ?? null,
       p.ii.siscomexAliq ?? null])
  }

  // IBS.E9.P3 (D-IB137, Valdo 2026-11-24): a classificação de IBS/CBS NÃO segue o "soft-delete geral" das irmãs. Chave
  // ausente = não mexe (a tela de regra que ainda não conhece o campo não apaga a classificação sem querer — a mercadoria
  // daquela regra pararia de faturar, D-IB134); `null` explícito = remove; objeto = grava (o upsert ressuscita a linha).
  if (p.ibscbs === null) {
    await conn.query(
      `UPDATE \`${s}\`.tb_tax_rule_ibscbs SET deleted = 'S', updated_at = NOW() WHERE id = ? AND tb_institution_id = ?`,
      [ruleId, institutionId])
  }
  if (p.ibscbs) {
    await conn.query(
      `INSERT INTO \`${s}\`.tb_tax_rule_ibscbs
         (id, tb_institution_id, classification_code, created_at, updated_at, deleted)
       VALUES (?, ?, ?, NOW(), NOW(), 'N')
       ON DUPLICATE KEY UPDATE
         classification_code = VALUES(classification_code),
         deleted = 'N', updated_at = NOW()`,
      [ruleId, institutionId, p.ibscbs.classificationCode])
  }
}

/**
 * Valida as REFERÊNCIAS de especialização do seletor (decisão 38 — RA-Q1):
 * produto/cliente chegam SÓ do cadastro de origem, mas id inexistente
 * criaria regra morta (produto — sem FK física, PK composta com a
 * institution) ou 500 de FK (cliente). 422 com fields[] como os catálogos.
 */
export async function findInvalidSelectorRefs(
  schemaName: string, institutionId: number,
  selector: { productId?: number | null; entityId?: number | null }
): Promise<{ field: string; message: string }[]> {
  const s = assertSchema(schemaName)
  const invalid: { field: string; message: string }[] = []
  if (selector.productId) {
    const [rows] = await pool.query<any[]>(
      // kind de mercadoria P/M/C (onda 1 do cadastro de produtos, §4.6; o C pela ERP-DESKTOP-SINCRONIZADOR#8 — peça
      // `@shared/product-kind`): a regra de mercadoria só especializa MERCADORIA — o serviço tem a regra de
      // ISS dele (tb_service_tax_rule); um id de serviço aqui criaria regra morta.
      `SELECT id FROM \`${s}\`.tb_product
        WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' AND ${merchandiseKindSql()}`,
      [selector.productId, institutionId])
    if (!rows[0]) {
      invalid.push({ field: 'selector.productId',
        message: `Mercadoria ${selector.productId} não existe no estabelecimento` })
    }
  }
  if (selector.entityId) {
    const [rows] = await pool.query<any[]>(
      `SELECT id FROM setes_central.tb_entity
        WHERE id = ? AND deleted = 'N'`,
      [selector.entityId])
    if (!rows[0]) {
      invalid.push({ field: 'selector.entityId',
        message: `Cliente ${selector.entityId} não existe` })
    }
  }
  return invalid
}

/**
 * Valida os códigos de CST/modBC/CFOP contra os CATÁLOGOS CENTRAIS
 * (decisão 33: sem FK física em coluna string — a integridade é desta peça).
 * Devolve a lista de campos inválidos (vazia = ok).
 */
export async function findInvalidCatalogCodes(
  p: TaxRulePieces,
  selector?: { cfopId?: string | null; direction?: 'E' | 'S' }
): Promise<{ field: string; message: string }[]> {
  const invalid: { field: string; message: string }[] = []
  const check = async (table: string, code: string | null | undefined,
                       field: string) => {
    if (!code) return
    const [rows] = await pool.query<any[]>(
      `SELECT id FROM setes_central.\`${table}\` WHERE id = ? AND deleted = 'N'`,
      [code])
    if (!rows[0]) invalid.push({ field, message: `Código '${code}' não existe em ${table}` })
  }
  if (selector?.cfopId) {
    // Decisão 35: CFOP não existe sem way, e o way da natureza tem que
    // CONCORDAR com o sentido da regra — CFOP do sentido oposto = regra
    // morta (o motor filtra direction E cfop; nunca casaria).
    const [rows] = await pool.query<any[]>(
      `SELECT id, way FROM setes_central.tb_cfop WHERE id = ? AND deleted = 'N'`,
      [selector.cfopId])
    if (!rows[0]) {
      invalid.push({ field: 'selector.cfopId',
        message: `Código '${selector.cfopId}' não existe em tb_cfop` })
    } else if (rows[0].way !== 'E' && rows[0].way !== 'S') {
      invalid.push({ field: 'selector.cfopId',
        message: `CFOP '${selector.cfopId}' sem sentido (way) no catálogo` })
    } else if (selector.direction && rows[0].way !== selector.direction) {
      invalid.push({ field: 'selector.cfopId',
        message: `CFOP '${selector.cfopId}' é de ${rows[0].way === 'E'
          ? 'entrada' : 'saída'} — contradiz o sentido da regra` })
    }
  }
  if (p.icms) {
    await check('tb_tax_icms_nr', p.icms.cstNr, 'icms.cstNr')
    await check('tb_tax_icms_sn', p.icms.csosn, 'icms.csosn')
    await check('tb_deter_base_tax_icms', p.icms.modBc, 'icms.modBc')
  }
  if (p.icmsSt) {
    await check('tb_deter_base_tax_icms_st', p.icmsSt.modBcSt, 'icmsSt.modBcSt')
  }
  if (p.ipi) await check('tb_tax_ipi', p.ipi.cst, 'ipi.cst')
  for (const pc of p.pisCofins ?? []) {
    await check(pc.kind === 'P' ? 'tb_tax_pis' : 'tb_tax_cofins',
                pc.cst, `pisCofins.${pc.kind}.cst`)
  }
  return invalid
}

// ---------------------------------------------------------------------
// D42 — coerência do código ICMS com o regime do EMITENTE
// ---------------------------------------------------------------------

/** Grupo do CRT: Simples (1/2) × Normal (3); null = regime desconhecido. */
export function crtGroup(crt: string | null | undefined): 'simples' | 'normal' | null {
  if (crt === '1' || crt === '2') return 'simples'
  if (crt === '3') return 'normal'
  return null
}

/**
 * Código da peça ICMS que FALTA para o CRT do emitente (D42): Simples exige
 * CSOSN, Normal exige CST. null = coerente (ou sem peça ICMS/CRT — nada a
 * exigir). Regra incompleta é pendência de faturamento, nunca cálculo mudo.
 */
export function icmsMissingCodeForCrt(
  pieces: TaxRulePieces, crt: string | null
): 'csosn' | 'cst' | null {
  if (!pieces.icms) return null
  const group = crtGroup(crt)
  if (group === 'simples' && !pieces.icms.csosn) return 'csosn'
  if (group === 'normal' && !pieces.icms.cstNr) return 'cst'
  return null
}

/**
 * D42 — troca de regime do estabelecimento REMOVE das regras o código do
 * regime que ficou para trás: indo para Simples zera o CST; indo para o
 * Normal zera o CSOSN. As regras ficam incompletas de propósito — o
 * /billing/validate acusa e força a revisão (aviso emitido no app antes
 * de salvar). Devolve quantas regras foram afetadas.
 */
export async function clearIcmsCodesForRegime(
  schemaName: string, institutionId: number, newCrt: string
): Promise<number> {
  const s = assertSchema(schemaName)
  const group = crtGroup(newCrt)
  if (group === null) return 0
  const column = group === 'simples' ? 'tb_tax_icms_nr_id' : 'tb_tax_icms_sn_id'
  const [result] = await pool.query<any>(
    `UPDATE \`${s}\`.tb_tax_rule_icms i
       JOIN \`${s}\`.tb_tax_rule r ON r.id = i.id AND r.tb_institution_id = i.tb_institution_id
        SET i.${column} = NULL, i.updated_at = NOW()
      WHERE r.tb_institution_id = ? AND r.deleted = 'N'
        AND i.deleted = 'N' AND i.${column} IS NOT NULL`,
    [institutionId])
  return result.affectedRows ?? 0
}

/**
 * Quantas regras de tributação VIVAS especializam o produto (seletor `tb_product_id`) — contagem do cartão "Regras de tributação"
 * do painel de vínculos da ficha da mercadoria (cadastro de produtos, onda 1 — D-PR25 / §10.5 item 4: o dono do fato conta; o
 * módulo merchandise só pergunta, nunca lê a tabela da regra direto).
 */
export async function countTaxRulesForProduct(
  schemaName: string, institutionId: number, productId: number
): Promise<number> {
  const s = assertSchema(schemaName)
  const [rows] = await pool.query<any[]>(
    `SELECT COUNT(*) AS n FROM \`${s}\`.tb_tax_rule
      WHERE tb_institution_id = ? AND tb_product_id = ? AND deleted = 'N'`,
    [institutionId, productId])
  return Number(rows[0]?.n ?? 0)
}
