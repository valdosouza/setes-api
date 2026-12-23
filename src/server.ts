import app from './app'
import logger from '@shared/logger/logger'
import {
  assertIsolationLevel, assertRollbackOnTimeoutOff, assertSessionTimeZoneUtc, assertCheckConstraintsEnforced,
} from '@shared/db/connection'
import { detectLockWaitSupport } from '@shared/db/counters'
import { assertIbscbsCatalogSchema } from '@shared/ibscbs-classification'
import { assertIbscbsAssessmentChecks } from '@shared/ibscbs-assessment'
import { assertIbscbsSimplesChecks } from '@shared/ibscbs-simples-rate'
import { assertIbscbsRegularChecks } from '@shared/ibscbs-regular'
import { assertProductKindChecks } from '@shared/product-kind'
import { assertInvoiceSequenceControlChecks } from '@shared/invoice-sequence-control'
import { assertCompanyCnpjFormCheck } from '@shared/fiscal/company-cnpj-form'
import { assertCancelWaiverAccessKeyChecks } from '@shared/invoice/invoice-cancel-waiver-check'
import { assertTaxesIbscbsChecks } from '@shared/taxes-ibscbs'
import { ibscbsRateAlerts, loadIbscbsAliqTable } from '@shared/ibscbs-rate'
import { todayIn, DEFAULT_TIME_ZONE } from '@shared/time-zone'
import { assertJwtKeys } from '@shared/auth/product-token'
import { nodeEnvWarning } from '@shared/env/node-env'
import { assertFiscalVoiceReadable, assertVoidedRangesReadable, assertServiceAuthorityReadable } from '@shared/fiscal-voice'
import { awaitingFamiliesBootNote } from '@shared/invoice/invoice-fiscal-effect'
import { assertInstitutionSourceKindSchema } from '@shared/catalog-owner'
import pool from '@shared/db/connection'
import { runMigrationsForAllInstitutions } from './migrations/runner'
import { migrationPool, assertMigrationAccount } from './migrations/migration-pool'
import { assertAccessFreezeTriggers } from './migrations/access-freeze-triggers'
import { assertF2aFreezeTriggers } from './migrations/f2a-freeze-triggers'
import { assertPrivilegeCatalog } from '@shared/auth/assert-privilege-catalog'
import { assertCatalogUniqueNames } from '@shared/auth/catalog-unique'
import { assertInterfaceVendorOnly } from '@shared/catalog/vendor-only'
import { assertAccessViews, assertAccessSchemaViews } from '@shared/access'
import { assertInviteSchema, assertPasswordAuthorSchema } from '@shared/user/invite'
import { SETES_INSTITUTION_ID } from '@shared/auth/roles'
import { DELEGABLE_SUPER_INTERFACES } from '@shared/auth/delegable-interfaces'

const PORT = process.env.PORT ?? 3000

