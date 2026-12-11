/// <reference types="jest" />
// CNPJ.E4.P2 (D-CJ4 + D-CJ36) — a conferência do boot do CHECK da chave do "manter a nota" (migration 089) em cada schema vivo. O NOME é
// o da 067: a conferência é do CORPO. O banco é um dublê; a prova contra o MariaDB está em scripts/prove-cnpj-e4-p2-checks.ts.
import fs from 'fs'
import path from 'path'
import {
  CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY, CANCEL_WAIVER_ACCESS_KEY_CLAUSE, cancelWaiverAccessKeyCheckProblem, assertCancelWaiverAccessKeyChecks,
} from '../shared/invoice/invoice-cancel-waiver-check'

/** O corpo da 089 como o MariaDB 10.4 o devolve (lido em banco descartável em 2026-12-11). */
const STORED_089 = "char_length(`access_key`) in (44,50) and `access_key` collate utf8mb4_bin regexp '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"
/** O corpo da 067 como está nos 5 schemas vivos (auditoria de 2026-12-11). */
const STORED_067 = "`access_key` regexp '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"

const SCHEMAS = [[{ s: 'setes_a' }, { s: 'setes_b' }]]

describe('@shared/invoice/invoice-cancel-waiver-check — conferência do boot (migration 089)', () => {
  it('o nome é o da 067 e o corpo é o da 089 (tamanho + forma binária)', () => {
    expect(CK_INVOICE_CANCEL_WAIVER_ACCESS_KEY).toBe('ck_invoice_cancel_waiver_access_key')
    expect(CANCEL_WAIVER_ACCESS_KEY_CLAUSE)
      .toBe("CHAR_LENGTH(`access_key`) IN (44, 50) AND `access_key` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{44}([0-9A-Z]{6})?$'")
  })

  it('o corpo da 089 em todo schema vivo: sobe, conta os schemas e procura PELO NOME na tabela de cada um', async () => {
    const q = { query: jest.fn().mockResolvedValueOnce(SCHEMAS).mockResolvedValue([[{ clause: STORED_089 }]]) }
    expect(await assertCancelWaiverAccessKeyChecks(q)).toBe('ck_invoice_cancel_waiver_access_key em 2 schema(s)')
    expect(q.query.mock.calls[0][0]).toContain("active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
    expect(q.query.mock.calls[1][0]).toContain("TABLE_NAME = 'tb_invoice_cancel_waiver'")
    expect(q.query.mock.calls[1][1]).toEqual(['setes_a', 'ck_invoice_cancel_waiver_access_key'])
    expect(q.query.mock.calls[2][1]).toEqual(['setes_b', 'ck_invoice_cancel_waiver_access_key'])
  })

  it('o corpo da 067 (mesmo nome, sem COLLATE nem tamanho) num schema: NÃO sobe — o nome sozinho não prova a 089', async () => {
    const q = { query: jest.fn().mockResolvedValueOnce(SCHEMAS)
      .mockResolvedValueOnce([[{ clause: STORED_089 }]]).mockResolvedValueOnce([[{ clause: STORED_067 }]]) }
    await expect(assertCancelWaiverAccessKeyChecks(q))
      .rejects.toThrow(/setes_b: tb_invoice_cancel_waiver com o CHECK ck_invoice_cancel_waiver_access_key de outra forma .* confira a migration 089/)
  })

  it.each([
    ['só o COLLATE, sem o tamanho (a chave seguida de \\n passaria)',
      "`access_key` collate utf8mb4_bin regexp '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"],
    ['com [0-9a-z]', "char_length(`access_key`) in (44,50) and `access_key` collate utf8mb4_bin regexp '^[0-9a-z]{44}([0-9a-z]{6})?$'"],
    ['com outro tamanho', "char_length(`access_key`) in (44,45,50) and `access_key` collate utf8mb4_bin regexp '^[0-9A-Z]{44}([0-9A-Z]{6})?$'"],
  ])('corpo de outra forma — %s: NÃO sobe', async (_label, clause) => {
    const q = { query: jest.fn().mockResolvedValueOnce([[{ s: 'setes_a' }]]).mockResolvedValueOnce([[{ clause }]]) }
    await expect(assertCancelWaiverAccessKeyChecks(q)).rejects.toThrow(/de outra forma/)
  })

  it('ausente num schema: NÃO sobe, e o erro diz o schema', async () => {
    const q = { query: jest.fn().mockResolvedValueOnce([[{ s: 'setes_a' }]]).mockResolvedValueOnce([[]]) }
    await expect(assertCancelWaiverAccessKeyChecks(q))
      .rejects.toThrow(/setes_a: tb_invoice_cancel_waiver sem o CHECK ck_invoice_cancel_waiver_access_key/)
  })

  it('a versão por schema (a prova em descartável) devolve o problema em vez de lançar', async () => {
    expect(await cancelWaiverAccessKeyCheckProblem({ query: jest.fn().mockResolvedValue([[{ clause: STORED_089 }]]) }, 'zz_tmp_cj4_c'))
      .toBeNull()
    expect(await cancelWaiverAccessKeyCheckProblem({ query: jest.fn().mockResolvedValue([[{ clause: STORED_067 }]]) }, 'zz_tmp_cj4_c'))
      .toMatch(/de outra forma/)
  })

  it('o server.ts confere no boot DEPOIS das migrations (a 089 roda nelas)', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const at = s.indexOf('await assertCancelWaiverAccessKeyChecks(pool)')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeGreaterThan(s.indexOf('await runMigrationsForAllInstitutions()'))
  })
})
