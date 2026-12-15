import logger from '@shared/logger/logger'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { isOwnVendorInstitution } from '@shared/institution-interfaces'
import { DELEGABLE_SUPER_INTERFACES } from '@shared/auth/super-delegation'
import { ListQuery, PagedRows, PublicSearchCriterion, SearchCriterion, publicCriteria } from '@shared/list'
import {
  UserListRow, UserRow, UserCreateInput, UserUpdateInput, UserScope,
  UserInstitutionGrant, UserInterfacePrivileges,
  InstitutionLookupRow,
} from './users.interface'
import {
  listUsers, getUser, findLoginEmailOwner, insertUserCascade,
  updateUserCascade, userExists, userLinkedToInstitution,
  listInstitutionLinks,
  findInstitutionSchema, listUserPrivileges,
  listDelegableSuperPrivileges, listActiveUserLinks,
  USER_SEARCH_CRITERIA, listInstitutionLookup,
} from './users.repository'

/**
 * Regra do cadastro de Usuário. Garantias exigidas pelo login
 * (análise 2026-07-12): email de login ÚNICO no grupo 2 e id = MAX+1 da
 * tb_entity. A senha é da auth-api (AUTH.E7.P2; a peça da senha saiu com o
 * login, setes-api:AUTH.E7.P3).
 *
 * INDEPENDÊNCIA de contexto (workflow do Valdo 2026-07-12): o MESMO
 * cadastro serve o Super (aba Usuários do Estabelecimento — alvo explícito)
 * e o admin do cliente (módulo Sistema — alvo FORÇADO para a institution
 * do JWT; ele nunca escolhe nem enxerga outros institutions).
 */

/** Escopo do não-super: sempre a própria institution. */
function scopeInstitution(scope: UserScope, requested: number | null): number | null {
  return scope.isSuper ? requested : scope.institutionId
}

async function assertInScope(scope: UserScope, userId: number): Promise<void> {
  if (scope.isSuper) return
  // 404 (não 403) para não vazar a existência de usuários de outros clientes.
  // D-PV19/D-UC2: o vínculo INATIVO com o próprio estabelecimento ainda é do admin — é exatamente o que ele reativa.
  if (!(await userLinkedToInstitutionAny(userId, scope.institutionId))) {
    throw new HttpError(404, 'Usuário não encontrado')
  }
}

/**
 * Editar a CONTA (login global): gate adversarial da D-PV11 (HIGH, 2026-10-18 — prompt_privilegios_interfaces.md §11.9). O admin
 * da Setes editava a conta do SUPER (senha, exclusão) e, com ela, concedia a si a delegação — furando a D-PV10 ("só o super tem
 * tudo") e a D-PV11 (b). D-PV12 (Valdo, fecha a Q-PV37): trocar senha é ROTINA do admin — ele mexe na conta de todos do próprio
 * estabelecimento, MENOS a do super (vínculo super vivo ou adormecido — re-prova do gate).
 * D-PV19 (Valdo 2026-10-20): a **A-PV13 MORREU** — a conta com vínculo com OUTRO estabelecimento deixa de ser só do Super (o dono
 * da credencial é o TITULAR do e-mail — D-UC3; cada estabelecimento gere o SEU vínculo e os privilégios no SEU schema). Sobra o
 * que a D-PV12 protege: o super. Limite registrado (Q-PV55): até a onda 0 do convidado (D-UC6 — o admin define só a senha INICIAL),
 * o admin de X troca a senha de um login que o Super também vinculou a Y — vínculo cruzado só o Super cria (`saveInstitutionLinks`).
 */
