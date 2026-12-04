import { Request, Response } from 'express'
import { handleError } from '@shared/http/controller-utils'
import { ErrorCodes } from '@shared/errors/error-codes'
import { sequenceQueryDto } from './invoice-sequence-control.dto'
import { fetchSequence } from './invoice-sequence-control.service'

/** Controller: HTTP ↔ service (envelope { ok, data }). */
export async function list(req: Request, res: Response): Promise<void> {
  const parsed = sequenceQueryDto.safeParse(req.query)
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validação falhou', code: ErrorCodes.VALIDATION_FAILED,
      fields: parsed.error.issues.map(i => ({ field: i.path.join('.'), message: i.message })),
    })
    return
  }
  try {
    res.json({ ok: true, data: await fetchSequence(req.institution!, parsed.data) })
  } catch (err) {
    handleError(res, err, 'invoice-sequence-control GET')
  }
}
