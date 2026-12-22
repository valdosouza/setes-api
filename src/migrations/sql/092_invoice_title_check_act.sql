-- 092 — ATO da conferência dos títulos da NFS-e com os valores do fisco (passo setes-api:IBS.E9.P2; D-IB12, D-IB148, D-IB150,
-- D-IB151, D-IB153 — Vault, prompts/prompt_fase_ibs_cbs.md §15.7; ficha projetos/setes-api/SUBJECT/FATURAMENTO/
-- ficha-ibs-e9-p2-conferencia-titulos-nfse.md, suposições A-2 e A-5).
--
-- O veredito é CALCULADO na leitura (nunca gravado): esta tabela só guarda o ATO do usuário sobre um `diverge-maior` — a CIÊNCIA
-- (`acknowledged`) ou o TÍTULO COMPLEMENTAR (`complement`, a parcela nova do mesmo pedido). Um ato por TENTATIVA conferida: a
-- tentativa da NFS-e é numerada de forma contínua pela nota e atravessa as vidas (nfse-api 001), então uma tentativa nova reabre
-- a conferência por construção. Guarda os valores VISTOS no ato (o do fisco, o líquido do ERP, os complementos e a diferença),
-- porque a leitura muda depois dele. A nota é o pedido (`tb_invoice.id` = `tb_order_id`).
--
-- Só INSERT (A-5): o único escritor é `@shared/service-title-check`; a cerca `ibs-e9-p2-act-fence.test.ts` recusa UPDATE e DELETE
-- da tabela no código. O cancelamento da nota NÃO apaga o ato (histórico da tentativa).
-- Domínio fechado por CHECK BINÁRIO (PADROES §11). Sem FK (registro histórico, como a 083 a 085).
-- Re-executável (CREATE TABLE IF NOT EXISTS). Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no MESMO passo.
CREATE TABLE IF NOT EXISTS `tb_invoice_title_check_act` (
  `tb_institution_id` INT(11) NOT NULL,
  `tb_invoice_id`     INT(11) NOT NULL COMMENT 'A nota (= tb_order_id do pedido)',
  `terminal`          INT(11) NOT NULL DEFAULT 0,
  `attempt`           INT(11) NOT NULL COMMENT 'Tentativa conferida da NFS-e (contínua pela nota, atravessa as vidas)',
  `life_event`        INT(11) NOT NULL COMMENT 'Evento E que abriu a vida da tentativa',
  `act_kind`          VARCHAR(12) NOT NULL COMMENT 'acknowledged = ciência · complement = título complementar',
  `total_invoice_value` DECIMAL(17,2) NOT NULL COMMENT 'vTotNF que o fisco devolveu, visto no ato',
  `ibs_total_value`   DECIMAL(17,2) NOT NULL COMMENT 'vIBSTot visto no ato',
  `cbs_value`         DECIMAL(17,2) NOT NULL COMMENT 'vCBS visto no ato',
  `erp_net_value`     DECIMAL(17,2) NOT NULL COMMENT 'Líquido que o ERP calculou para a DPS (D-IB153), visto no ato',
  `complements_value` DECIMAL(17,2) NOT NULL COMMENT 'Complementos já gerados antes do ato (D-IB150)',
  `difference_value`  DECIMAL(17,2) NOT NULL COMMENT 'vTotNF − (líquido + complementos), maior que 0,01 (só diverge-maior tem ato)',
  `complement_parcel` INT(11) DEFAULT NULL COMMENT 'Parcela gerada pelo complemento (NULL na ciência)',
  `tb_user_id`        INT(11) NOT NULL COMMENT 'Quem fez o ato',
  `created_at`        DATETIME DEFAULT NULL,
  `updated_at`        DATETIME DEFAULT NULL,
  `deleted`           CHAR(1) NOT NULL DEFAULT 'N',
  PRIMARY KEY (`tb_institution_id`, `tb_invoice_id`, `terminal`, `attempt`),
  CONSTRAINT `ck_invoice_title_check_act_kind`
    CHECK (`act_kind` COLLATE utf8mb4_bin IN ('acknowledged', 'complement')),
  CONSTRAINT `ck_invoice_title_check_act_parcel`
    CHECK ((`act_kind` COLLATE utf8mb4_bin = 'complement') = (`complement_parcel` IS NOT NULL)),
  CONSTRAINT `ck_invoice_title_check_act_difference`
    CHECK (`difference_value` > 0.01)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
