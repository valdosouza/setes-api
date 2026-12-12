import { DeferralTax } from '@shared/taxes-ibscbs'

/**
 * Tipos do módulo taxes-ibscbs — Registro da reforma tributária (IBS/CBS) do estabelecimento (IBS.E10.P2, migration 090):
 * `tb_taxes_ibscbs` (PK id + tb_institution_id; id MAX+1 por institution) e a filha `tb_taxes_ibscbs_deferral` (o percentual de
 * diferimento por tributo — A-CLS4). A regra de tributação de mercadoria aponta para ele pelo elo `tb_tax_rule.tb_taxes_ibscbs_id`
 * (Q-CLS13). Não confundir com o catálogo central de CST `setes_central.tb_tax_ibscbs`.
 */

/** Uma linha de diferimento: tributo (U = IBS da UF, M = IBS do município, C = CBS) e o percentual, acima de 0 e até 100. */
export interface TaxesIbscbsDeferral {
  tax:  DeferralTax
  rate: number
}

export interface TaxesIbscbsListRow {
  id:                 number
  description:        string
  classificationCode: string
}

export interface TaxesIbscbsDetail extends TaxesIbscbsListRow {
  /** Só os tributos com diferimento (linha ausente = sem diferimento; o zero nunca é gravado — A-CLS4), na ordem U, M, C. */
  deferrals: TaxesIbscbsDeferral[]
}

/** O corpo já conferido pelo DTO: `rate` normalizado como o banco guarda ("8.5000"). */
export interface TaxesIbscbsInput {
  description:        string
  classificationCode: string
  deferrals:          { tax: DeferralTax; rate: string }[]
}
