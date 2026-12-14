import { z } from 'zod'

/** Perfis do vínculo tb_institution_has_user.kind (vira o role do JWT) — D-BA23: domínio
 *  TIPADO (a tela user_institutions_section já só oferecia estes três; roles.ts reconhece
 *  'admin'/'super'). Reusado pelo critério `kind` da pesquisa avançada. */
export const USER_KINDS = ['user', 'admin', 'super'] as const
export type UserKind = typeof USER_KINDS[number]

/**
 * DTOs (Zod) do módulo users — contrato de entrada da API.
 *
 * setes-api:AUTH.E7.P2 (D-AU25/D-AU33, 2026-12-14): o cadastro daqui grava só a PESSOA (nome) e o e-mail de LOGIN (grupo 2 — a auth-api
 * confere por ele no 2º `admitUser`). A senha, o "ativo" e o vínculo (estabelecimento e perfil) são da auth-api: mandá-los aqui é 400
 * VALIDATION_FAILED com o campo — nunca descartados em silêncio (o app acharia que gravou).
 */

const AUTH_API_OWNS = 'Gravado pela auth-api (AUTH.E7.P2) — não se envia ao setes-api'
const refusedField = z.undefined({ message: AUTH_API_OWNS }).optional()

const base = {
  nameCompany: z.string().min(1).max(100),
  nickTrade:   z.string().min(1).max(100),
  email:       z.string().min(1).max(100).email('E-mail inválido'),
  password:      refusedField,
  active:        refusedField,
  institutionId: refusedField,
  kind:          refusedField,
}

// POST: cria a PESSOA e o e-mail de login (id é MAX+1 da tb_entity, gerado no backend); a credencial e o vínculo nascem na auth-api.
export const userCreateDto = z.object(base)

// PUT: o e-mail tem de ser o atual (imutável — D-UC1); grava só o nome.
export const userUpdateDto = z.object(base)

/** Colunas do catálogo de campos da tela `users` (sql/07, sql/87) que o setes-api CONFERE no salvar (obrigatoriedade apertada pelo
 *  cliente) — setes-api:AUTH.E7.P2.T5 (D-CF6: um catálogo, cada API confere a parte que recebe; D-AU5): `email` e `password` apontam a
 *  `tb_user_credential` e, com o `active`, são conferidos pela auth-api; o e-mail segue no corpo (D-AU33) com a forma do DTO acima. */
export const USERS_CATALOG_FIELDS = Object.freeze(['name_company', 'nick_trade'] as const)

export type UserCreateDto = z.infer<typeof userCreateDto>
export type UserUpdateDto = z.infer<typeof userUpdateDto>
