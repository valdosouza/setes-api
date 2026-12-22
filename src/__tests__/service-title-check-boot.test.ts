/// <reference types="jest" />
// setes-api:IBS.E9.P2, mudança 0b (D-IB125, D-IB126, D-IB146): o boot confere a view dos valores de IBS/CBS do fisco pelo leitor do núcleo
// (`fiscal-api/reading`, pacote 8.1.0), pela porta `@shared/fiscal-voice` (cerca A3 (b)). Driver falso: a view responde → o boot segue; recusa (sem view, sem coluna, sem GRANT) → falha ALTO
// com o nome da view. O server.ts chama a sonda (cerca de texto, como as outras sondas de view).
import fs from 'fs'
import path from 'path'
import { SERVICE_AUTHORITY_IBSCBS_VIEW } from 'fiscal-api/reading'
import { assertServiceAuthorityReadable } from '@shared/fiscal-voice'

const fakeQ = (answer: (sql: string) => Promise<unknown>) => {
  const sqls: string[] = []
  return { sqls, q: { query: jest.fn(async (sql: string) => { sqls.push(sql); return answer(sql) }) } as any }
}

describe('IBS.E9.P2 (0b) — boot: a view dos valores do fisco da NFS-e responde ao SELECT publicado', () => {
  const env = process.env.FISCAL_DB_NAME
  afterEach(() => { if (env === undefined) delete process.env.FISCAL_DB_NAME; else process.env.FISCAL_DB_NAME = env })

  it('a view responde → devolve o que conferiu; uma consulta só, sem linha (WHERE 1 = 0), pelo banco fiscal da configuração', async () => {
    process.env.FISCAL_DB_NAME = 'fiscal_api'
    const { q, sqls } = fakeQ(async () => [[], []])
    await expect(assertServiceAuthorityReadable(q)).resolves.toBe(`fiscal_api.${SERVICE_AUTHORITY_IBSCBS_VIEW} — conferida`)
    expect(sqls).toHaveLength(1)
    expect(sqls[0]).toContain(`\`fiscal_api\`.${SERVICE_AUTHORITY_IBSCBS_VIEW}`)
    expect(sqls[0]).toMatch(/WHERE 1 = 0$/)
  })

  it.each([
    ['sem GRANT', { code: 'ER_TABLEACCESS_DENIED_ERROR', errno: 1142 }],
    ['sem a view', { code: 'ER_NO_SUCH_TABLE', errno: 1146 }],
    ['sem uma coluna', { code: 'ER_BAD_FIELD_ERROR', errno: 1054 }],
  ])('%s → o boot FALHA ALTO com o nome da view e o código do erro, nunca o texto do banco', async (_c, e) => {
    process.env.FISCAL_DB_NAME = 'fiscal_api'
    const { q } = fakeQ(async () => { throw Object.assign(new Error('texto do banco que não pode vazar'), e) })
    const err = await assertServiceAuthorityReadable(q).then(() => null, (x: Error) => x)
    expect(err).not.toBeNull()
    expect(err!.message).toContain(`fiscal_api.${SERVICE_AUTHORITY_IBSCBS_VIEW}`)
    expect(err!.message).toContain(e.code)
    expect(err!.message).not.toContain('texto do banco')
  })

  it('o server.ts chama a sonda no boot, depois das outras views do fiscal_api e antes das migrations', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const at = server.indexOf('await assertServiceAuthorityReadable(pool)')
    expect(at).toBeGreaterThan(0)
    expect(server.indexOf('await assertVoidedRangesReadable(pool)')).toBeGreaterThan(0)
    expect(at).toBeGreaterThan(server.indexOf('await assertVoidedRangesReadable(pool)'))
    expect(at).toBeLessThan(server.indexOf('await runMigrationsForAllInstitutions()'))
  })
})
