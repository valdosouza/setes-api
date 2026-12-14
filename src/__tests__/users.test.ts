/// <reference types="jest" />
// Cadastro de Usuário — e-mail de login único no grupo 2 (análise do módulo auth, 2026-07-12).
// INDEPENDÊNCIA de contexto (workflow 2026-07-12): super opera qualquer institution; admin do cliente tem o escopo FORÇADO à do JWT.
// setes-api:AUTH.E7.P2 (D-AU25/D-AU33, 2026-12-14): o cadastro daqui grava só a PESSOA, o ATOR sem senha e o e-mail do grupo LOGIN; a
// senha, o "ativo", o vínculo e a concessão de privilégios são da auth-api (o DTO os recusa — auth-e7-p2-users-dto.test.ts). Ficam as
// leituras (lista, foco, vínculos e privilégios) e as regras do PUT da pessoa.
import { NO_CRITERIA } from '../shared/list'
import * as repo from '../modules/users/users.repository'
import {
  fetchUsers, fetchUser, createUser, editUser, fetchInstitutionLinks, fetchUserPrivileges,
} from '../modules/users/users.service'
import { UserCreateInput, UserScope } from '../modules/users/users.interface'

jest.mock('../modules/users/users.repository')

const mockList       = repo.listUsers                       as jest.Mock
const mockFindOwner  = repo.findLoginEmailOwner             as jest.Mock
const mockInsert     = repo.insertUserCascade               as jest.Mock
const mockUpdate     = repo.updateUserCascade               as jest.Mock
const mockExists     = repo.userExists                      as jest.Mock
const mockLinked     = repo.userLinkedToInstitution         as jest.Mock
const mockLinksList  = repo.listInstitutionLinks            as jest.Mock
const mockSchema     = repo.findInstitutionSchema           as jest.Mock
const mockListPrivs  = repo.listUserPrivileges              as jest.Mock
const mockDelegable  = repo.listDelegableSuperPrivileges     as jest.Mock
const mockLinks      = repo.listActiveUserLinks              as jest.Mock
const mockGetUser    = repo.getUser                          as jest.Mock

const superScope: UserScope =
  { isSuper: true,  institutionId: 1, schemaName: 'setes_setes', userId: 900 }
const adminScope: UserScope =
  { isSuper: false, institutionId: 5, schemaName: 'setes_acme', userId: 900 }

const input: UserCreateInput = {
  nameCompany: 'Valdo de Souza',
  nickTrade:   'Valdo',
  email:       'valdo@setes.com.br',
}

/** Query paginada padrão (paginação D3/D5) usada nos cenários de lista. */
const listQuery = { filter: '', page: 1, pageSize: 25, offset: 0, criteria: NO_CRITERIA }

beforeEach(() => {
  jest.clearAllMocks()
  mockList.mockResolvedValue({ rows: [], total: 0 })
  mockFindOwner.mockResolvedValue(null)
  mockInsert.mockResolvedValue(9)
  mockExists.mockResolvedValue(true)
  mockLinked.mockResolvedValue(true)
  mockGetUser.mockResolvedValue({ id: 9, nameCompany: 'Valdo de Souza', nickTrade: 'Valdo', email: 'valdo@setes.com.br', active: 'S' })
  mockLinks.mockResolvedValue([{ institutionId: 5, kind: 'user', alive: true }])
})

describe('createUser', () => {
  it('grava a pessoa, o ator SEM senha e o e-mail de login — o corpo inteiro e nada mais (nem hash, nem vínculo); devolve o id do ator', async () => {
    for (const scope of [superScope, adminScope]) {
      mockInsert.mockClear()
      expect(await createUser(scope, input)).toEqual({ id: 9 })
      expect(mockInsert.mock.calls).toEqual([[input]])
    }
  })

  it('e-mail que já é login de outro cadastro → 409 no campo (o app segue o convite da auth-api antes); nada gravado', async () => {
    mockFindOwner.mockResolvedValue(3)
    for (const scope of [superScope, adminScope]) {
      await expect(createUser(scope, input)).rejects.toMatchObject({
        statusCode: 409,
        fields: [{ field: 'email', message: expect.stringContaining('login') }],
      })
    }
    expect(mockFindOwner).toHaveBeenCalledWith(input.email)
    expect(mockInsert).not.toHaveBeenCalled()
  })
})

