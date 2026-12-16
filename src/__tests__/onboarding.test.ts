/// <reference types="jest" />
// O onboarding foi absorvido pelo cadastro de Estabelecimento (decisão do Valdo, 2026-07-11): POST /api/institutions cria a cadeia
// fiscal, as flags padrão e provisiona o schema. Este teste cobre o fluxo do service.
// setes-api:AUTH.E7.P2 (D-AU25/D-AU29, 2026-12-14; a ordem do §7.15 da frente da auth-api): o onboarding NÃO escreve acesso — as telas
// ESTRUTURAIS e o PRIMEIRO ADMIN (credencial, vínculo, convite) são da auth-api. O estabelecimento nasce e FICA inativo; a ativação (PUT
// com active='S', na passagem N → S) confere por SELECT o vínculo `admin` ativo ou o convite `admin` pendente (A-UC6: o cliente nasce
// com o admin aguardando o aceite) — sem ele, 422 INSTITUTION_WITHOUT_ADMIN e nada gravado. A decisão 23 segue: cliente ativo tem dono.
import * as repo   from '../modules/institutions/institutions.repository'
import * as runner from '../migrations/runner'
import pool from '../shared/db/connection'
import { createInstitution, editInstitution } from '../modules/institutions/institutions.service'
import { InstitutionInput } from '../modules/institutions/institutions.interface'

jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
jest.mock('../modules/institutions/institutions.repository')
jest.mock('../migrations/runner')

const mockSchemaExists       = repo.schemaNameExists           as jest.Mock
const mockInsertCascade      = repo.insertInstitutionCascade   as jest.Mock
const mockInsertDefaultFlags = repo.insertDefaultFlags         as jest.Mock
const mockExists             = repo.institutionExists          as jest.Mock
const mockActivation         = repo.getInstitutionActivation   as jest.Mock
const mockHasAdmin           = repo.institutionHasAdmin        as jest.Mock
const mockUpdateCascade      = repo.updateInstitutionCascade   as jest.Mock
const mockRunMigrations      = runner.runMigrationsForSchema   as jest.Mock

const input: InstitutionInput = {
  entity:      { nameCompany: 'Empresa Setes LTDA', nickTrade: 'Setes' },
  personType:  'J',
  company:     { cnpj: '12345678000199' },
  addresses:   [],
  phones:      [],
  socialMedia: [],
}

beforeEach(() => {
  jest.clearAllMocks()
  mockSchemaExists.mockResolvedValue(false)
  mockInsertCascade.mockResolvedValue(2)
  mockInsertDefaultFlags.mockResolvedValue(undefined)
  mockRunMigrations.mockResolvedValue(undefined)
  mockExists.mockResolvedValue(true)
  mockActivation.mockResolvedValue({ schemaName: 'setes_alpha', active: 'N' })
  mockHasAdmin.mockResolvedValue(false)
  mockUpdateCascade.mockResolvedValue({ sourceKindChanged: false, defaultCategories: null })
})

describe('createInstitution (POST /api/institutions absorve o onboarding)', () => {
  it('cria a cadeia, as flags e provisiona o schema; nasce e FICA inativa — sem estruturais nem admin', async () => {
    const result = await createInstitution(input, 'setes_alpha')

    expect(result).toEqual({ id: 2, schemaName: 'setes_alpha', active: 'N' })
    // 3º arg = updatedBy (rastro do last-write-wins — Fase 3, decisão 1)
    expect(mockInsertCascade).toHaveBeenCalledWith(input, 'setes_alpha', null)
    expect(mockInsertDefaultFlags).toHaveBeenCalledWith(2)
    expect(mockRunMigrations).toHaveBeenCalledWith('setes_alpha', { grantApp: true })   // AUTH.E7.P2.T3: o GRANT do schema novo
    expect(mockHasAdmin).not.toHaveBeenCalled()
    expect(mockUpdateCascade).not.toHaveBeenCalled()                 // nada liga o estabelecimento no POST
  })

  it('quem opera vai como updatedBy da cascata', async () => {
    await createInstitution(input, 'setes_alpha', 501)
    expect(mockInsertCascade).toHaveBeenCalledWith(input, 'setes_alpha', 501)
  })

  it('os escritores de acesso do onboarding saíram do repositório (estruturais, ativação no POST)', () => {
    const actual = jest.requireActual('../modules/institutions/institutions.repository') as Record<string, unknown>
    expect(actual.grantStructuralInterfaces).toBeUndefined()
    expect(actual.setInstitutionActive).toBeUndefined()
    expect(actual.STRUCTURAL_INTERFACE_KEYS).toBeUndefined()
  })

  it('lança 409 se o schemaName já existe', async () => {
    mockSchemaExists.mockResolvedValue(true)

    await expect(createInstitution(input, 'setes_alpha')).rejects.toMatchObject({ statusCode: 409 })
    expect(mockInsertCascade).not.toHaveBeenCalled()
  })

  it('migração falhou: institution permanece active=N e o erro volta ao app', async () => {
    mockRunMigrations.mockRejectedValue(new Error('DDL quebrou'))

    const err = await createInstitution(input, 'setes_beta').catch(e => e)
    expect(err).toMatchObject({ statusCode: 500 })
    expect(String(err.message)).toMatch(/INATIVO/)
  })

  it('ER_DUP_ENTRY na cascade vira 409 legível', async () => {
    mockInsertCascade.mockRejectedValue(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }))

    await expect(createInstitution(input, 'setes_gamma')).rejects.toMatchObject({ statusCode: 409 })
    expect(mockRunMigrations).not.toHaveBeenCalled()
  })
})