async function assertAccountManageable(scope: UserScope, userId: number): Promise<void> {
  if (scope.isSuper) return
  const links = await listActiveUserLinks(userId)
  // escopo: vínculo (vivo OU inativo — D-UC2: reativar é mexer no vínculo) com o próprio estabelecimento; 404 sem vazar existência
  if (!links.some(l => !l.deleted && l.institutionId === scope.institutionId)) {
    throw new HttpError(404, 'Usuário não encontrado')
  }
  // a conta do super (vínculo super vivo ou adormecido) só o Super altera — D-PV12
  if (links.some(l => l.kind === 'super')) {
    throw new HttpError(403, 'Esta conta tem vínculo de super — só o Super altera', [],
      ErrorCodes.USER_MANAGED_BY_SUPER)
  }
}

export { USER_SEARCH_CRITERIA }

/**
 * Critérios servidos ao app (D-BA2). D-BA24: "instituição" só para o Super. Parecer do
 * guardião (Onda 2): `kind` é atributo de VÍNCULO — sem vínculo em foco (Super sem
 * institutionId) não tem significado e não é servido; a rota recebe o MESMO
 * institutionId da lista (espelho da D-BA15).
 */
export function userSearchCriteriaFor(
  scope: UserScope, institutionId: number | null
): readonly SearchCriterion[] {
  const focus = scopeInstitution(scope, institutionId)
  return USER_SEARCH_CRITERIA.filter(c =>
    !(c.key === 'institution' && !scope.isSuper) && !(c.key === 'kind' && focus === null))
}

/** Gate adversarial (2026-10-03): o catálogo SERVIDO é o catálogo ACEITO — a lista compila
 *  contra a mesma lista branca filtrada; chave não servida = 400 "não existe nesta tela"
 *  (um admin não pesquisa "meus usuários também vinculados à instituição X"). */
export async function fetchUserSearchCriteria(
  scope: UserScope, institutionId: number | null
): Promise<PublicSearchCriterion[]> {
  return publicCriteria(userSearchCriteriaFor(scope, institutionId))
}

/** Lookup do critério "instituição" — só Super (D-BA24); admin recebe 403 explícito. */
export async function fetchInstitutionLookup(
  scope: UserScope, filter: string
): Promise<InstitutionLookupRow[]> {
  if (!scope.isSuper) throw new HttpError(403, 'Pesquisa por instituição é exclusiva do Super')
  return listInstitutionLookup(filter)
}

export async function fetchUsers(
  scope: UserScope, query: ListQuery, institutionId: number | null
): Promise<PagedRows<UserListRow>> {
  return listUsers(query, scopeInstitution(scope, institutionId))
}

/** `institutionId` = o vínculo em FOCO para o "ativo" (D-UC2): o admin tem o alvo forçado ao JWT; o super escolhe (ou nenhum). */
export async function fetchUser(scope: UserScope, id: number, institutionId: number | null = null): Promise<UserRow> {
  await assertInScope(scope, id)
  const user = await getUser(id, scopeInstitution(scope, institutionId))
  if (!user) throw new HttpError(404, 'Usuário não encontrado')
  return user
}

/** Resultado do POST do cadastro: o id do ATOR criado (a credencial e o vínculo nascem na auth-api — D-AU33). */
export interface CreateUserResult {
  id: number
}

/**
 * Cadastro da PESSOA e do ATOR (setes-api:AUTH.E7.P2 — D-AU25/D-AU33, a ordem do §7.15 da frente da auth-api): o app chama a auth-api
 * (o e-mail já é login? vira convite lá), depois este POST cria a pessoa, o ator SEM senha e o e-mail do grupo LOGIN no cadastro (a 2ª
 * chamada do `admitUser` confere esse e-mail), e a auth-api grava a credencial e o vínculo. Aqui não nasce vínculo nem credencial.
 * E-mail que já está no grupo LOGIN de outro cadastro = 409 (o app devia ter seguido o convite da auth-api).
 */
export async function createUser(
  _scope: UserScope, input: UserCreateInput
): Promise<CreateUserResult> {
  if ((await findLoginEmailOwner(input.email)) !== null) {
    throw new HttpError(409, 'E-mail já usado como login de outro usuário',
      [{ field: 'email', message: 'E-mail já usado como login de outro usuário' }])
  }
  return { id: await insertUserCascade(input) }
}


