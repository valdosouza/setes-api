/// <reference types="jest" />
/**
 * Porta HTTP do módulo bank-slips para os testes do COB.E7.P1: as rotas VERDADEIRAS, com a sessão já resolvida. A guarda
 * de permissão é do gateway e não roda aqui: quem prova o privilégio de cada rota é `privilegios-rotas-d-pv2.test.ts`.
 */
import express from 'express'
import bankSlipsRoutes from '../modules/bank-slips/bank-slips.routes'

export const scope = { schemaName: 'setes_setes', institutionId: 1, userId: 7 }

export function bankSlipsApp(): express.Express {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => { (req as any).institution = { ...scope, role: 'admin' }; next() })
  app.use('/api/bank-slips', bankSlipsRoutes)
  return app
}
