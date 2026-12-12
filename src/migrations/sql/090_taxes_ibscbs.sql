-- 090 — Registro da reforma tributária do ESTABELECIMENTO (`tb_taxes_ibscbs`) e o elo da regra de mercadoria
-- (passo setes-api:IBS.E10.P2). Decisões do Valdo na frente "item sem classificação de IBS/CBS" (Vault,
-- projetos/setes-api/SUBJECT/FATURAMENTO/frente-item-sem-classificacao-ibscbs.md §2): 2.1 (a reforma é um registro à parte que uma
-- ou muitas regras apontam, como no ERP Desktop; revê a D-IB4 no ponto "peça 1:1, sem tb_taxes"), 2.3 (o nome `tb_taxes_ibscbs`),
-- 2.4 (o registro guarda o percentual de diferimento por tributo; o faturamento segue recusando CST com diferimento, D-IB144) e
-- 2.5 (registro com regra ligada não é excluído pela API). Ficha: projetos/setes-api/SUBJECT/FATURAMENTO/
-- ficha-ibs-e10-p2-registro-da-reforma.md (suposições A-CLS2, A-CLS4, A-CLS5 e A-CLS10).
--
-- O que faz: (1) o registro, tabela do estabelecimento (PADROES §12 regra 1), PK (id, institution), classificação com FK ao catálogo
-- central; (2) a filha do diferimento, uma linha por tributo (U = IBS da UF, M = IBS do município, C = CBS), acima de 0 e até 100 —
-- linha ausente = sem diferimento, o zero nunca é gravado; (3) a coluna `tb_taxes_id` da regra (que nunca teve tabela) vira o elo
-- `tb_taxes_ibscbs_id`, com FK composta pela institution (a FK garante o mesmo estabelecimento); (4) um registro por estabelecimento
-- e código das peças vivas `tb_tax_rule_ibscbs` de regras vivas; (5) essas regras apontam para ele. A peça segue como está até o
-- IBS.E10.P5, e o faturamento segue lendo a peça até o IBS.E10.P3.
--
-- Sondas ANTES de qualquer DDL (passo 0): a referência central existe, e nenhuma regra tem `tb_taxes_id` preenchido (o valor seria
-- órfão: não há tabela). Parada = erro 4025 com o NOME da causa, nada mudado. DDL não é transacional: se a conferência final
-- (passo 6) parar, as tabelas e a troca de nome já ficaram; corrigida a causa, a reexecução completa.
--
-- Re-executável (processo morto entre um comando e o registro em `_migrations`): tabelas por IF NOT EXISTS; a sonda só lê a coluna
-- velha se ela ainda existir (SQL montado por PREPARE a partir do information_schema); troca de nome por CHANGE COLUMN IF EXISTS;
-- índice e FK por IF NOT EXISTS (formas do MariaDB, PADROES §11 regra 11 (c)); registro só para o código que o estabelecimento ainda
-- não tem; elo só na regra sem elo. A migração copia o código da peça como está: a existência vem da FK, a vigência não é reconferida
-- (A-CLS10; é conferida nas escritas da API, D-IB136). Nada é apagado.
--
-- PRÉ-REQUISITO: sql/61_ibscbs_reference_ddl.sql aplicado em setes_central. Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no
-- MESMO passo.

-- 0. Sondas: a referência central existe (falta = erro 1146 com o NOME da tabela, nunca errno 150)
SELECT 1 FROM `setes_central`.`tb_tax_ibscbs_classification` LIMIT 0;
SELECT 1 FROM `setes_central`.`tb_tax_ibscbs_classification_validity` LIMIT 0;

--    e nenhuma regra com o elo velho preenchido (tabela temporária da sessão do executor, que usa uma conexão só por schema)
DROP TEMPORARY TABLE IF EXISTS `tmp_090_probe`;
CREATE TEMPORARY TABLE `tmp_090_probe` (
  `filled_old_links`  INT NOT NULL,
  CONSTRAINT `ck_090_old_link_empty` CHECK (`filled_old_links` = 0)
);
SET @sql_090 := IF(
  (SELECT COUNT(*) FROM `information_schema`.`COLUMNS`
    WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'tb_tax_rule' AND `COLUMN_NAME` = 'tb_taxes_id') > 0,
  'INSERT INTO `tmp_090_probe` (`filled_old_links`) SELECT COUNT(*) FROM `tb_tax_rule` WHERE `tb_taxes_id` IS NOT NULL',
  'INSERT INTO `tmp_090_probe` (`filled_old_links`) VALUES (0)');