/**
 * D-PV19 (Valdo 2026-10-20; D-UC1…D-UC3 da frente do usuário convidado): o e-mail de LOGIN é imutável (a credencial é do
 * titular — trocar o e-mail é trocar o dono: 409 LOGIN_EMAIL_IMMUTABLE) e a exclusão de usuário SAIU (nem soft delete).
 * setes-api:AUTH.E7.P2 (D-AU25): o PUT daqui grava só a PESSOA (nome); o "ativo" do vínculo e a 1ª senha (A-PV23) são da auth-api.
 */
export async function editUser(
  scope: UserScope, id: number, input: UserUpdateInput
): Promise<void> {
  const current = await getUser(id)
  if (!current) throw new HttpError(404, 'Usuário não encontrado')
  await assertAccountManageable(scope, id)
  if (normalizeEmail(input.email) !== normalizeEmail(current.email ?? '')) {
    throw new HttpError(409, 'O e-mail de login não muda — a credencial é do titular (inative o vínculo e crie outro usuário)',
      [{ field: 'email', message: 'E-mail de login imutável' }], ErrorCodes.LOGIN_EMAIL_IMMUTABLE)
  }
  // re-gate socrático do P6 (LOW): o admin cujo vínculo é convite NUNCA aceito recebe INVITE_PENDING antes de qualquer outra regra — a
  // recusa da senha, logo abaixo, diria se a credencial tem senha (A-UC4)
  if (!scope.isSuper) {
    const own = (await listActiveUserLinks(id)).find(l => l.institutionId === scope.institutionId && !l.deleted)
    if (own && (own.invite === 'pending' || own.invite === 'withdrawn')) {
      throw new HttpError(409, 'Usuário aguardando aceite — enquanto isso, só retirar o convite', [], ErrorCodes.INVITE_PENDING)
    }
  }
  await assertInviteRules(scope, id, current, input)
  await updateUserCascade(id, input)
}

/**
 * Convite e nome no PUT (setes-api:CONV.E2.P2 — A-UC7, A-UC8, D-UC15):
 *   - o admin cujo vínculo com a pessoa é convite NUNCA aceito não edita a credencial (só retira o convite): 409 INVITE_PENDING;
 *   - o nome é da pessoa: com vínculo ATIVO em outro estabelecimento, só o Super o altera — 409 USER_NAME_MANAGED_BY_SUPER.
 */
async function assertInviteRules(scope: UserScope, id: number, current: UserRow, input: UserUpdateInput): Promise<void> {
  const links = await listActiveUserLinks(id)
  if (scope.isSuper) return
  const own = links.find(l => l.institutionId === scope.institutionId && !l.deleted)
  if (own && (own.invite === 'pending' || own.invite === 'withdrawn')) {
    throw new HttpError(409, 'Usuário aguardando aceite — enquanto isso, só retirar o convite', [], ErrorCodes.INVITE_PENDING)
  }
  const sameName = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim()
  const renaming = !sameName(input.nameCompany, current.nameCompany) || !sameName(input.nickTrade, current.nickTrade)
  // A-UC7: quem INTERCEPTA nunca altera o nome; quem CRIOU o corrige enquanto não houver vínculo ativo em outro estabelecimento; depois,
  // só o Super. (Gates do CONV.E2.P6, X1: sem olhar quem criou, o estabelecimento convidado renomeava a pessoa depois que o criador
  // inativava o próprio vínculo.)
  if (renaming && (!own?.creator || links.some(l => l.alive && l.institutionId !== scope.institutionId))) {
    throw new HttpError(409, 'O nome é da pessoa — só quem criou o cadastro o corrige, e só enquanto ele não estiver ativo em outro estabelecimento',
      [{ field: 'nameCompany', message: 'Nome da credencial (A-UC7)' }], ErrorCodes.USER_NAME_MANAGED_BY_SUPER)
  }
}

