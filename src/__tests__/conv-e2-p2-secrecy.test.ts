/// <reference types="jest" />
// CONV.E2.P2 — passo 6 da ficha (T3): nenhuma resposta do cadastro diz ONDE o e-mail é login nem o NOME da pessoa; quem intercepta não
// altera o nome da credencial (A-UC4, A-UC7); o admin de convite nunca aceito não edita (A-UC8). As consultas reais (lista, busca, GET)
// foram provadas em setes_central descartável (scripts/prove-conv-e2-p2.ts, P14 — no histórico do git desde o AUTH.E7.P2).
// setes-api:AUTH.E7.P2 (D-AU25/D-AU33, 2026-12-14): o convite, a intercepção e o "ativo" do vínculo são da auth-api — o POST com e-mail que
// já é login volta ao 409 genérico (o app segue o convite da auth-api antes) e o PUT daqui grava só o nome.
import * as repo from '../modules/users/users.repository'
import { createUser, editUser } from '../modules/users/users.service'
import { USER_SEARCH_CRITERIA } from '../modules/users/users.repository'
import { UserScope } from '../modules/users/users.interface'

jest.mock('../modules/users/users.repository', () => ({
  ...jest.requireActual('../modules/users/users.repository'),
  getUser: jest.fn(), listActiveUserLinks: jest.fn(), updateUserCascade: jest.fn(),
  findLoginEmailOwner: jest.fn(), insertUserCascade: jest.fn(),
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))

const mockGet    = repo.getUser             as jest.Mock
const mockLinks  = repo.listActiveUserLinks as jest.Mock
const mockUpdate = repo.updateUserCascade   as jest.Mock

const adminX: UserScope = { isSuper: false, institutionId: 5, schemaName: 'setes_acme', userId: 41 }
const sup:    UserScope = { isSuper: true,  institutionId: 1, schemaName: 'setes_setes', userId: 2 }
const current = { id: 9, nameCompany: 'Nome Da Pessoa', nickTrade: 'Pessoa', email: 'p@x.com', active: 'S', hasCredential: true }
const put = { nameCompany: 'Nome Da Pessoa', nickTrade: 'Pessoa', email: 'p@x.com' }
const link = (institutionId: number, alive: boolean, invite: string | null = null, creator = true) =>
  ({ institutionId, kind: 'user', alive, deleted: false, invite, creator })

beforeEach(() => {
  jest.clearAllMocks()
  mockGet.mockResolvedValue(current)
  mockUpdate.mockResolvedValue(undefined)
})

describe('A-UC7 — o nome é da pessoa', () => {
  it('quem criou corrige o nome enquanto não há vínculo ATIVO em outro estabelecimento', async () => {
    mockLinks.mockResolvedValue([link(5, true, 'accepted'), link(7, false, 'pending')])
    await expect(editUser(adminX, 9, { ...put, nickTrade: 'Corrigido' } as any)).resolves.toBeUndefined()
    expect(mockUpdate).toHaveBeenCalled()
  })
  it('com vínculo ATIVO em outro estabelecimento, o admin não altera o nome: 409 USER_NAME_MANAGED_BY_SUPER, nada gravado', async () => {
    mockLinks.mockResolvedValue([link(5, true, 'accepted'), link(7, true, 'accepted')])
    await expect(editUser(adminX, 9, { ...put, nameCompany: 'Outro Nome' } as any)).rejects.toMatchObject({
      statusCode: 409, code: 'USER_NAME_MANAGED_BY_SUPER' })
    expect(mockUpdate).not.toHaveBeenCalled()
  })
  it('… mas o mesmo nome (com espaços nas pontas) passa', async () => {
    mockLinks.mockResolvedValue([link(5, true, 'accepted'), link(7, true, null)])
    await expect(editUser(adminX, 9, { ...put, nickTrade: ' Pessoa ' })).resolves.toBeUndefined()
  })
  it('quem INTERCEPTOU (vínculo aceito pelo login, não o de criação) nunca altera o nome — nem com o criador inativo (gate P6, X1)', async () => {
    mockLinks.mockResolvedValue([link(5, true, 'accepted', false), link(7, false, 'accepted', true)])
    await expect(editUser(adminX, 9, { ...put, nickTrade: 'Trocado' } as any)).rejects.toMatchObject({
      statusCode: 409, code: 'USER_NAME_MANAGED_BY_SUPER' })
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('o Super altera o nome em qualquer caso', async () => {
    mockLinks.mockResolvedValue([link(5, true, 'accepted'), link(7, true, 'accepted')])
    await expect(editUser(sup, 9, { ...put, nameCompany: 'Outro Nome' } as any)).resolves.toBeUndefined()
  })
})

// A-UC8: ativar o convite (pendente ou retirado) e reativar o vínculo aceito eram o "ativo" do PUT daqui — saíram com o vínculo
// (AUTH.E7.P2); fica a recusa ao admin de convite nunca aceito.
describe('A-UC8 / D-UC15 — o convite no PUT', () => {
  it('o admin cujo vínculo é convite nunca aceito não edita a credencial (pendente ou retirado): 409 INVITE_PENDING', async () => {
    for (const invite of ['pending', 'withdrawn']) {
      mockLinks.mockResolvedValue([link(5, false, invite), link(7, true, 'accepted')])
      await expect(editUser(adminX, 9, put as any)).rejects.toMatchObject({ statusCode: 409, code: 'INVITE_PENDING' })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('A-UC4 — nada revela onde nem o nome', () => {
  it('o POST com e-mail que já é login: 409 genérico no campo, sem id, nome nem estabelecimento; nada gravado', async () => {
    ;(repo.findLoginEmailOwner as jest.Mock).mockResolvedValue(77)
    const err = await createUser(adminX, { nameCompany: 'x', nickTrade: 'x', email: 'p@x.com' }).catch(e => e)
    expect(err).toMatchObject({ statusCode: 409, fields: [{ field: 'email', message: 'E-mail já usado como login de outro usuário' }] })
    expect(JSON.stringify(err)).not.toMatch(/77|Nome Da Pessoa|setes_/)
    expect(repo.insertUserCascade).not.toHaveBeenCalled()
  })
  it('o critério "nome" da pesquisa avançada esconde o nome no foco do convite nunca aceito', () => {
    const name = USER_SEARCH_CRITERIA.find(c => c.key === 'name')!
    for (const expr of name.expr as readonly string[]) {
      expect(expr).toMatch(/^CASE WHEN \(ihu\.invited_at IS NOT NULL AND ihu\.accepted_at IS NULL\) THEN NULL ELSE e\.(nick_trade|name_company) END$/)
    }
  })
})
