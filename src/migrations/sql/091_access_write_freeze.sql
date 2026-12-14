-- 091 — a escrita de ACESSO do schema de cliente sai do setes-api (setes-api:AUTH.E7.P2.T3; D-AU26, D-AU27; P-2 (a); PADROES §11 regra 15).
-- A LICENÇA (`tb_institution_has_interface`) e a CONCESSÃO (`tb_user_has_privilege`) passam a ser escritas só pela auth-api (procedures
-- do banco `auth_api`, chamadas pela conta de serviço `auth_api` — D-AU26) e pela conta de MIGRAÇÃO/seed (`setes_migration`). Gatilhos
-- BEFORE INSERT/UPDATE/DELETE de LISTA POSITIVA: quem não está na lista recebe SIGNAL 45000 (errno 1644) 'AUTH_A2_ACCESS_FROZEN' (o
-- REPLACE passa pelos dois). A conta é a do CLIENTE (`USER()`, parte antes do `@`, comparada em binário — dentro de uma procedure DEFINER o
-- `USER()` segue sendo quem chamou), não a do DEFINER. Texto GÊMEO dos gatilhos do central (`auth-api ops/access-freeze-central.sql`),
-- sem o ramo do sync: nos schemas de cliente o setes-sync não escreve licença nem concessão (D-AU28).
-- Os nomes são FIXOS em todo ambiente (P-2 (a): nada de DDL montado de ambiente; o boot confere o CORPO — `access-freeze-triggers.ts`,
-- pela conta de migração, P-7). O gatilho protege contra o CÓDIGO, não contra o dono do banco: TRUNCATE pula gatilho e pede DROP, e quem
-- tem ALL faz DROP TRIGGER — a conta do app não tem nenhum dos dois (`ops/grants.sql` §por-schema); o boot acusa gatilho que sumiu.
-- Forma do runner: `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER` (re-executável), `BEGIN`/`END;` em linhas próprias, sem DELIMITER.

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_institution_has_interface_bi`;
CREATE TRIGGER `tg_auth_a2_tb_institution_has_interface_bi` BEFORE INSERT ON `tb_institution_has_interface`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_institution_has_interface_bu`;
CREATE TRIGGER `tg_auth_a2_tb_institution_has_interface_bu` BEFORE UPDATE ON `tb_institution_has_interface`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_institution_has_interface_bd`;
CREATE TRIGGER `tg_auth_a2_tb_institution_has_interface_bd` BEFORE DELETE ON `tb_institution_has_interface`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_user_has_privilege_bi`;
CREATE TRIGGER `tg_auth_a2_tb_user_has_privilege_bi` BEFORE INSERT ON `tb_user_has_privilege`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_user_has_privilege_bu`;
CREATE TRIGGER `tg_auth_a2_tb_user_has_privilege_bu` BEFORE UPDATE ON `tb_user_has_privilege`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;

DROP TRIGGER IF EXISTS `tg_auth_a2_tb_user_has_privilege_bd`;
CREATE TRIGGER `tg_auth_a2_tb_user_has_privilege_bd` BEFORE DELETE ON `tb_user_has_privilege`
FOR EACH ROW
BEGIN
  IF CAST(SUBSTRING_INDEX(USER(), '@', 1) AS BINARY) NOT IN ('auth_api', 'setes_migration') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'AUTH_A2_ACCESS_FROZEN';
  END IF;
END;
