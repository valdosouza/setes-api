/// <reference types="jest" />
// setes-api:AUTH.E7.P3, T5 (P-AUTH-3, P-AUTH-9; A-3 da ficha): o `hasCredential` da ficha do usuário deixa de ler a cópia antiga da
// senha (`setes_central.tb_user.password`). A credencial é da auth-api, e o setes-api só a vê pela `vw_user_link` (D-AU35). O SQL traz
// três fatos e o TS decide: convite nunca aceito no foco → null; linha na view → true; alcançável sem linha → false; o resto → null.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn() } }))

import pool from '../shared/db/connection'
import { credentialState, getUser } from '../modules/users/users.repository'

const query = pool.query as unknown as jest.Mock

const BASE_ROW = { id: 7, nameCompany: 'Pessoa', nickTrade: 'P', email: 'p@x.com', invite: null, active: 'S' }

describe('AUTH.E7.P3 T5 — credentialState: a ordem da A-3', () => {
  it('convite nunca aceito no foco → null, mesmo com linha na view (A-UC4 ganha)', () => {
    expect(credentialState({ neverAcceptedInFocus: 1, credentialLink: 1, reachable: 1 })).toBeNull()
  })
  it('linha na vw_user_link → true', () => {
    expect(credentialState({ neverAcceptedInFocus: 0, credentialLink: 1, reachable: 1 })).toBe(true)
  })
  it('alcançável e sem linha → false', () => {
    expect(credentialState({ neverAcceptedInFocus: 0, credentialLink: 0, reachable: 1 })).toBe(false)
  })
  it('inativo ou sem vínculo ativo (não alcançável), sem linha → null: não diz o que não sabe (P-AUTH-9)', () => {
    expect(credentialState({ neverAcceptedInFocus: 0, credentialLink: 0, reachable: 0 })).toBeNull()
  })
  it('fato ausente ou nulo vale 0; texto "1" do driver vale 1', () => {
    expect(credentialState({ neverAcceptedInFocus: null, credentialLink: undefined, reachable: null })).toBeNull()
    expect(credentialState({ neverAcceptedInFocus: null, credentialLink: '1', reachable: 0 })).toBe(true)
  })
})

describe('AUTH.E7.P3 T5 — getUser lê os fatos, não a senha', () => {
  beforeEach(() => query.mockReset())

  it('o SQL não cita a senha nem a activation_key; lê a vw_user_link; os parâmetros não mudam', async () => {
    query.mockResolvedValueOnce([[{ ...BASE_ROW, neverAcceptedInFocus: 0, credentialLink: 1, reachable: 1 }]])
    await getUser(7, 5)
    const [sql, params] = query.mock.calls[0]
    expect(sql).not.toMatch(/\bpassword\b/)
    expect(sql).not.toMatch(/\bactivation_key\b/)
    expect(sql).toMatch(/FROM setes_central\.vw_user_link l WHERE l\.tb_user_id = u\.id/)
    expect(sql).toMatch(/ri\.active = 'S' AND ri\.deleted = 'N'/)
    expect(sql).toMatch(/r\.active = 'S' AND r\.deleted = 'N'/)
    expect(params).toEqual([5, 5, 7])
  })

  it.each([
    [{ neverAcceptedInFocus: 1, credentialLink: 1, reachable: 1 }, null],
    [{ neverAcceptedInFocus: 0, credentialLink: 1, reachable: 1 }, true],
    [{ neverAcceptedInFocus: 0, credentialLink: 0, reachable: 1 }, false],
    [{ neverAcceptedInFocus: 0, credentialLink: 0, reachable: 0 }, null],
  ])('fatos %j → hasCredential %p, e os fatos não vazam na resposta', async (facts, expected) => {
    query.mockResolvedValueOnce([[{ ...BASE_ROW, ...facts }]])
    const user = await getUser(7, 5)
    expect(user).toEqual({ ...BASE_ROW, hasCredential: expected })
  })

  it('usuário inexistente → null', async () => {
    query.mockResolvedValueOnce([[]])
    expect(await getUser(99, null)).toBeNull()
  })
})
