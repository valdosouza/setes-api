-- Contas do setes-api no MySQL/MariaDB (setes-api:AUTH.E7.P2.T3; P-1, P-2, P-7, P-10; D-AU25/D-AU27; PADROES_BANCO §11 regra 5).
-- Moldes: setes-sync `ops/grants.sql` (ENT.E8.P1 — conta própria, GRANT por schema de cliente, seções `-- @@<nome>`) e auth-api
-- `ops/grants.sql` (a marca do central). Substitua as senhas (nunca versione a real). Idempotente; o arquivo só SOMA — privilégio tirado
-- daqui pede REVOKE à mão.
--
-- DUAS contas (P-1): a do APP, `setes_api` (nome FIXO — o gatilho de lista positiva da D-AU27 e o GRANT falam do mesmo nome, P-2), só DML;
-- e a de MIGRAÇÃO, `setes_migration` (`DB_MIGRATION_USER`), que roda o runner (o `CREATE SCHEMA` do onboarding e o GRANT do schema novo
-- à conta do app — `src/migrations/tenant-grant.ts`), a conferência dos gatilhos da F2a no boot e os scripts de banco. Sem a de migração
-- o setes-api NÃO sobe (nunca cai para `DB_USER` — `src/migrations/migration-pool.ts`).
--
-- O que a conta do app faz no banco é o SQL do `src` e só isso — cerca `src/__tests__/auth-e7-p2-grants-scan.test.ts` (o documento =
-- a varredura): por TABELA no central (`__CENTRAL__`, trocado pelo nome do central na aplicação — `setes_central`, ou a cópia
-- descartável `auth_api_adv*` da suíte ao vivo `auth-e7-p2-grants.live.test.ts`); por SCHEMA nos clientes. Nenhum DDL, nenhum DELETE no
-- central, nenhuma escrita no REGISTRO (`tb_interface`, `tb_privilege`, `tb_interface_has_privilege`) nem no VÍNCULO
-- (`tb_institution_has_user`) — são da auth-api (D-AU4, D-AU25). A leitura do registro inclui o ALARME do boot
-- (`src/shared/auth/assert-privilege-catalog.ts`).
--
-- Fora daqui (dado pelo DONO de cada banco, não por este arquivo): a leitura das views do `fiscal_api` (`src/shared/fiscal-voice`,
-- superfície `fiscal-api/reading` — o GRANT é do `ops/` da fiscal-api/nfe-api; no dev a `setes_api` já tem o da
-- `vw_invoice_number_voided`). O `information_schema` não pede GRANT (mostra o que a conta alcança); o corpo da `vw_user_access` de cada
-- schema pede SHOW VIEW (o boot o lê — `assertAccessSchemaViews`), por isso o SHOW VIEW do §por-schema.
--
-- Ordem na janela (A2): (1) esta conta e o §central (o GRANT de TABELA exige o objeto: as views `vw_user_link`/`vw_interface_catalog`
-- antes — etapa `additive` do aplicador da auth-api); (2) `scripts/grant-tenant-schemas.ts --vai` (o §por-schema em cada schema que já
-- existe); (3) o `.env` do setes-api passa `DB_USER` à `setes_api` e `DB_MIGRATION_USER` à `setes_migration`. O §ate-a-janela NÃO é
-- aplicado na janela: o `/auth/*` sai do setes-api nela (é da auth-api). Conferência antes de criar: nenhuma conta anônima (`''@...`) nem
-- `setes_api@localhost` — uma conexão por `localhost` cairia nelas antes do `@'%'` (molde auth-api §4).

-- @@conta
-- O ALTER USER vale também para a conta que JÁ existe (o `IF NOT EXISTS` a pularia com a senha que tiver): no MariaDB do dev a
-- `setes_api`@`%` existe SEM SENHA (conferido em 2026-12-14 — nasceu de um GRANT do `fiscal_api` a conta inexistente: o `sql_mode` do
-- servidor não tem `NO_AUTO_CREATE_USER`, e GRANT a conta inexistente a cria vazia; por isso o runner confere a conta antes do GRANT).
CREATE USER IF NOT EXISTS 'setes_api'@'%' IDENTIFIED BY '<SENHA_SETES_API>';
ALTER USER 'setes_api'@'%' IDENTIFIED BY '<SENHA_SETES_API>';