describe('editInstitution — a passagem N → S pede o admin (AUTH.E7.P2)', () => {
  it('sem vínculo admin ativo nem convite admin pendente → 422 INSTITUTION_WITHOUT_ADMIN no campo active; nada provisionado nem gravado', async () => {
    await expect(editInstitution(2, { ...input, active: 'S' }, 501)).rejects.toMatchObject({
      statusCode: 422, code: 'INSTITUTION_WITHOUT_ADMIN', fields: [{ field: 'active', message: expect.any(String) }],
    })
    expect(mockHasAdmin).toHaveBeenCalledWith(2)
    expect(mockRunMigrations).not.toHaveBeenCalled()
    expect(mockUpdateCascade).not.toHaveBeenCalled()
  })

  it('com o admin (vínculo ativo ou convite pendente — o SELECT decide): provisiona o schema e grava', async () => {
    mockHasAdmin.mockResolvedValue(true)
    const order: string[] = []
    mockRunMigrations.mockImplementation(async () => { order.push('migrations') })
    mockUpdateCascade.mockImplementation(async () => { order.push('grava'); return { sourceKindChanged: false, defaultCategories: null } })

    await editInstitution(2, { ...input, active: 'S' }, 501)

    expect(order).toEqual(['migrations', 'grava'])
    expect(mockRunMigrations).toHaveBeenCalledWith('setes_alpha', { grantApp: true })   // AUTH.E7.P2.T3: o GRANT do schema novo
    expect(mockUpdateCascade).toHaveBeenCalledWith(2, { ...input, active: 'S' }, 501)
  })

  it('a regra é só da PASSAGEM: já ativo (S → S), inativar ou editar sem active não perguntam pelo admin', async () => {
    mockActivation.mockResolvedValue({ schemaName: 'setes_alpha', active: 'S' })
    await editInstitution(2, { ...input, active: 'S' })
    mockActivation.mockResolvedValue({ schemaName: 'setes_alpha', active: 'N' })
    await editInstitution(2, { ...input, active: 'N' })
    await editInstitution(2, input)

    expect(mockHasAdmin).not.toHaveBeenCalled()
    expect(mockUpdateCascade).toHaveBeenCalledTimes(3)
  })

  it('estabelecimento inexistente → 404 antes de qualquer conferência', async () => {
    mockExists.mockResolvedValue(false)
    await expect(editInstitution(9, { ...input, active: 'S' })).rejects.toMatchObject({ statusCode: 404 })
    expect(mockHasAdmin).not.toHaveBeenCalled()
  })
})

describe('institutionHasAdmin — o SELECT da ativação (só leitura, setes_central)', () => {
  const actual = jest.requireActual('../modules/institutions/institutions.repository') as typeof import('../modules/institutions/institutions.repository')
  const q = (pool as any).query as jest.Mock

  it('vínculo admin vivo: ativo OU convite pendente (convidado, nunca aceito, não retirado) da institution pedida', async () => {
    q.mockResolvedValueOnce([[{ 1: 1 }]])
    await expect(actual.institutionHasAdmin(2)).resolves.toBe(true)
    const [sql, params] = q.mock.calls[0]
    const flat = String(sql).replace(/\s+/g, ' ')
    expect(flat).toMatch(/^SELECT 1 FROM setes_central\.tb_institution_has_user WHERE tb_institution_id = \? AND kind = 'admin' AND deleted = 'N'/)
    expect(flat).toContain("AND (active = 'S' OR (invited_at IS NOT NULL AND accepted_at IS NULL AND invite_withdrawn_at IS NULL))")
    expect(params).toEqual([2])
    expect(flat).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i)
  })

  it('nenhuma linha → false', async () => {
    q.mockResolvedValueOnce([[]])
    await expect(actual.institutionHasAdmin(2)).resolves.toBe(false)
  })
})
