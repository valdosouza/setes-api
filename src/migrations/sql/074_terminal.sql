-- =====================================================================
-- 074 — Registro de TERMINAIS do estabelecimento (frente tb_terminal, onda 0 — Infra-IA/prompts/prompt_frente_terminal.md §9,
-- Rodada 1 do Valdo, 2026-10-20): D-TM8 (do ESTABELECIMENTO, numeração por estabelecimento) · D-TM9 (kind L/P) · D-TM10 (UM
-- terminal L ativo por grupo — UNIQUE por coluna gerada; grupo HOJE = institution) · D-TM11 (pareamento por uuid — tb_terminal_holder
-- escrito SÓ pelo setes-sync) · D-TM16 (o 0 é CONSTANTE sem linha) · D-TM22 (DROP tb_devices com motivo) · A-TM2 (descrição única
-- entre as vivas) · A-TM4 (id MAX+1 contando excluídos). Parecer do guardião (setes-conceito) e revisar-ddl: §10 do prompt.
-- Escopo: setes. Schema do CLIENTE, tabela do ESTABELECIMENTO (PADROES §12). Provada em schema descartável:
-- scripts/prove-074-terminal.ts. Espelho no repo sql: 03_schema_cliente_ddl.sql.
-- =====================================================================

-- Conceito (guardião, §3): terminal = ESPAÇO DE NUMERAÇÃO do movimento de um estabelecimento. 0 = web (constante, sem linha);
-- id >= 1 = cada INSTALAÇÃO que sincroniza (servidor local do desktop = L, PDV = P). Nada se apaga (PADROES §3.1): MAX+1 sobre
-- TODAS as linhas nunca reaproveita número. A PK (tb_institution_id, id) é o prefixo do MAX (regra 5 do §9) — por isso a ordem
-- difere do costume (id, institution). Sem FK das 55 tabelas de movimento para cá (D-TM6): a conferência é na PORTA (setes-sync).
CREATE TABLE IF NOT EXISTS `tb_terminal` (
  `tb_institution_id` int(11)      NOT NULL,
  `id`                int(11)      NOT NULL,
  `description`       varchar(50)  NOT NULL,
  -- L = servidor local do desktop (escreve os cadastros quando a origem da institution é L) · P = PDV (só movimento)
  `kind`              char(1)      NOT NULL,
  `active`            char(1)      NOT NULL DEFAULT 'S',
  `created_at`        datetime     DEFAULT NULL,
  `updated_at`        datetime     DEFAULT NULL,
  `deleted`           char(1)      NOT NULL DEFAULT 'N',
  -- Marcadores GERADOS (molde da 071 — `live_marker`; MariaDB ≥ 10.2: coluna PERSISTENT indexada, NULL não conflita em UNIQUE;
  -- parecer do guardião 2026-10-21: o escopo vai CRU no índice, a coluna gerada só marca):
  --   live_marker       = 1 nas VIVAS → A-TM2: descrição ÚNICA entre as vivas do estabelecimento (a lista do instalador não pode
  --                       ter dois "Caixa 1"); a excluída libera o nome. Colação da tabela (_ci): "caixa 1" = "Caixa 1".
  --   live_local_server = 1 no servidor local ATIVO e vivo → D-TM10: "no máximo UM terminal L ativo por grupo" = UNIQUE por
  --                       construção (PADROES §9 regra 10 — INSERT puro, a colisão recusa alto → 409 TERMINAL_KIND_NOT_ALLOWED).
  --                       Grupo HOJE = institution (D-GE1: neutro enquanto o schema tem uma institution); o escopo do UNIQUE
  --                       na era do grupo é a Q-TM9 (§10 do prompt — rec. do guardião: por ESTABELECIMENTO, como está).
  --                       "ativo" (e não só vivo) é o literal da D-TM10; a leitura "vivo" do guardião é a Q-TM8.
  `live_marker`       tinyint AS (IF(`deleted` = 'N', 1, NULL)) PERSISTENT,
  `live_local_server` tinyint AS (IF(`kind` = 'L' AND `active` = 'S' AND `deleted` = 'N', 1, NULL)) PERSISTENT,
  PRIMARY KEY (`tb_institution_id`, `id`),
  UNIQUE KEY `uq_terminal_live_description` (`tb_institution_id`, `description`, `live_marker`),
  UNIQUE KEY `uq_terminal_local_server` (`tb_institution_id`, `live_local_server`),
  -- CHECK BINÁRIO de domínio (PADROES §11 regra 11), conferido no boot pelo NOME + sonda (assertTerminalSchema, @shared/terminal)
  CONSTRAINT `ck_terminal_id`      CHECK (`id` >= 1),
  CONSTRAINT `ck_terminal_kind`    CHECK (`kind` COLLATE utf8mb4_bin IN ('L', 'P')),
  CONSTRAINT `ck_terminal_active`  CHECK (`active` COLLATE utf8mb4_bin IN ('S', 'N')),
  CONSTRAINT `ck_terminal_deleted` CHECK (`deleted` COLLATE utf8mb4_bin IN ('S', 'N')),
  CONSTRAINT `fk_terminal_institution` FOREIGN KEY (`tb_institution_id`)
    REFERENCES `setes_central`.`tb_institution` (`id`) ON DELETE NO ACTION ON UPDATE NO ACTION
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- O VÍNCULO "esta base responde por este terminal" (D-TM11) — produtor PRÓPRIO: o setes-sync, no ato de parear; o setes-api
-- só LÊ (a tela mostra "pareado em <data>" / "livre"). O uuid nasce no bootstrap da base Firebird e vive DENTRO dela.
-- Uma base, um terminal, pela vida toda: PK (terminal → 1 base) + UNIQUE (base → 1 terminal). INSERT puro (regra 10): a colisão
-- é 409 no setes-sync (SYNC_TERMINAL_TAKEN / SYNC_BASE_ALREADY_BOUND — contrato do grupo do sync). Nenhuma rota escreve
-- deleted = 'S' (base clonada = terminal NOVO com uuid novo — D-TM15; a linha antiga fica como história).
-- ⚠️ Conhecimento negativo (guardião): `deleted` aqui é só o padrão da casa (§3) e é INÓCUO — PK e UNIQUE são sobre colunas
-- cruas, logo uma linha com deleted = 'S' CONTINUA ocupando o terminal e o uuid; "desparear por soft delete" não libera nada
-- (explodiria em 1062/409, nunca em silêncio). Não existe despareamento: clone pareado = uuid novo + terminal novo.
CREATE TABLE IF NOT EXISTS `tb_terminal_holder` (
  `tb_institution_id` int(11)   NOT NULL,
  `tb_terminal_id`    int(11)   NOT NULL,
  `holder_uuid`       char(36)  NOT NULL,
  `created_at`        datetime  DEFAULT NULL,
  `updated_at`        datetime  DEFAULT NULL,
  `deleted`           char(1)   NOT NULL DEFAULT 'N',
  PRIMARY KEY (`tb_institution_id`, `tb_terminal_id`),
  UNIQUE KEY `uq_terminal_holder_uuid` (`tb_institution_id`, `holder_uuid`),
  CONSTRAINT `ck_terminal_holder_terminal` CHECK (`tb_terminal_id` >= 1),
  CONSTRAINT `ck_terminal_holder_uuid`     CHECK (`holder_uuid` REGEXP '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'),
  CONSTRAINT `ck_terminal_holder_deleted`  CHECK (`deleted` COLLATE utf8mb4_bin IN ('S', 'N')),
  CONSTRAINT `fk_terminal_holder_terminal` FOREIGN KEY (`tb_institution_id`, `tb_terminal_id`)
    REFERENCES `tb_terminal` (`tb_institution_id`, `id`) ON DELETE NO ACTION ON UPDATE NO ACTION
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- D-TM13 (prepara): o MAX+1 do pedido da web passa a contar DENTRO do terminal 0 — índice cujo prefixo é o WHERE (regra 5;
-- tb_order só tem a PK (id, tb_institution_id, terminal)). A troca dos literais pela peça é a D-TM16 (depois dos merges).
-- Precedente 048: sintaxe MariaDB `ADD KEY IF NOT EXISTS`, idempotente.
ALTER TABLE `tb_order`
  ADD KEY IF NOT EXISTS `idx_order_terminal_counter` (`tb_institution_id`, `terminal`, `id`);

-- D-TM22 — DROP de `tb_devices` (baseline 001, SEM consumidor em código): o TESTE DO CONCEITO do guardião a desmontou em 4 peças
-- que já têm casa — identidade da instalação → uuid do terminal (tb_terminal_holder, D-TM11); série da nota → tb_nfe_series;
-- validade → licença (tb_institution.active); aplicativo offline = INSTALAÇÃO (terminal >= 1, D-TM16). PADROES §3.1: DDL de
-- tabela legada VAZIA não é "apagar dado" — por isso o DROP só acontece com a tabela VAZIA (dev: 0 linhas em setes_setes); com
-- linha, a migration FALHA ALTO e a decisão volta ao Valdo. Re-executável: tabela já ausente = nada a fazer.
SET @devices_exists := (SELECT COUNT(*) FROM information_schema.TABLES
                         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tb_devices');
SET @ddl := IF(@devices_exists = 1, 'SELECT COUNT(*) INTO @devices_rows FROM `tb_devices`', 'SELECT 0 INTO @devices_rows');
PREPARE stmt_count_devices FROM @ddl;
EXECUTE stmt_count_devices;
DEALLOCATE PREPARE stmt_count_devices;
SET @ddl := IF(@devices_rows = 0, 'DROP TABLE IF EXISTS `tb_devices`',
  'SELECT * FROM migration_074_recusada_tb_devices_com_linhas_decida_D_TM22');   -- identificador <= 64 (senão o erro vira 1059)
PREPARE stmt_drop_devices FROM @ddl;
EXECUTE stmt_drop_devices;
DEALLOCATE PREPARE stmt_drop_devices;
