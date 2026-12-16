/**
 * Tipos do módulo users — cadastro de Usuário (autenticação).
 * Shapes camelCase que o app consome (contrato da casa).
 *
 * O cadastro grava a CADEIA DO LOGIN (análise do módulo auth, 2026-07-12):
 * tb_entity (nome, herança por PK) + tb_user (senha MD5/active) +
 * tb_mailing × tb_entity_has_mailing GRUPO 2 'sistema' (email de login) +
 * tb_institution_has_user (vínculos — sem vínculo ativo o login dá 403).
 */

export interface UserListRow {
  id:     number
  name:   string | null   // nick_trade (fallback name_company)
  email:  string | null   // email de login (grupo 2)
  active: 'S' | 'N'
  /** Perfil do vínculo com o institution do filtro (null sem filtro). */
  kind:   string | null
  /** Convite do vínculo em foco (D-UC14/D-UC15): 'pending' = aguardando aceite (sem nome — A-UC4); null sem foco ou sem convite. */
  invite?: 'pending' | 'withdrawn' | 'accepted' | null
}

export interface UserRow {
  id:          number
  nameCompany: string | null
  nickTrade:   string | null
  email:       string | null
  /**
   * D-PV19/D-UC2 (2026-10-20): "ativo" é do VÍNCULO `tb_institution_has_user.active` com o estabelecimento em FOCO (admin = o do
   * JWT; super = `?institutionId`). Sem foco (super na tela global) vem `null` — a credencial em si nunca se inativa pelo cadastro.
   */
  active:      'S' | 'N' | null
  /**
   * D-PV48/A-PV23 (2026-10-27/31): a credencial já foi CRIADA (há senha)? Sem senha (usuário vindo do setes-sync) o cadastro define a 1ª,
   * uma vez só; com senha, só o titular troca, pela recuperação. Nunca o hash.
   */
  /**
   * null no foco do convite nunca aceito (A-UC4: quem convida não sabe se a credencial tem senha) e para quem a `vw_user_link` não
   * alcança (inativo, sem vínculo ativo): a credencial é da auth-api (setes-api:AUTH.E7.P3, A-3 da ficha; `credentialState`).
   */
  hasCredential: boolean | null
  /** Convite do vínculo em foco (D-UC14/D-UC15); nunca aceito = nome nulo (A-UC4). Null sem foco ou sem convite. */
  invite?:       'pending' | 'withdrawn' | 'accepted' | null
}

/** AUTH.E7.P2 (D-AU25/D-AU33): o cadastro grava só a pessoa e o e-mail de login — senha, ativo e vínculo são da auth-api. */
export interface UserInput {
  nameCompany: string
  nickTrade:   string
  /** D-PV19/D-UC1: o e-mail de LOGIN é imutável — no PUT tem de ser o atual (409 LOGIN_EMAIL_IMMUTABLE se diferir). */
  email:       string
}

export type UserUpdateInput = UserInput
export type UserCreateInput = UserInput

/** Quem opera o cadastro (derivado do JWT no controller). */
/** Linha do lookup de instituições do critério "instituição" (só Super — D-BA24). */
export interface InstitutionLookupRow {
  id:   number
  name: string | null
}

export interface UserScope {
  isSuper:       boolean
  institutionId: number
  schemaName:    string
  /** Quem opera (do JWT) — o convidante do vínculo (D-UC14, `tb_user_inviter_id`). */
  userId:        number
}

/** Um privilégio do catálogo da interface + situação da concessão ao usuário. */
export interface UserPrivilegeGrant {
  privilegeId: number
  description: string | null
  granted:     'S' | 'N'
}

/**
 * Linha da tela de privilégios (workflow ACL 2026-07-12): interface
 * CONTRATADA pelo institution alvo, com os privilégios definidos no
 * catálogo (tb_interface_has_privilege) e a concessão ao usuário
 * (tb_user_has_privilege no schema do cliente).
 */
export interface UserInterfacePrivileges {
  interfaceId:  number
  description:  string | null
  i18nKey:      string | null
  groupDefault: string | null
  /** Módulos do cliente que contêm a interface — filtro da tela. */
  moduleNames:  string | null
  privileges:   UserPrivilegeGrant[]
}

/** Linha da seção Estabelecimentos: catálogo + situação do vínculo. */
export interface UserInstitutionGrant {
  institutionId: number
  name:          string | null   // nick_trade da institution
  schemaName:    string
  /** Perfil do usuário NESTA institution (vira o role do JWT). */
  kind:          string | null
  /** 'S' = vínculo ativo OU convite aguardando aceite (D-UC16: o Super vê e mantém o convite ao salvar a lista). */
  granted:       'S' | 'N'
  /** 'pending' = convite aguardando o login do titular (D-UC14/D-UC15); null nos demais. */
  invite:        'pending' | null
}

/** Entrada do PUT de vínculos (sincroniza: concede a lista, revoga as demais). */
export interface UserInstitutionLink {
  institutionId: number
  kind:          string
}
