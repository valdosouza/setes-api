-- 086 — Regra de tributação com a institution na CHAVE (PM-30; passo setes-api:GRUPO.E7.P2). Decisão do Valdo, 2026-11-28:
-- "tb_tax_rule deve ter tb_institution_id para acomodar matriz e filiais". A regra tributária é tabela do ESTABELECIMENTO
-- (PADROES_BANCO §12 regra 1): o `tb_institution_id` da linha é a institution que operou. Desenho no Vault:
-- projetos/setes-api/SUBJECT/FATURAMENTO/desenho-grupo-e7-regra-tributacao-chave-composta.md §3.
--
-- Antes: `tb_tax_rule` tinha a coluna `tb_institution_id NOT NULL`, mas a PK era só `id` (025), e as 6 peças (5 da 025 mais
-- `tb_tax_rule_ibscbs`, da 083) apontavam para `tb_tax_rule(id)`. Com matriz e filial no mesmo schema, o `id` vindo do ERP Desktop
-- (TRB_CODIGO de cada Firebird, D-SY7) se repete e uma regra sobrescreveria a outra. Depois: PK (`id`, `tb_institution_id`) na regra
-- e nas peças (PIS/COFINS: + `kind`), e FK composta das peças para a regra, com o MESMO nome da antiga.
--
-- Preenchimento das peças: hoje o `id` da regra é único no schema (PK só `id`), então cada peça casa com UMA regra e recebe a
-- institution dela — sem decisão e sem perda. Peça sem regra (impossível com a FK da 025, mas possível com a checagem de FK desligada)
-- fica sem institution e a trava `CHECK` provisória PARA a migration (erro 4025) ANTES do MODIFY: o servidor do dev roda sem modo
-- estrito (MariaDB 10.4) e converteria o NULL em 0 calado (molde da 076). Nada é apagado: a peça órfã é erro explícito.
--
-- Re-executável (processo morto entre um ALTER e o registro em `_migrations`): coluna por IF NOT EXISTS, preenchimento só do que está
-- vazio ou 0, a trava de uma tentativa anterior sai antes de entrar de novo, as 6 FK saem por IF EXISTS ANTES de qualquer troca de PK
-- (a PK composta da regra não sai enquanto uma FK a usa) e voltam por IF NOT EXISTS. `ADD/DROP CONSTRAINT IF [NOT] EXISTS` e
-- `DROP FOREIGN KEY IF EXISTS` são do MariaDB (PADROES §11 regra 11 (c)).
-- Espelho no canônico (`sql/03_schema_cliente_ddl.sql`, as 7 tabelas) no MESMO passo.

-- 1. A coluna nas 6 peças (anulável até o preenchimento)
ALTER TABLE `tb_tax_rule_icms`       ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;
ALTER TABLE `tb_tax_rule_icms_st`    ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;
ALTER TABLE `tb_tax_rule_ipi`        ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;
ALTER TABLE `tb_tax_rule_pis_cofins` ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;
ALTER TABLE `tb_tax_rule_ii`         ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;
ALTER TABLE `tb_tax_rule_ibscbs`     ADD COLUMN IF NOT EXISTS `tb_institution_id` INT(11) NULL AFTER `id`;

-- 2. Preenchimento pela regra (só o que está vazio; recolhe o 0 de uma execução anterior sem modo estrito)
UPDATE `tb_tax_rule_icms` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;
UPDATE `tb_tax_rule_icms_st` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;
UPDATE `tb_tax_rule_ipi` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;
UPDATE `tb_tax_rule_pis_cofins` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;
UPDATE `tb_tax_rule_ii` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;
UPDATE `tb_tax_rule_ibscbs` x JOIN `tb_tax_rule` r ON r.`id` = x.`id`
   SET x.`tb_institution_id` = r.`tb_institution_id`
 WHERE x.`tb_institution_id` IS NULL OR x.`tb_institution_id` = 0;

