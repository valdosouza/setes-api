import app from './app'
import logger from '@shared/logger/logger'
import {
  assertIsolationLevel, assertRollbackOnTimeoutOff, assertSessionTimeZoneUtc, assertCheckConstraintsEnforced,
} from '@shared/db/connection'
import { detectLockWaitSupport } from '@shared/db/counters'
import { assertIbscbsCatalogSchema } from '@shared/ibscbs-classification'
import { assertJwtKeys } from '@shared/auth/product-token'
import { assertFiscalVoiceReadable } from '@shared/fiscal-voice'
import pool from '@shared/db/connection'
import { runMigrationsForAllInstitutions } from './migrations/runner'
import { assertF2aFreezeTriggers } from './migrations/f2a-freeze-triggers'
import { assertTerminalSchema } from '@shared/terminal'

const PORT = process.env.PORT ?? 3000

async function bootstrap() {
  try {
    // D-F13 (F2a A2): sem a chave RS256 o servidor NÃO sobe — nunca volta a aceitar HS256
    logger.info(`JWT do produto: ${assertJwtKeys()}`)
    if (process.env.JWT_SECRET) logger.warn('JWT_SECRET está no ambiente mas foi APOSENTADA (D-F13 — HS256 recusado): remova do .env')
    logger.info(`Isolamento da conexão: ${await assertIsolationLevel()}`)
    await detectLockWaitSupport()   // Q-A23: FOR UPDATE WAIT n no lock da institution
    logger.info(`innodb_rollback_on_timeout: ${await assertRollbackOnTimeoutOff()}`)   // L7
    logger.info(`Fuso da sessão do banco: ${await assertSessionTimeZoneUtc()}`)          // Q-TZ1
    logger.info(`CHECK do banco: ${await assertCheckConstraintsEnforced()}`)           // D-IB26
    logger.info(`Catálogo IBS/CBS (script 63): ${await assertIbscbsCatalogSchema()}`)   // D-IB36
    // D-F113/D-F127 (F2a A3): a voz do fisco é LIDA no fiscal_api — sem a view de cada família (ou sem o GRANT) o setes-api NÃO sobe
    // (nunca 500 na 1ª leitura da lista de OS). Ordem de deploy: nfse-api (as migrations das views) ANTES do setes-api.
    logger.info(`Voz do fisco (views): ${await assertFiscalVoiceReadable(pool)}`)
    logger.info('Iniciando migrations...')
    await runMigrationsForAllInstitutions()
    // D-F135 (F2a): os gatilhos de TRAVA da f2a_fiscal_passivo conferidos pelo NOME em cada schema — faltando, o setes-api NÃO sobe
    logger.info(`Gatilhos de TRAVA da F2a: ${await assertF2aFreezeTriggers()}`)
    // Frente tb_terminal (migration 074 — D-TM9/D-TM10/D-TM16): CHECK binário e UNIQUE de cada schema conferidos pelo NOME + sonda
    logger.info(`Registro de terminais (074): ${await assertTerminalSchema()}`)
    logger.info('Migrations concluidas. Subindo servidor...')

    app.listen(PORT, () => {
      logger.info(`Setes API rodando na porta ${PORT}`)
    })
  } catch (err) {
    logger.error('Falha na inicializacao', { err })
    process.exit(1)
  }
}

bootstrap()