/** Vínculo EXISTENTE (vivo ou inativo, não excluído) — leitura do escopo (o vínculo é escrito pela auth-api). */
async function userLinkedToInstitutionAny(userId: number, institutionId: number): Promise<boolean> {
  const links = await listActiveUserLinks(userId)
  return links.some(l => l.institutionId === institutionId && !l.deleted)
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

// ---------------------------------------------------------------------
// Vínculos multi-institution: EXCLUSIVOS do Super (o admin do cliente não
// enxerga outros institutions — o vínculo dele é implícito no POST).
// ---------------------------------------------------------------------

function assertSuper(scope: UserScope): void {
  if (!scope.isSuper) {
    throw new HttpError(403, 'Gestão de vínculos multi-institution é exclusiva da equipe Setes')
  }
}

export async function fetchInstitutionLinks(
  scope: UserScope, userId: number
): Promise<UserInstitutionGrant[]> {
  assertSuper(scope)
  if (!(await userExists(userId))) throw new HttpError(404, 'Usuário não encontrado')
  return listInstitutionLinks(userId)
}

// ---------------------------------------------------------------------
// Privilégios de acesso (workflow ACL 2026-07-12): definidos POR
// INSTITUTION (tb_user_has_privilege vive no schema do cliente).
// Perfis: super/admin operam sem ACL (menu por perfil); o REGULAR só
// enxerga (VISUALIZAR) e opera o que for concedido aqui.
// ---------------------------------------------------------------------

interface PrivilegeTarget { institutionId: number; schemaName: string }

/** Alvo: super escolhe o institution; admin é FORÇADO ao do JWT. */
async function resolvePrivilegeTarget(
  scope: UserScope, requested: number | null
): Promise<PrivilegeTarget> {
  if (!scope.isSuper) {
    return { institutionId: scope.institutionId, schemaName: scope.schemaName }
  }
  if (requested === null) {
    throw new HttpError(400, 'Informe o estabelecimento (institutionId)',
      [{ field: 'institutionId', message: 'Obrigatório para o super' }])
  }
  const schemaName = await findInstitutionSchema(requested)
  if (schemaName === null) throw new HttpError(404, 'Estabelecimento não encontrado')
  return { institutionId: requested, schemaName }
}

async function assertUserLinkedTo(
  userId: number, target: PrivilegeTarget
): Promise<void> {
  if (!(await userLinkedToInstitution(userId, target.institutionId))) {
    throw new HttpError(400,
      'Usuário sem vínculo ativo com este estabelecimento — vincule antes de definir privilégios')
  }
}

/**
 * D-PV5 (Valdo 2026-10-18 — prompt_privilegios_interfaces.md): telas do PERFIL admin — `users` (quem tem a tela concede
 * privilégio a si mesmo: escalada) e `establishment` (regime e configuração fiscal — D41 "só Admin"). Seguem no
 * `adminGuard`; o catálogo delas (A-PV4) serve só aos botões do admin/super — o cadastro de privilégios NUNCA as oferece.
 */
export const ADMIN_PROFILE_INTERFACE_KEYS: readonly string[] = ['users', 'establishment']

export async function fetchUserPrivileges(
  scope: UserScope, userId: number, institutionId: number | null
): Promise<UserInterfacePrivileges[]> {
  if (!(await userExists(userId))) throw new HttpError(404, 'Usuário não encontrado')
  const target = await resolvePrivilegeTarget(scope, institutionId)
  await assertUserLinkedTo(userId, target)
  const rows = await listUserPrivileges(target.schemaName, target.institutionId, userId,
    [...ADMIN_PROFILE_INTERFACE_KEYS, ...DELEGABLE_SUPER_INTERFACES])
  // D-PV11 (b): a tela do Super delegável só aparece quando quem edita é o SUPER e o usuário é da Setes (D-PV37: predicado único)
  if (!scope.isSuper || !isOwnVendorInstitution(target.institutionId)) return rows
  return rows.concat(await listDelegableSuperPrivileges(target.schemaName, target.institutionId, userId, DELEGABLE_SUPER_INTERFACES))
}