-- 3. Trava provisória: peça sem institution (órfã) para aqui, com o nome da trava no erro (4025)
ALTER TABLE `tb_tax_rule_icms`       DROP CONSTRAINT IF EXISTS `ck_txr_icms_institution_filled`;
ALTER TABLE `tb_tax_rule_icms_st`    DROP CONSTRAINT IF EXISTS `ck_txr_st_institution_filled`;
ALTER TABLE `tb_tax_rule_ipi`        DROP CONSTRAINT IF EXISTS `ck_txr_ipi_institution_filled`;
ALTER TABLE `tb_tax_rule_pis_cofins` DROP CONSTRAINT IF EXISTS `ck_txr_piscofins_institution_filled`;
ALTER TABLE `tb_tax_rule_ii`         DROP CONSTRAINT IF EXISTS `ck_txr_ii_institution_filled`;
ALTER TABLE `tb_tax_rule_ibscbs`     DROP CONSTRAINT IF EXISTS `ck_txr_ibscbs_institution_filled`;
ALTER TABLE `tb_tax_rule_icms`
  ADD CONSTRAINT `ck_txr_icms_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);
ALTER TABLE `tb_tax_rule_icms_st`
  ADD CONSTRAINT `ck_txr_st_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);
ALTER TABLE `tb_tax_rule_ipi`
  ADD CONSTRAINT `ck_txr_ipi_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);
ALTER TABLE `tb_tax_rule_pis_cofins`
  ADD CONSTRAINT `ck_txr_piscofins_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);
ALTER TABLE `tb_tax_rule_ii`
  ADD CONSTRAINT `ck_txr_ii_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);
ALTER TABLE `tb_tax_rule_ibscbs`
  ADD CONSTRAINT `ck_txr_ibscbs_institution_filled` CHECK (`tb_institution_id` IS NOT NULL AND `tb_institution_id` <> 0);

-- 4. As 6 FK das peças para a regra saem (a antiga, só `id`, ou a composta de uma execução anterior — o nome é o mesmo)
ALTER TABLE `tb_tax_rule_icms`       DROP FOREIGN KEY IF EXISTS `fk_txr_icms_rule`;
ALTER TABLE `tb_tax_rule_icms_st`    DROP FOREIGN KEY IF EXISTS `fk_txr_st_rule`;
ALTER TABLE `tb_tax_rule_ipi`        DROP FOREIGN KEY IF EXISTS `fk_txr_ipi_rule`;
ALTER TABLE `tb_tax_rule_pis_cofins` DROP FOREIGN KEY IF EXISTS `fk_txr_piscofins_rule`;
ALTER TABLE `tb_tax_rule_ii`         DROP FOREIGN KEY IF EXISTS `fk_txr_ii_rule`;
ALTER TABLE `tb_tax_rule_ibscbs`     DROP FOREIGN KEY IF EXISTS `fk_txr_ibscbs_rule`;

-- 5. A regra: PK (id, institution)
ALTER TABLE `tb_tax_rule`
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);

-- 6. As peças: a trava sai no MESMO ALTER do NOT NULL e da PK nova
ALTER TABLE `tb_tax_rule_icms`
  DROP CONSTRAINT `ck_txr_icms_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_icms_st`
  DROP CONSTRAINT `ck_txr_st_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_ipi`
  DROP CONSTRAINT `ck_txr_ipi_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_pis_cofins`
  DROP CONSTRAINT `ck_txr_piscofins_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`, `kind`);
ALTER TABLE `tb_tax_rule_ii`
  DROP CONSTRAINT `ck_txr_ii_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_ibscbs`
  DROP CONSTRAINT `ck_txr_ibscbs_institution_filled`,
  MODIFY COLUMN `tb_institution_id` INT(11) NOT NULL,
  DROP PRIMARY KEY,
  ADD PRIMARY KEY (`id`, `tb_institution_id`);

-- 7. FK composta das peças para a regra (mesmo nome da antiga)
ALTER TABLE `tb_tax_rule_icms`
  ADD CONSTRAINT `fk_txr_icms_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_icms_st`
  ADD CONSTRAINT `fk_txr_st_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_ipi`
  ADD CONSTRAINT `fk_txr_ipi_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_pis_cofins`
  ADD CONSTRAINT `fk_txr_piscofins_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_ii`
  ADD CONSTRAINT `fk_txr_ii_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule_ibscbs`
  ADD CONSTRAINT `fk_txr_ibscbs_rule` FOREIGN KEY IF NOT EXISTS (`id`, `tb_institution_id`)
    REFERENCES `tb_tax_rule` (`id`, `tb_institution_id`);
