import { z } from 'zod'
import { MODELS_NUMBERED_AT_TRANSMISSION } from '@shared/invoice'
import { SEQUENCE_ENVIRONMENTS, SEQUENCE_SERIE_MAX, SEQUENCE_NUMBER_MAX } from '@shared/invoice-sequence-control'

/** O intervalo pedido tem no máximo 1.000 números (S7 da ficha do NFE.E1.P6). */
export const SEQUENCE_RANGE_MAX = 1000

const digits = (max: number, what: string) =>
  z.string({ required_error: `Informe ${what}` }).regex(new RegExp(`^\\d{1,${max}}$`), `Informe ${what} (só dígitos)`).transform(Number)

/**
 * GET /api/invoice-sequence-control?model=&serie=&environment=&from=&to= — todos obrigatórios. O modelo é o numerado na transmissão
 * (hoje só a NF-e); homologação e produção são sequências separadas.
 */
export const sequenceQueryDto = z.object({
  model: z.string({ required_error: 'Informe o modelo' })
    .refine(v => MODELS_NUMBERED_AT_TRANSMISSION.includes(v), `Modelo sem controle de sequência (aceito: ${MODELS_NUMBERED_AT_TRANSMISSION.join(', ')})`),
  serie: digits(3, 'a série').refine(v => v <= SEQUENCE_SERIE_MAX, `Série de 0 a ${SEQUENCE_SERIE_MAX}`),
  environment: z.enum(SEQUENCE_ENVIRONMENTS, { errorMap: () => ({ message: 'Ambiente: H (homologação) ou P (produção)' }) }),
  from: digits(9, 'o número inicial').refine(v => v >= 1 && v <= SEQUENCE_NUMBER_MAX, 'Número inicial de 1 a 999999999'),
  to: digits(9, 'o número final').refine(v => v >= 1 && v <= SEQUENCE_NUMBER_MAX, 'Número final de 1 a 999999999'),
}).superRefine((q, ctx) => {
  if (q.from < 1 || q.to < 1) return                       // já recusado no campo
  if (q.to < q.from) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'O número final não pode ser menor que o inicial' })
  else if (q.to - q.from + 1 > SEQUENCE_RANGE_MAX) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: `Peça no máximo ${SEQUENCE_RANGE_MAX} números por vez` })
  }
})

export type SequenceQueryDto = z.infer<typeof sequenceQueryDto>
