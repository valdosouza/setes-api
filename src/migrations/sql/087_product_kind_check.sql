-- 087 — Domínio FECHADO do tipo do produto (`tb_product.kind`): P (acabado), M (matéria-prima), C (consumo) e S (serviço).
-- Passo setes-api:PROD.E11.P1 (PM-31). Decisões: ERP-DESKTOP-SINCRONIZADOR#8 (Valdo, 2026-11-29: o Consumo sobe como mercadoria e
-- continua C na web; revê a D2 da 019, que era P/M/S) e D-PR80 (Valdo, 2026-11-29, "Sim, neste passo": CHECK binário, regra "domínio
-- fechado = CHECK" do PADROES_BANCO, D-IB26). Ficha no Vault: projetos/setes-api/SUBJECT/PRODUTOS/ficha-prod-e11-p1-consumo-como-mercadoria.md.
--
-- Antes: a coluna aceitava qualquer letra (char(1) NOT NULL DEFAULT 'P', 019) e a web tinha duas definições de mercadoria — a lista
-- `kind IN ('P','M')` e o complemento `kind <> 'S'` —, que o C separava. Depois: o CHECK `ck_product_kind` recusa toda letra fora de
-- P/M/C/S, em qualquer escritor (a web e o setes-sync, que rodam sem modo estrito — PADROES §11 regra 11), e a lista de mercadoria da
-- peça `@shared/product-kind` (P, M, C) passa a ser o mesmo que `kind <> 'S'`, por construção. O boot confere o CHECK pelo NOME em cada
-- schema vivo (`assertProductKindChecks`, server.ts).
--
-- BINÁRIO: a tabela é utf8mb4_general_ci (baseline) — sem o `COLLATE utf8mb4_bin` um 'c' minúsculo passaria pelo IN.
--
-- Sonda ANTES do DDL (passo 0, molde da 086): o ADD CONSTRAINT valida as linhas que existem e pararia no meio com uma mensagem genérica;
-- a sonda para antes, pelo NOME da causa (erro 4025, `ck_087_product_kind_in_domain`), com nada mudado. Medido no dev em 2026-11-29 (só
-- leitura): nenhuma letra fora de P/M/S em nenhum schema. Uma linha fora do domínio é dado a corrigir pelo Valdo antes do boot — a
-- migration não troca letra nenhuma.
--
-- Re-executável (processo morto entre o ALTER e o registro em `_migrations`): `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT` num ALTER
-- só (MariaDB, PADROES §11 regra 11 (c); molde da 081). Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no MESMO passo.
-- Provada em schemas descartáveis: scripts/prove-087-product-kind-check.ts.

-- 0. Sonda: nada muda se ela parar (tabela temporária da sessão do executor, que usa uma conexão só por schema)
DROP TEMPORARY TABLE IF EXISTS `tmp_087_probe`;
CREATE TEMPORARY TABLE `tmp_087_probe` (
  `out_of_domain` INT NOT NULL,
  CONSTRAINT `ck_087_product_kind_in_domain` CHECK (`out_of_domain` = 0)
);
INSERT INTO `tmp_087_probe` (`out_of_domain`)
SELECT COUNT(*) FROM `tb_product` WHERE NOT (`kind` COLLATE utf8mb4_bin IN ('P', 'M', 'C', 'S'));
DROP TEMPORARY TABLE `tmp_087_probe`;

-- 1. O CHECK binário com o domínio fechado
ALTER TABLE `tb_product`
  DROP CONSTRAINT IF EXISTS `ck_product_kind`,
  ADD CONSTRAINT `ck_product_kind` CHECK (`kind` COLLATE utf8mb4_bin IN ('P', 'M', 'C', 'S'));