async function bootstrap() {
  try {
    // D-F13 (F2a A2) e setes-api:AUTH.E7.P3 (T2): o setes-api só verifica — sem a chave PÚBLICA da auth-api (JWT_PUBLIC_KEYS) o servidor
    // NÃO sobe, e em produção recusa o kid do vetor de contrato (D-AU22); nunca volta a aceitar HS256
    logger.info(`JWT do produto: ${assertJwtKeys()}`)
    if (process.env.JWT_SECRET) logger.warn('JWT_SECRET está no ambiente mas foi APOSENTADA (D-F13 — HS256 recusado): remova do .env')
    logger.info(`Isolamento da conexão: ${await assertIsolationLevel()}`)
    await detectLockWaitSupport()   // Q-A23: FOR UPDATE WAIT n no lock da institution
    logger.info(`innodb_rollback_on_timeout: ${await assertRollbackOnTimeoutOff()}`)   // L7
    logger.info(`Fuso da sessão do banco: ${await assertSessionTimeZoneUtc()}`)          // Q-TZ1
    logger.info(`CHECK do banco: ${await assertCheckConstraintsEnforced()}`)           // D-IB26
    logger.info(`Catálogo IBS/CBS (scripts 63/73): ${await assertIbscbsCatalogSchema()}`)   // D-IB36 · D-IB113
    // AUTH.E7.P2.T3 (P-1/P-10): a conta de MIGRAÇÃO (DDL, gatilhos, GRANT) — sem ela o setes-api NÃO sobe (nunca cai para DB_USER).
    // AUTH.E7.P4 (PM-57): conferida ANTES das sondas do central, que leem por ela — sem a conta, o erro é o dela, não o de uma sonda
    logger.info(`Conta de migração: ${await assertMigrationAccount()}`)
    // AUTH.E7.P4 (PM-57): as sondas de METADADO do setes_central leem pela conta de MIGRAÇÃO. No MariaDB 10.4 o
    // information_schema.CHECK_CONSTRAINTS só mostra o banco a quem tem privilégio NO BANCO, e no central a conta do app só tem privilégio
    // por tabela (ops/grants.sql §central): por ela o boot veria 0 CHECKs e não subiria (cerca auth-e7-p4-central-probes)
    logger.info(`Convite no vínculo (script 75): ${await assertInviteSchema(migrationPool())}`)                // D-UC14/D-UC15 · A-UC8
    logger.info(`Papel de quem definiu a senha (script 76): ${await assertPasswordAuthorSchema(migrationPool())}`)   // D-UC19
    logger.info(`Nomes únicos do catálogo (script 77): ${await assertCatalogUniqueNames()}`)          // D-PV43/D-PV63
    // D-CJ4/D-CJ31 (CNPJ.E4.P2): a forma canônica do CNPJ tem a guarda BINÁRIA do banco central (script 85) — faltando, NÃO sobe.
    // Pela conta de migração (AUTH.E7.P4, PM-57)
    logger.info(`Forma do CNPJ (script 85): ${await assertCompanyCnpjFormCheck(migrationPool())}`)
    // MENU.E3.P6 (PM-42, SETES-APP#40): a marca "tela só da Setes" (script central 89) — o menu do cliente, o cadastro de módulos e o
    // "vendável" leem `vendor_only`; sem ela na forma (ou com o DEFAULT do ato pela metade), NÃO sobe. Pela conta de migração (PM-57)
    logger.info(`Marca da tela da Setes (script 89): ${await assertInterfaceVendorOnly(migrationPool())}`)
    // Costura A1 da auth-api (D-AU3/D-UC9): as views centrais do veredito (script 70) — sem elas NENHUMA rota autentica
    logger.info(`Veredito de acesso (script 70): ${await assertAccessViews(SETES_INSTITUTION_ID, DELEGABLE_SUPER_INTERFACES)}`)
    // NODE_ENV (A-2 da ficha do setes-api:AUTH.E7.P3): o aviso da grafia. O SMTP (D-RS5) e o e-mail da operação (D-EA4) saíram com o
    // login: são da auth-api (P-AUTH-5).
    const envWarning = nodeEnvWarning()
    if (envWarning) logger.warn(envWarning)
    // D-F113/D-F127 (F2a A3): a voz do fisco é LIDA no fiscal_api — sem a view de cada família que o ERP lê (ou sem o GRANT) o
    // setes-api NÃO sobe (nunca 500 na 1ª leitura da lista de OS). Ordem de deploy: nfse-api (as migrations das views) ANTES do
    // setes-api. D-NE245: a família que espera o plano de cancelamento não é conferida — e o log diz isso. Desde o NFE.E1.P4 nada
    // espera: o boot confere a view da NFS-e E a da NF-e — nfse-api e nfe-api (as migrations das views) ANTES do setes-api.
    logger.info(`Voz do fisco (views): ${await assertFiscalVoiceReadable(pool)}${awaitingFamiliesBootNote()}`)
    // NFE-API#9 (setes-api:NFE.E1.P8, S8): a leitura das faixas inutilizadas que o fisco ACEITOU (copiadas para a tabela de controle de
    // sequência ao abrir a consulta — D-NE309). Sem a view 003 da nfe-api ou sem o GRANT ao setes_api, o setes-api NÃO sobe.
    logger.info(`Faixas inutilizadas aceitas (view): ${await assertVoidedRangesReadable(pool)}`)
    // setes-api:IBS.E9.P2 (D-IB125, D-IB146): os valores de IBS/CBS que o fisco calculou para a NFS-e, lidos pelo leitor do núcleo na
    // conferência dos títulos. Sem a view 008 da nfse-api ou sem o GRANT do bloco 2b ao setes_api, o setes-api NÃO sobe.
    logger.info(`Valores do fisco da NFS-e (view): ${await assertServiceAuthorityReadable(pool)}`)
    logger.info('Iniciando migrations...')
    await runMigrationsForAllInstitutions()
    // D-F135 (F2a): os gatilhos de TRAVA da f2a_fiscal_passivo conferidos pelo NOME em cada schema — faltando, o setes-api NÃO sobe.
    // AUTH.E7.P2.T3: pela conta de migração (o information_schema.TRIGGERS só mostra o gatilho a quem tem TRIGGER — D-F132)
    logger.info(`Gatilhos de TRAVA da F2a: ${await assertF2aFreezeTriggers(migrationPool())}`)
    // AUTH.E7.P2.T3 (D-AU27, P-2/P-7): os gatilhos de LISTA POSITIVA da licença e da concessão (091) em cada schema, pelo CORPO — faltando
    // ou diferentes, o setes-api NÃO sobe (a escrita de acesso do schema ficaria aberta à conta do app)
    logger.info(`Gatilhos da escrita de ACESSO: ${await assertAccessFreezeTriggers(migrationPool())}`)
    // AUTH.E7.P4 (PM-57): pela conta de migração — lê os CHECKs do central, e as sondas que gravam recuam na transação da mesma conexão
    logger.info(`Origem dos cadastros W/D (072 + 081, D-PR47, D-OI10): ${await assertInstitutionSourceKindSchema(migrationPool())}`)
    // D-IB100 (D-IB26): o domínio da opção de apuração do IBS/CBS tem a guarda BINÁRIA do banco em cada schema — faltando, NÃO sobe
    logger.info(`Opção de apuração IBS/CBS (migration 077): ${await assertIbscbsAssessmentChecks()}`)
    // D-IB138 (IBS.E9.P5): as guardas do IBS/CBS do Simples (mês, faixa do percentual, atividade 01-04 — migration 084) existem em cada schema
    logger.info(`IBS/CBS do Simples no DAS (migration 084): ${await assertIbscbsSimplesChecks()}`)
    // IBS.E9.P4: as guardas do IBS/CBS do regime regular (tributo U/M/C, faixas, efetiva <= nominal — migration 085) existem em cada schema
    logger.info(`IBS/CBS do regime regular (migration 085): ${await assertIbscbsRegularChecks(pool)}`)
    // D-PR80 (PROD.E11.P1): o domínio do tipo do produto (P, M, C, S — migration 087) tem a guarda BINÁRIA do banco em cada schema
    logger.info(`Tipo do produto (migration 087): ${await assertProductKindChecks(pool)}`)
    // NFE.E1.P6 (D-NE300/D-NE301): os domínios da tabela de controle de sequência de notas (migration 088) têm as guardas do banco em cada schema
    logger.info(`Controle de sequência de notas (migration 088): ${await assertInvoiceSequenceControlChecks(pool)}`)
    // D-CJ4 + D-CJ36 (CNPJ.E4.P2): a chave do "manter a nota" com tamanho e forma binária (migration 089) em cada schema — o NOME é o da
    // 067, por isso a conferência é do corpo
    logger.info(`Chave do "manter a nota" (migration 089): ${await assertCancelWaiverAccessKeyChecks(pool)}`)
    // IBS.E10.P2: o registro da reforma tributária (migration 090) tem as guardas do banco (código, tributo U/M/C binário, percentual
    // acima de 0 e até 100) com o NOME e o CORPO da migration em cada schema
    logger.info(`Registro da reforma (migration 090): ${await assertTaxesIbscbsChecks(pool)}`)
    // IBS.E9.P4 (A-IB143f): AVISA — sem derrubar, o dado é do Valdo — quando falta alíquota vigente hoje ou a CBS some nos próximos 45 dias
    for (const alert of ibscbsRateAlerts(await loadIbscbsAliqTable(), todayIn(DEFAULT_TIME_ZONE))) {
      logger.warn(`[IBS.E9.P4] alíquotas do IBS/CBS (tabela central de alíquotas): ${alert}`)
    }
    // Costura A1 (D-AU3): as views POR SCHEMA do veredito (migration 075) — faltando num cliente, o setes-api NÃO sobe
    logger.info(`Veredito de acesso (075 por schema): ${await assertAccessSchemaViews()}`)
    // D-PV9: os pares (interface, privilégio) que o código consome conferidos contra o catálogo — faltando = ALARME, sobe assim mesmo
    logger.info(`Catálogo de privilégios: ${await assertPrivilegeCatalog()}`)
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
