-- 093 — O valor do item de R$ 10.000,00 ou mais cabe inteiro (passo setes-api:NFE.E3.P1, PM-69; Valdo 2026-12-30; ficha
-- projetos/setes-api/SUBJECT/FATURAMENTO/ficha-nfe-e3-p1-valor-do-item-inteiro.md, assunções A-1 a A-3).
--
-- O `decimal(10,6)` do baseline guarda no máximo 9999.999999: o item de R$ 10.000,00 ou mais era gravado em 9999.999999, sem erro
-- (o banco do dev roda sem modo estrito), e a NF-e saía errada ou não montava. Treze colunas de valor em reais passam a
-- `DECIMAL(19,6)`: 13 inteiros, o maior valor em reais do leiaute da NF-e (`TDec_1302`), e as mesmas 6 casas de hoje e do Firebird
-- do ERP Desktop (`Numeric106`) — mudar as casas arredondaria o que já está gravado. São o valor e o desconto do item, o ICMS do
-- item (base, valor, ST, retido e o crédito do Simples), o frete do pedido e o preço da promoção.
--
-- Ficam em `decimal(10,6)`: `tb_order_item_icms.mva` (percentual, não valor em reais) e nove colunas que nenhum código lê nem
-- grava (lista e motivo na ficha, §5.1; a cerca `nfe-e3-p1-migration.test.ts` classifica cada `decimal(10,6)` do baseline).
--
-- Só alarga: sem UPDATE, nenhum valor muda, a posição da coluna fica (sem AFTER). Re-executável (o MODIFY com a mesma definição
-- roda de novo sem erro) — medido no motor por `scripts/prove-093-order-item-value-precision.ts`. O que não cabe é recusado por
-- quem grava (`src/shared/validation/order-item-value.ts`): CHECK e gatilho não servem, porque sem o modo estrito veem o valor já
-- cortado. Espelho no canônico (`sql/03_schema_cliente_ddl.sql`) no MESMO passo.
ALTER TABLE `tb_order_item`
  MODIFY COLUMN `unit_value` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `discount_value` DECIMAL(19,6) DEFAULT NULL;

ALTER TABLE `tb_order_item_icms`
  MODIFY COLUMN `base_value` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `value` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `base_value_st` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `value_st` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `withheld_base_value` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `withheld_value` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `withheld_base_value_st` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `withheld_value_st` DECIMAL(19,6) DEFAULT NULL,
  MODIFY COLUMN `cred_expl_value` DECIMAL(19,6) DEFAULT NULL;

ALTER TABLE `tb_order_shipping`
  MODIFY COLUMN `value` DECIMAL(19,6) DEFAULT NULL;

ALTER TABLE `tb_promotion`
  MODIFY COLUMN `price_tag` DECIMAL(19,6) DEFAULT NULL;
