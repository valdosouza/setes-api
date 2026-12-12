import { z } from 'zod'
import { DEFERRAL_TAXES, deferralRateText } from '@shared/taxes-ibscbs'

/**
 * DTO (Zod) do Registro da reforma tributária (A-CLS4). Corpo `{ description, classificationCode, deferrals: [{ tax, rate }] }`, o
 * MESMO no POST e no PUT: o módulo nasce com a tela e não tem cliente antigo — `deferrals` é obrigatório (lista, pode vir `[]`) e o
 * PUT substitui as filhas inteiras. Toda recusa do corpo sai pelo `parseBody`: 400 VALIDATION_FAILED com o campo no formato do Zod
 * (`deferrals.0.rate`, `deferrals.1.tax`). Sem modo estrito o banco arredonda e corta calado: aqui se RECUSA, nunca se ajusta.
 */

// `rate` chega como texto ou número; a conversão é a da peça (pelo motor de IBS/CBS, Q-CLS14 (b)): acima de 0 e até 100, até 4 casas,
// e o número que o arredondamento mudaria é recusado. Depois do refine, o valor já é o texto que o banco guarda ("8.5000").
const deferralRate = z.union([z.string(), z.number()])
  .refine(v => deferralRateText(v) !== null, 'Percentual de diferimento: acima de 0 e até 100, com até 4 casas')
  .transform(v => deferralRateText(v) as string)

const deferralDto = z.object({
  tax:  z.enum(DEFERRAL_TAXES),
  rate: deferralRate,
})

export const taxesIbscbsBodyDto = z.object({
  description:        z.string().trim().min(1).max(100),
  classificationCode: z.string().regex(/^[0-9]{6}$/, 'cClassTrib com 6 dígitos'),
  deferrals:          z.array(deferralDto),
}).superRefine((body, ctx) => {
  const seen = new Set<string>()
  body.deferrals.forEach((d, i) => {
    if (seen.has(d.tax)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deferrals', i, 'tax'], message: `Tributo ${d.tax} repetido` })
    }
    seen.add(d.tax)
  })
})

export type TaxesIbscbsBodyDto = z.infer<typeof taxesIbscbsBodyDto>
