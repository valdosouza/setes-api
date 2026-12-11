-- 089 — A chave de acesso do "manter a nota" (`tb_invoice_cancel_waiver.access_key`, migration 067) passa a ser conferida em BINÁRIO e
-- pelo TAMANHO: só 44 ou 50 letras MAIÚSCULAS ou números.
-- Passo setes-api:CNPJ.E4.P2. Decisões: D-CJ4 (Vault/prompts/prompt_frente_cnpj_alfanumerico.md §6.1 — "o CHECK da 067 ganha
-- `COLLATE utf8mb4_bin`"; PADROES_BANCO §11 regra 11) e D-CJ36 (§14, Valdo 2026-12-11, "(b) Com o tamanho" — PADROES §11 regra 16:
-- código em VARCHAR = comprimento + forma binária). Ficha no Vault:
-- projetos/setes-api/SUBJECT/CNPJ_ALFANUMERICO/ficha-cnpj-e4-p2-check-forma-cnpj.md.
--
-- Antes: `CHECK (access_key REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$')` numa coluna utf8mb4_unicode_ci — nessa colação o REGEXP aceita
-- minúscula, e o `$` do REGEXP (PCRE) casa antes de uma quebra de linha final: a chave de 44 posições seguida de `\n` (45 caracteres, cabe
-- no VARCHAR(50)) também passava (provado no MariaDB 10.4 em 2026-12-11). Depois: o COLLATE binário recusa a minúscula e o tamanho 44 ou 50
-- recusa a quebra no fim. O NOME do CHECK é o da 067 — por isso o boot confere o CORPO, não só o nome
-- (`assertCancelWaiverAccessKeyChecks`, server.ts).
--
-- Sonda ANTES do DDL (passo 0, molde da 087): o ADD CONSTRAINT valida as linhas que existem e pararia no meio com uma mensagem genérica;
-- a sonda para antes, pelo NOME da causa (erro 4025, `ck_089_access_key_in_form`), com nada mudado. Medido no dev em 2026-12-11 (só
-- leitura): a tabela está VAZIA nos 5 schemas vivos. Uma linha fora da forma é dado a corrigir pelo Valdo antes do boot — a migration não
-- troca nada.
--
-- Re-executável (processo morto entre o ALTER e o registro em `_migrations`): `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT` num ALTER só
-- (MariaDB, PADROES §11 regra 11 (c); molde da 087). Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no MESMO passo.
-- Provada em schemas descartáveis: scripts/prove-cnpj-e4-p2-checks.ts.

-- 0. Sonda: nada muda se ela parar (tabela temporária da sessão do executor, que usa uma conexão só por schema)
DROP TEMPORARY TABLE IF EXISTS `tmp_089_probe`;
CREATE TEMPORARY TABLE `tmp_089_probe` (
  `out_of_form` INT NOT NULL,
  CONSTRAINT `ck_089_access_key_in_form` CHECK (`out_of_form` = 0)
);
INSERT INTO `tmp_089_probe` (`out_of_form`)
SELECT COUNT(*) FROM `tb_invoice_cancel_waiver`
 WHERE NOT (CHAR_LENGTH(`access_key`) IN (44, 50) AND `access_key` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$');
DROP TEMPORARY TABLE `tmp_089_probe`;

-- 1. O CHECK com o tamanho e a forma binária, no mesmo nome da 067
ALTER TABLE `tb_invoice_cancel_waiver`
  DROP CONSTRAINT IF EXISTS `ck_invoice_cancel_waiver_access_key`,
  ADD CONSTRAINT `ck_invoice_cancel_waiver_access_key`
    CHECK (CHAR_LENGTH(`access_key`) IN (44, 50) AND `access_key` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$');