PREPARE stmt_090 FROM @sql_090;
EXECUTE stmt_090;
DEALLOCATE PREPARE stmt_090;
DROP TEMPORARY TABLE `tmp_090_probe`;

-- 1. O registro da reforma (tabela do estabelecimento). Id MAX+1 por institution pela aplicação (PADROES §4): o índice
--    (institution, id) serve ao `MAX(id) … WHERE tb_institution_id = ?` (PADROES §9). FK física ao CÓDIGO, como a 083; a vigência
--    é conferida pela peça @shared/ibscbs-classification nas escritas da API.
CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs` (
  `id`                   INT(11) NOT NULL,
  `tb_institution_id`    INT(11) NOT NULL,
  `description`          VARCHAR(100) NOT NULL,
  `classification_code`  CHAR(6) NOT NULL COMMENT 'cClassTrib (CST derivado = prefixo)',
  `created_at`           DATETIME DEFAULT NULL,
  `updated_at`           DATETIME DEFAULT NULL,
  `deleted`              CHAR(1) NOT NULL DEFAULT 'N',
  PRIMARY KEY (`id`, `tb_institution_id`),
  KEY `idx_taxes_ibscbs_institution` (`tb_institution_id`, `id`),
  KEY `idx_taxes_ibscbs_classification` (`classification_code`),
  CONSTRAINT `fk_taxes_ibscbs_classification` FOREIGN KEY (`classification_code`)
    REFERENCES `setes_central`.`tb_tax_ibscbs_classification` (`code`),
  CONSTRAINT `ck_taxes_ibscbs_code` CHECK (`classification_code` REGEXP '^[0-9]{6}$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Registro da reforma tributaria (IBS/CBS) do estabelecimento, que as regras de tributacao apontam (nao e o catalogo de CST setes_central.tb_tax_ibscbs)';

-- 2. O diferimento do registro, por tributo (A-CLS4). Linha ausente = sem diferimento; o zero nunca é gravado.
CREATE TABLE IF NOT EXISTS `tb_taxes_ibscbs_deferral` (
  `id`                 INT(11) NOT NULL COMMENT 'tb_taxes_ibscbs.id',
  `tb_institution_id`  INT(11) NOT NULL,
  `tax`                CHAR(1) NOT NULL COMMENT 'U = IBS da UF, M = IBS do municipio, C = CBS',
  `rate`               DECIMAL(7,4) NOT NULL COMMENT 'pDif: percentual de diferimento (acima de 0 e ate 100)',
  `created_at`         DATETIME DEFAULT NULL,
  `updated_at`         DATETIME DEFAULT NULL,
  `deleted`            CHAR(1) NOT NULL DEFAULT 'N',
  PRIMARY KEY (`id`, `tb_institution_id`, `tax`),
  CONSTRAINT `fk_taxes_ibscbs_deferral_parent` FOREIGN KEY (`id`, `tb_institution_id`)
    REFERENCES `tb_taxes_ibscbs` (`id`, `tb_institution_id`),
  CONSTRAINT `ck_taxes_ibscbs_deferral_tax` CHECK (`tax` COLLATE utf8mb4_bin IN ('U', 'M', 'C')),
  CONSTRAINT `ck_taxes_ibscbs_deferral_rate` CHECK (`rate` > 0 AND `rate` <= 100)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Diferimento do registro da reforma tributaria do estabelecimento, por tributo (linha ausente = sem diferimento)';

-- 3. O elo da regra: a coluna `tb_taxes_id` (025, sem tabela e sem FK) vira `tb_taxes_ibscbs_id` (PADROES §1), anulável
--    (NULL = regra sem registro), com FK composta pela institution (A-CLS2)
ALTER TABLE `tb_tax_rule`
  CHANGE COLUMN IF EXISTS `tb_taxes_id` `tb_taxes_ibscbs_id` INT(11) DEFAULT NULL
    COMMENT 'tb_taxes_ibscbs.id: registro da reforma do mesmo estabelecimento (NULL = sem registro)';
ALTER TABLE `tb_tax_rule`
  ADD INDEX IF NOT EXISTS `idx_tax_rule_taxes_ibscbs` (`tb_taxes_ibscbs_id`, `tb_institution_id`);
ALTER TABLE `tb_tax_rule`
  ADD CONSTRAINT `fk_tax_rule_taxes_ibscbs` FOREIGN KEY IF NOT EXISTS (`tb_taxes_ibscbs_id`, `tb_institution_id`)
    REFERENCES `tb_taxes_ibscbs` (`id`, `tb_institution_id`);

-- 4. Um registro por (estabelecimento, código) das peças vivas de regras vivas que o estabelecimento ainda não tem com o mesmo
--    código; id MAX+1 por estabelecimento, em ordem de código. Descrição (A-CLS5): o nome oficial do cClassTrib da linha de maior
--    `valid_from` não excluída e presente (o filtro da findClassificationAt), cortado em 100 caracteres; sem linha, o próprio código.
--    Nenhuma filha de diferimento: a peça não tinha.
INSERT INTO `tb_taxes_ibscbs` (`id`, `tb_institution_id`, `description`, `classification_code`, `created_at`, `updated_at`, `deleted`)
SELECT
  COALESCE((SELECT MAX(t.`id`) FROM `tb_taxes_ibscbs` t WHERE t.`tb_institution_id` = n.`tb_institution_id`), 0)
    + ROW_NUMBER() OVER (PARTITION BY n.`tb_institution_id` ORDER BY n.`classification_code`),
  n.`tb_institution_id`,
  COALESCE((SELECT LEFT(v.`name`, 100) FROM `setes_central`.`tb_tax_ibscbs_classification_validity` v
             WHERE v.`code` = n.`classification_code` AND v.`deleted` = 'N' AND v.`absent_since_version` IS NULL
             ORDER BY v.`valid_from` DESC
             LIMIT 1), n.`classification_code`),
  n.`classification_code`, NOW(), NOW(), 'N'
FROM (
  SELECT DISTINCT r.`tb_institution_id`, p.`classification_code`
    FROM `tb_tax_rule` r
    JOIN `tb_tax_rule_ibscbs` p
      ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N'
   WHERE r.`deleted` = 'N'
     AND NOT EXISTS (SELECT 1 FROM `tb_taxes_ibscbs` e
                      WHERE e.`tb_institution_id` = r.`tb_institution_id`
                        AND e.`classification_code` = p.`classification_code` AND e.`deleted` = 'N')
) n;

-- 5. As regras vivas com peça viva e sem elo apontam para o registro vivo do mesmo estabelecimento e código (o menor id, se houver
--    mais de um)
UPDATE `tb_tax_rule` r
  JOIN `tb_tax_rule_ibscbs` p
    ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N'
   SET r.`tb_taxes_ibscbs_id` = (SELECT MIN(t.`id`) FROM `tb_taxes_ibscbs` t
                                  WHERE t.`tb_institution_id` = r.`tb_institution_id`
                                    AND t.`classification_code` = p.`classification_code` AND t.`deleted` = 'N')
 WHERE r.`deleted` = 'N' AND r.`tb_taxes_ibscbs_id` IS NULL;

-- 6. Conferência final, que falha alto (4025 com o NOME da causa): nenhuma regra viva com peça viva sem elo, nenhuma com elo para
--    registro de outro código ou excluído, nenhum registro com descrição vazia
DROP TEMPORARY TABLE IF EXISTS `tmp_090_check`;
CREATE TEMPORARY TABLE `tmp_090_check` (
  `rules_without_link`  INT NOT NULL,
  `rules_wrong_link`    INT NOT NULL,
  `empty_descriptions`  INT NOT NULL,
  CONSTRAINT `ck_090_every_rule_linked`   CHECK (`rules_without_link` = 0),
  CONSTRAINT `ck_090_link_same_code`      CHECK (`rules_wrong_link` = 0),
  CONSTRAINT `ck_090_description_filled`  CHECK (`empty_descriptions` = 0)
);
INSERT INTO `tmp_090_check` (`rules_without_link`, `rules_wrong_link`, `empty_descriptions`)
SELECT
  (SELECT COUNT(*) FROM `tb_tax_rule` r
     JOIN `tb_tax_rule_ibscbs` p
       ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N'
    WHERE r.`deleted` = 'N' AND r.`tb_taxes_ibscbs_id` IS NULL),
  (SELECT COUNT(*) FROM `tb_tax_rule` r
     JOIN `tb_tax_rule_ibscbs` p
       ON p.`id` = r.`id` AND p.`tb_institution_id` = r.`tb_institution_id` AND p.`deleted` = 'N'
     JOIN `tb_taxes_ibscbs` t
       ON t.`id` = r.`tb_taxes_ibscbs_id` AND t.`tb_institution_id` = r.`tb_institution_id`
    WHERE r.`deleted` = 'N' AND (t.`classification_code` <> p.`classification_code` OR t.`deleted` <> 'N')),
  (SELECT COUNT(*) FROM `tb_taxes_ibscbs` WHERE TRIM(`description`) = '');
DROP TEMPORARY TABLE `tmp_090_check`;