-- @@central
-- O cadastro da ENTIDADE e o ATOR (D-AU25/D-AU33: o ator nasce vivo, SEM senha e SEM vínculo; o e-mail do grupo LOGIN fica no cadastro).
-- O `tb_user` por TABELA: a coluna da senha ainda existe até a janela e o `/auth/*` a lê (§ate-a-janela); ninguém fora dele a cita.
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_entity` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_person` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_company` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_no_doc` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_mailing` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_entity_has_mailing` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_address` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_phone` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_social_media` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_user` TO 'setes_api'@'%';
-- (`tb_user_has_preference`: INSERT … ON DUPLICATE KEY UPDATE — o UPDATE vem daí)
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_user_has_preference` TO 'setes_api'@'%';
-- O ESTABELECIMENTO (o onboarding, a edição, as flags, o tema e a chave do sincronizador).
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_institution` TO 'setes_api'@'%';
-- (`tb_institution_theme`: INSERT … ON DUPLICATE KEY UPDATE — o UPDATE vem daí)
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_institution_theme` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_feature_flag` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_sync_api_key` TO 'setes_api'@'%';
-- Catálogos centrais que o setes-api ESCREVE (cadastros do Super e a carga do catálogo IBS/CBS — `src/shared/ibscbs-catalog/apply.ts`;
-- o INSERT no `tb_nbs` também é a conferência do CHECK no boot, D-IB26, desfeita por rollback).
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_bank` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_cfop` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_city` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_country` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_state` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_payment_types` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_service_list` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_brand` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_measure` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_package` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_nbs` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_tax_ibscbs` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_tax_ibscbs_classification` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_tax_ibscbs_classification_validity` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_tax_ibscbs_classification_applicability` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_ibscbs_place_indicator` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_ibscbs_place_indicator_applicability` TO 'setes_api'@'%';
-- Catálogos centrais SÓ LIDOS.
GRANT SELECT ON `__CENTRAL__`.`tb_ncm` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_service_national_code` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_ibscbs_rate` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_icms_nr` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_icms_sn` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_deter_base_tax_icms` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_deter_base_tax_icms_st` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_discharge_icms` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_ipi` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_pis` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_tax_cofins` TO 'setes_api'@'%';
-- ACESSO: o registro e o vínculo SÓ LIDOS (o alarme do boot, as telas de leitura — P-3 — e o motor de campos); a configuração da
-- interface é do setes-api (o par CONFIGURAR é derivado — mudança 1); as views do central da auth-api (sql/70 e a etapa `additive`).
GRANT SELECT ON `__CENTRAL__`.`tb_interface` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_privilege` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_interface_has_privilege` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_institution_has_user` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`tb_interface_has_field` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_interface_has_config` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`vw_user_link` TO 'setes_api'@'%';
GRANT SELECT ON `__CENTRAL__`.`vw_interface_catalog` TO 'setes_api'@'%';
-- O registro de falha (crashlytics): só grava.
GRANT INSERT ON `__CENTRAL__`.`tb_crashlytics` TO 'setes_api'@'%';

-- @@ate-a-janela
-- MARCADO (ficha §6 item 5): o que SÓ o `/auth/*` (`src/modules/auth/`) faz — o login, a trava, a troca e a recuperação de senha e o
-- ACEITE do convite (o UPDATE no vínculo, `acceptPendingInvites`; a cerca `auth-e7-p2-access-write-fence` o nomeia). O módulo sai do
-- setes-api NA JANELA (vai para a auth-api), então esta seção NÃO é aplicada na janela nem depois; ela existe para a varredura provar
-- que o documento cobre o `src` inteiro. Sai daqui junto com o módulo.
GRANT UPDATE ON `__CENTRAL__`.`tb_institution_has_user` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_user_login_failure` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_user_login_block_notice` TO 'setes_api'@'%';
GRANT SELECT, INSERT, UPDATE ON `__CENTRAL__`.`tb_user_password_reset` TO 'setes_api'@'%';
GRANT SELECT, INSERT ON `__CENTRAL__`.`tb_user_password_reset_notice` TO 'setes_api'@'%';

-- @@por-schema
-- Um bloco por schema de cliente: o ONBOARDING o dá logo depois do `CREATE SCHEMA` (e a reativação pela edição), pela conta de migração
-- (`runMigrationsForSchema(…, { grantApp: true })` — o texto sai de `tenantGrantStatement`, que a varredura confere igual a esta linha);
-- aos schemas que já existem, `scripts/grant-tenant-schemas.ts` (ensaio; `--vai` aplica). O boot NÃO dá GRANT. O nome sai com o `_`
-- escapado (`setes\_setes`): em GRANT de banco o `_` é curinga. Nenhum DDL (as migrations são da conta de migração). O escritor das
-- tabelas de acesso do schema (`tb_institution_has_interface`, `tb_user_has_privilege`) é recusado pelo gatilho por schema
-- (`091_access_write_freeze.sql`, mudança 6): o MariaDB 10.4 não tira uma tabela de dentro de um GRANT de banco.
GRANT SELECT, INSERT, UPDATE, DELETE, SHOW VIEW ON `__SCHEMA__`.* TO 'setes_api'@'%';

-- @@migracao
-- A conta de MIGRAÇÃO (DDL, gatilhos, o GRANT do schema novo — que exige GRANT OPTION e os privilégios que dá). Igual à `setes` de hoje
-- (ficha §11 item 1: criada no dev com o "vai" do Valdo, 2026-12-14). Não é aplicada pela suíte ao vivo nem pelo aplicador dos schemas.
CREATE USER IF NOT EXISTS 'setes_migration'@'%' IDENTIFIED BY '<SENHA_SETES_MIGRATION>';
GRANT ALL PRIVILEGES ON *.* TO 'setes_migration'@'%' WITH GRANT OPTION;
