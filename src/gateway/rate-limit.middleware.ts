import rateLimit from 'express-rate-limit'
import { Request } from 'express'

export const rateLimitMiddleware = rateLimit({
  windowMs:        60 * 1000,
  max:             300,
  standardHeaders: true,
  legacyHeaders:   false,
  keyGenerator:    (req: Request) =>
    req.institution ? String(req.institution.institutionId) : req.ip ?? 'anonymous',
  message:         { error: 'Limite de requisições excedido. Tente novamente em 1 minuto.' },
})

// O limite POR E-MAIL das rotas públicas de senha (Q-PV38) saiu com o `/auth` (setes-api:AUTH.E7.P3, T3): é da auth-api.
