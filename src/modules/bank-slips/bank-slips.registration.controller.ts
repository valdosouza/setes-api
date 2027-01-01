import { Request, Response } from 'express'
import { z } from 'zod'
import logger from '@shared/logger/logger'
import { handleError, parseBody, parseId } from '@shared/http/controller-utils'
import { denyPrivilege } from '@shared/auth/require-privilege'
import { reapplyEffectVerdict } from './bank-slips.reapply-policy'
import { BankSlipScope } from './bank-slips.service'
import { batchRegisterBankSlipDto } from './bank-slips.dto'
import {
  registerSlip, registerSlips, refreshSlip, refreshAll, fetchSlipPdf, paySandbox, reapplyEffect, peekReapplyEvent,
} from './bank-slips.registration.service'

function scopeOf(req: Request): BankSlipScope {
  const { schemaName, institutionId, userId } = req.institution!
  return { schemaName, institutionId, userId: Number(userId) }
}

export async function register(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res); if (id === null) return
  try {
    const r = await registerSlip(id, scopeOf(req))
    logger.info('Boleto registrado no banco', { institutionId: req.institution!.institutionId, ...r })
    res.status(201).json({ ok: true, data: r })
  } catch (err) { handleError(res, err, 'bank-slips/:id/register POST') }
}

/** COB.E7.P1: 200 mesmo com tudo recusado (D24) — quem diz o que houve com cada boleto é a linha dele. */
export async function batchRegister(req: Request, res: Response): Promise<void> {
  const body = parseBody(batchRegisterBankSlipDto, req, res); if (body === null) return
  try {
    const { results, retryAfterSeconds, ...counters } = await registerSlips(body.slipIds, scopeOf(req))
    logger.info('Lote de registro de boletos no banco', { institutionId: req.institution!.institutionId, ...counters })
    res.json({ ok: true, data: { ...counters, retryAfterSeconds, results } })
  } catch (err) { handleError(res, err, 'bank-slips/batch-register POST') }
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res); if (id === null) return
  try { res.json({ ok: true, data: await refreshSlip(id, scopeOf(req)) }) }
  catch (err) { handleError(res, err, 'bank-slips/:id/refresh POST') }
}

const refreshAllDto = z.object({
  minMinutes: z.number().int().min(1).max(1440).optional(),   // piso do servidor: 0 deixava o throttle na mão do cliente (LOW do gate)
  limit:      z.number().int().min(1).max(50).optional(),
}).default({})

export async function refreshOpen(req: Request, res: Response): Promise<void> {
  const body = parseBody(refreshAllDto, req, res); if (body === null) return
  try {
    const report = await refreshAll(scopeOf(req), body)
    logger.info('Consulta ativa dos boletos registrados', { institutionId: req.institution!.institutionId, ...report, errors: report.errors.length })
    res.json({ ok: true, data: report })
  } catch (err) { handleError(res, err, 'bank-slips/refresh POST') }
}

export async function pdf(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res); if (id === null) return
  try { res.json({ ok: true, data: await fetchSlipPdf(id, scopeOf(req)) }) }
  catch (err) { handleError(res, err, 'bank-slips/:id/pdf GET') }
}

const payDto = z.object({ via: z.enum(['BOLETO', 'PIX']).default('BOLETO') }).default({ via: 'BOLETO' })

export async function paySandboxHandler(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res); if (id === null) return
  const body = parseBody(payDto, req, res); if (body === null) return
  try { res.json({ ok: true, data: await paySandbox(id, body.via, scopeOf(req)) }) }
  catch (err) { handleError(res, err, 'bank-slips/:id/pay-sandbox POST') }
}

const reapplyDto = z.object({
  attempt: z.number().int().min(1),
  event:   z.number().int().min(1),
})

export async function reapply(req: Request, res: Response): Promise<void> {
  const id = parseId(req, res); if (id === null) return
  const body = parseBody(reapplyDto, req, res); if (body === null) return
  try {
    // D-PV27: o privilégio é o do EFEITO — lido da voz do evento ANTES de executar (a rota é aberta por nome na guarda)
    const event = await peekReapplyEvent(id, body.attempt, body.event, scopeOf(req))
    const policy = await reapplyEffectVerdict(req.institution!, event)
    if (policy.verdict !== 'ok') { denyPrivilege(res, policy.verdict, policy.interfaces); return }
    const r = await reapplyEffect(id, body.attempt, body.event, scopeOf(req))
    logger.info('Efeito da voz do banco reaplicado', { institutionId: req.institution!.institutionId, ...r })
    res.status(201).json({ ok: true, data: r })
  } catch (err) { handleError(res, err, 'bank-slips/:id/reapply POST') }
}
