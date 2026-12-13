/**
 * Tipos do framework de campos configuráveis (Fase 2, decisões 4, 5 e 12):
 * catálogo setes_central.tb_interface_has_field (baseline técnico) ×
 * setes_<schema>.tb_institution_has_field (especialização do cliente).
 *
 * Desde o CAMPO.E10.P1 (D-CF6, D-CF10) a forma mora na biblioteca `auth-api/fields` (no núcleo fiscal até o AUTH.E7.P1), com a regra; aqui só se reexporta, com os
 * mesmos nomes para quem importa de `@shared/field-config`:
 * - `CatalogFieldRow` — linha do catálogo central (baseline técnico do produto; `required` 'S' = travado no painel, decisão 2);
 * - `FieldConfigRow` — linha de especialização do cliente (`required` null = herda o catálogo);
 * - `ResolvedField` — campo RESOLVIDO (merge custom → catálogo, decisão 7): o shape que o app consome para montar a tela e que o painel
 *   exibe (`requiredTech` travado quando 'S'; `required` efetivo; `caption` null = i18n padrão do app).
 */
export type { CatalogFieldRow, FieldConfigRow, ResolvedField } from 'auth-api/fields'