describe('fetchUsers (escopo)', () => {
  it('super sem institutionId lista todos; com institutionId filtra', async () => {
    await fetchUsers(superScope, listQuery, null)
    expect(mockList).toHaveBeenCalledWith(listQuery, null)

    await fetchUsers(superScope, listQuery, 7)
    expect(mockList).toHaveBeenCalledWith(listQuery, 7)
  })

  it('admin do cliente é sempre limitado à própria institution', async () => {
    await fetchUsers(adminScope, listQuery, 999)

    expect(mockList).toHaveBeenCalledWith(listQuery, 5)
  })
})

describe('editUser — D-PV19 (D-UC1…D-UC3): e-mail imutável, sem exclusão, A-PV13 morta; AUTH.E7.P2: grava só a pessoa', () => {
  it('o PUT grava só a pessoa: o repositório recebe o id e o corpo (sem senha, sem ativo, sem alvo de vínculo)', async () => {
    await editUser(adminScope, 9, input)
    expect(mockUpdate.mock.calls).toEqual([[9, input]])
  })

  it('o e-mail IGUAL ao de login passa (comparação sem caixa/espaços); e-mail DIFERENTE → 409 LOGIN_EMAIL_IMMUTABLE no campo, nada gravado', async () => {
    await expect(editUser(adminScope, 9, { ...input, email: ' VALDO@setes.com.br ' })).resolves.toBeUndefined()
    await expect(editUser(adminScope, 9, { ...input, email: 'outro@setes.com.br' })).rejects.toMatchObject({
      statusCode: 409, code: 'LOGIN_EMAIL_IMMUTABLE', fields: [{ field: 'email', message: expect.any(String) }],
    })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('admin NÃO edita usuário de outra institution (404 — sem vazar existência)', async () => {
    mockLinks.mockResolvedValue([{ institutionId: 77, kind: 'user', alive: true }])
    await expect(editUser(adminScope, 9, input)).rejects.toMatchObject({ statusCode: 404 })
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('D-PV12: a conta com vínculo SUPER (vivo ou adormecido) só o Super altera; D-PV19: vínculo com OUTRO estabelecimento NÃO barra mais (A-PV13 morreu)', async () => {
    for (const links of [[{ institutionId: 5, kind: 'super', alive: true }], [{ institutionId: 5, kind: 'user', alive: true }, { institutionId: 1, kind: 'super', alive: false }]]) {
      mockLinks.mockResolvedValue(links)
      await expect(editUser(adminScope, 9, input)).rejects.toMatchObject({ statusCode: 403, code: 'USER_MANAGED_BY_SUPER' })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
    mockLinks.mockResolvedValue([{ institutionId: 5, kind: 'user', alive: true }, { institutionId: 1, kind: 'admin', alive: true }])
    await editUser(adminScope, 9, input)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('a exclusão de usuário não existe mais no service (D-UC1: a credencial nunca é excluída)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const svc = require('../modules/users/users.service')
    expect(svc.removeUser).toBeUndefined()
    expect((repo as any).deleteUser).toBeUndefined()
  })

  it('fetchUser: o ativo é o do vínculo em foco — admin forçado ao JWT; super escolhe (ou nenhum)', async () => {
    await fetchUser(adminScope, 9, 999)
    expect(mockGetUser).toHaveBeenLastCalledWith(9, 5)
    await fetchUser(superScope, 9, 7)
    expect(mockGetUser).toHaveBeenLastCalledWith(9, 7)
    await fetchUser(superScope, 9)
    expect(mockGetUser).toHaveBeenLastCalledWith(9, null)
  })
})

describe('privilégios de acesso (ACL — workflow 2026-07-12)', () => {
  beforeEach(() => {
    mockSchema.mockResolvedValue('setes_cliente')
    mockListPrivs.mockResolvedValue([])
  })

  it('super informa o institution alvo; schema resolvido na central', async () => {
    await fetchUserPrivileges(superScope, 9, 7)

    expect(mockListPrivs).toHaveBeenCalledWith('setes_cliente', 7, 9, ['users', 'establishment', 'institution-interfaces'])
  })

  it('super sem institutionId → 400 por campo', async () => {
    await expect(fetchUserPrivileges(superScope, 9, null)).rejects.toMatchObject({
      statusCode: 400,
      fields: [{ field: 'institutionId', message: expect.any(String) }],
    })
  })

  it('admin do cliente é FORÇADO ao próprio institution/schema', async () => {
    await fetchUserPrivileges(adminScope, 9, 999)

    expect(mockListPrivs).toHaveBeenCalledWith('setes_acme', 5, 9, ['users', 'establishment', 'institution-interfaces'])
    expect(mockSchema).not.toHaveBeenCalled()
  })

  it('usuário sem vínculo com o alvo → 400 (vincule antes)', async () => {
    mockLinked.mockResolvedValue(false)

    await expect(fetchUserPrivileges(adminScope, 9, null))
      .rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('D-PV11 — tela do Super delegável: só o Super a vê, e só para usuário da Setes', () => {
  const setesAdmin: UserScope = { isSuper: false, institutionId: 1, schemaName: 'setes_setes', userId: 900 }
  beforeEach(() => {
    mockListPrivs.mockResolvedValue([{ interfaceId: 20 }])
    mockDelegable.mockResolvedValue([{ interfaceId: 41 }])
  })

  it('a listagem do SUPER para usuário da Setes acrescenta a tela delegável; para outro estabelecimento, não', async () => {
    mockSchema.mockResolvedValue('setes_setes')
    expect(await fetchUserPrivileges(superScope, 9, 1)).toEqual([{ interfaceId: 20 }, { interfaceId: 41 }])
    expect(mockDelegable).toHaveBeenCalledWith('setes_setes', 1, 9, ['institution-interfaces'])
    mockDelegable.mockClear(); mockSchema.mockResolvedValue('setes_cliente')
    expect(await fetchUserPrivileges(superScope, 9, 7)).toEqual([{ interfaceId: 20 }])
    expect(mockDelegable).not.toHaveBeenCalled()
  })

  it('o ADMIN da Setes não vê a tela delegável no cadastro de privilégios (nunca concede, nem a si)', async () => {
    expect(await fetchUserPrivileges(setesAdmin, 2, null)).toEqual([{ interfaceId: 20 }])
    expect(mockDelegable).not.toHaveBeenCalled()
  })

  it('a listagem do contrato NUNCA traz a tela delegável (nem para o admin, nem duplicada para o super)', async () => {
    await fetchUserPrivileges(setesAdmin, 2, null)
    expect(mockListPrivs.mock.calls[0][3]).toEqual(['users', 'establishment', 'institution-interfaces'])
  })
})

describe('fetchInstitutionLinks (exclusivo do super — a escrita do vínculo é da auth-api)', () => {
  it('super lê os vínculos do usuário', async () => {
    const links = [{ institutionId: 1, name: 'Setes', schemaName: 'setes_setes', kind: 'super', granted: 'S', invite: null }]
    mockLinksList.mockResolvedValue(links)
    expect(await fetchInstitutionLinks(superScope, 9)).toEqual(links)
    expect(mockLinksList).toHaveBeenCalledWith(9)
  })

  it('usuário inexistente → 404; admin do cliente → 403 (não enxerga outros estabelecimentos)', async () => {
    mockExists.mockResolvedValue(false)
    await expect(fetchInstitutionLinks(superScope, 9)).rejects.toMatchObject({ statusCode: 404 })
    await expect(fetchInstitutionLinks(adminScope, 9)).rejects.toMatchObject({ statusCode: 403 })
    expect(mockLinksList).not.toHaveBeenCalled()
  })
})
