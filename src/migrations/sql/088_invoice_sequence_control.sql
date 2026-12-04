-- 088 — Tabela de CONTROLE DE SEQUÊNCIA DE NOTAS (`tb_invoice_sequence_control`), no banco do cliente.
-- Passo setes-api:NFE.E1.P6 (PM-26, PM-36). Decisões: D-NE250, D-NE258 e D-NE259 (a tabela existe, mora no banco do cliente e é gravada
-- pelo ERP web, que COPIA do banco fiscal por leitura publicada), D-NE300 (Valdo, 2026-12-03: modelo da `TB_CTRL_NF` do ERP Desktop,
-- com este nome, e a inutilização na mesma tabela), D-NE301 (nenhuma linha sem o ok do fisco: não existe "pendente") e D-NE283 (o
-- número sai da chave de acesso). Ficha no Vault: projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e1-p6-controle-de-sequencia-de-notas.md.
--
-- Uma linha por NÚMERO: estabelecimento, modelo, série, ambiente e número são a chave (sem `id` próprio: exceção ao id MAX+1 do
-- PADROES_BANCO §4, com precedente em `tb_financial_bills` — com ela "a cópia repetida não duplica" vale por construção). Diferenças
-- para o Desktop: sai o `CD_EMISSOR` (na web o emissor é o estabelecimento), entram o ambiente (homologação e produção são sequências
-- separadas) e a vida da nota (`terminal` + `life_event`: o id da nota é reusado no refaturamento, a vida não).
--
-- Situação (letra): A autorizada · C cancelada · D denegada · I inutilizada. O I já está no domínio e só é gravado pelo NFE.E1.P8
-- (a linha inutilizada não tem nota nem chave). O único escritor é a peça `@shared/invoice-sequence-control` (`recordSequenceLine`).
--
-- Domínios FECHADOS = CHECK nomeado e BINÁRIO (PADROES_BANCO, D-IB26: sem o `COLLATE utf8mb4_bin` um 'a' minúsculo passaria pelo IN).
-- O boot confere cada CHECK pelo NOME em cada schema vivo (`assertInvoiceSequenceControlChecks`, server.ts). Tabela utf8mb4_unicode_ci
-- (não há JOIN por texto com o baseline).
--
-- Re-executável: um comando só, `CREATE TABLE IF NOT EXISTS` com os CHECK dentro (nasce inteira ou não nasce). Não toca dado nenhum.
-- Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no MESMO passo. Provada em schema descartável:
-- scripts/prove-088-invoice-sequence-control.ts.

CREATE TABLE IF NOT EXISTS `tb_invoice_sequence_control` (
  `tb_institution_id` INT(11) NOT NULL,
  `model`             CHAR(2) NOT NULL COMMENT 'Modelo do documento: 55 (NF-e) ou 65 (NFC-e). Hoje só o 55 é gravado',
  `serie`             SMALLINT UNSIGNED NOT NULL COMMENT 'Série, de 0 a 999',
  `environment`       CHAR(1) NOT NULL COMMENT 'H = homologação · P = produção (sequências separadas)',
  `number`            INT UNSIGNED NOT NULL COMMENT 'Número da nota (nNF), de 1 a 999999999',
  `situation`         CHAR(1) NOT NULL COMMENT 'A = autorizada · C = cancelada · D = denegada · I = inutilizada',
  `tb_invoice_id`     INT(11) DEFAULT NULL COMMENT 'A nota dona do número (NULL só na inutilizada)',
  `terminal`          INT(11) DEFAULT NULL COMMENT 'Terminal da nota',
  `life_event`        INT(11) DEFAULT NULL COMMENT 'Evento E que abriu a vida da nota a que o número pertence',
  `access_key`        CHAR(44) DEFAULT NULL COMMENT 'Chave de acesso do documento (NULL na inutilizada)',
  `dt_record`         DATETIME DEFAULT NULL COMMENT 'Instante (UTC) da voz do fisco que sustenta a situação gravada',
  `note`              VARCHAR(100) DEFAULT NULL,
  `created_at`        DATETIME DEFAULT NULL,
  `updated_at`        DATETIME DEFAULT NULL,
  `deleted`           CHAR(1) NOT NULL DEFAULT 'N',
  PRIMARY KEY (`tb_institution_id`, `model`, `serie`, `environment`, `number`),
  KEY `idx_invoice_sequence_control_invoice` (`tb_institution_id`, `tb_invoice_id`, `terminal`),
  CONSTRAINT `ck_invoice_sequence_control_model` CHECK (`model` COLLATE utf8mb4_bin IN ('55', '65')),
  CONSTRAINT `ck_invoice_sequence_control_serie` CHECK (`serie` BETWEEN 0 AND 999),
  CONSTRAINT `ck_invoice_sequence_control_environment` CHECK (`environment` COLLATE utf8mb4_bin IN ('H', 'P')),
  CONSTRAINT `ck_invoice_sequence_control_number` CHECK (`number` BETWEEN 1 AND 999999999),
  CONSTRAINT `ck_invoice_sequence_control_situation` CHECK (`situation` COLLATE utf8mb4_bin IN ('A', 'C', 'D', 'I')),
  CONSTRAINT `ck_invoice_sequence_control_void_invoice` CHECK ((`situation` COLLATE utf8mb4_bin = 'I') = (`tb_invoice_id` IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
