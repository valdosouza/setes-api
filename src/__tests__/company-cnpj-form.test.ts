/// <reference types="jest" />
// CNPJ.E4.P2 (D-CJ4/D-CJ31) — a conferência do boot do CHECK binário de forma do CNPJ no central (script 85) e a forma de corpo de CHECK
// que ela usa (`checkClauseForm`). O banco é um dublê; a prova contra o MariaDB está em scripts/prove-cnpj-e4-p2-checks.ts.
import fs from 'fs'
import path from 'path'
import { checkClauseForm } from '../shared/db/check-clause'
import {
  CK_COMPANY_CNPJ_FORM, COMPANY_CNPJ_FORM_CLAUSE, companyCnpjFormProblem, assertCompanyCnpjFormCheck,
} from '../shared/fiscal/company-cnpj-form'

/** O corpo como o MariaDB 10.4 o devolve (lido em banco descartável em 2026-12-11). */
const STORED = "`cnpj` collate utf8mb4_bin regexp '^[0-9A-Z]{12}[0-9]{2}$'"

const db = (rows: unknown[]) => ({ query: jest.fn().mockResolvedValue([rows]) })

describe('checkClauseForm — a forma do corpo, com os literais intactos', () => {
  it('o que o motor guarda e o que a migration escreveu têm a mesma forma', () => {
    expect(checkClauseForm(STORED)).toBe(checkClauseForm(COMPANY_CNPJ_FORM_CLAUSE))
    expect(checkClauseForm("char_length(`k`) in (44,50) and `k` collate utf8mb4_bin regexp '^[A-Z]$'"))
      .toBe(checkClauseForm("CHAR_LENGTH(`k`) IN (44, 50) AND `k` COLLATE utf8mb4_bin REGEXP '^[A-Z]$'"))
  })

  it('a caixa DENTRO do literal conta: [0-9a-z] não é [0-9A-Z]', () => {
    expect(checkClauseForm("`cnpj` collate utf8mb4_bin regexp '^[0-9a-z]{12}[0-9]{2}$'")).not.toBe(checkClauseForm(STORED))
  })

  it('o espaço DENTRO do literal conta, e a aspa escapada não fecha o literal', () => {
    expect(checkClauseForm("x = 'A B'")).toBe("x='A B'")
    expect(checkClauseForm("x = 'it''s AB' AND Y")).toBe("x='it''s AB'andy")
  })

  it("a aspa como o MariaDB a reimprime (\\') não fecha o literal: a caixa depois dela segue contando", () => {
    // `k` <> 'it''s' no DDL volta do information_schema como `k` <> 'it\'s' (lido em banco descartável em 2026-12-11)
    expect(checkClauseForm("`k` <> 'it\\'s AB'")).toBe("k<>'it\\'s AB'")
    expect(checkClauseForm("`k` collate utf8mb4_bin regexp 'x\\'[A-Z]{2}'"))
      .not.toBe(checkClauseForm("`k` collate utf8mb4_bin regexp 'x\\'[a-z]{2}'"))
    expect(checkClauseForm("`k` <> 'x\\\\' AND Y")).toBe("k<>'x\\\\'andy")
  })

  it('sem o COLLATE binário a forma é outra (o corpo da 067 não passa por igual)', () => {
    expect(checkClauseForm("`cnpj` regexp '^[0-9A-Z]{12}[0-9]{2}$'")).not.toBe(checkClauseForm(STORED))
  })
})

describe('@shared/fiscal/company-cnpj-form — conferência do boot (script 85)', () => {
  it('o nome é o contrato com o setes-sync e o corpo é o do script 85', () => {
    expect(CK_COMPANY_CNPJ_FORM).toBe('ck_company_cnpj_form')
    expect(COMPANY_CNPJ_FORM_CLAUSE).toBe("`cnpj` COLLATE utf8mb4_bin REGEXP '^[0-9A-Z]{12}[0-9]{2}$'")
  })

  it('presente com o corpo que o motor devolve: sobe, e procura PELO NOME na tb_company do schema pedido', async () => {
    const q = db([{ clause: STORED }])
    expect(await assertCompanyCnpjFormCheck(q)).toBe('ck_company_cnpj_form ok')
    expect(q.query.mock.calls[0][0]).toContain("TABLE_NAME = 'tb_company'")
    expect(q.query.mock.calls[0][1]).toEqual(['setes_central', 'ck_company_cnpj_form'])
  })

  it('ausente: NÃO sobe, e o erro manda aplicar o script 85 antes do setes-api', async () => {
    await expect(assertCompanyCnpjFormCheck(db([])))
      .rejects.toThrow(/setes_central\.tb_company sem o CHECK ck_company_cnpj_form — aplique o script sql\/85_company_cnpj_form_ddl\.sql em setes_central ANTES do setes-api/)
  })

  it.each([
    ['sem o COLLATE (a minúscula passaria)', "`cnpj` regexp '^[0-9A-Z]{12}[0-9]{2}$'"],
    ['com [0-9a-z] (só a minúscula passaria)', "`cnpj` collate utf8mb4_bin regexp '^[0-9a-z]{12}[0-9]{2}$'"],
    ['com o sentinela tolerado (D-CJ5, revogada pela D-CJ31)', "`cnpj` collate utf8mb4_bin regexp '^[0-9A-Z]{12}[0-9]{2}$' or `cnpj` = '0'"],
  ])('homônimo de outra forma — %s: NÃO sobe', async (_label, clause) => {
    await expect(assertCompanyCnpjFormCheck(db([{ clause }]))).rejects.toThrow(/de outra forma/)
  })

  it('a versão por schema (a prova em descartável) devolve o problema em vez de lançar', async () => {
    expect(await companyCnpjFormProblem(db([{ clause: STORED }]), 'zz_tmp_cj4_x')).toBeNull()
    expect(await companyCnpjFormProblem(db([]), 'zz_tmp_cj4_x')).toBe('zz_tmp_cj4_x.tb_company sem o CHECK ck_company_cnpj_form')
  })

  it('o server.ts confere no boot ANTES das migrations, depois de provar que o motor aplica CHECK', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const at = s.indexOf('await assertCompanyCnpjFormCheck(migrationPool())')   // AUTH.E7.P4 (PM-57): pela conta de migração
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeGreaterThan(s.indexOf('await assertCheckConstraintsEnforced()'))
    expect(at).toBeLessThan(s.indexOf('await runMigrationsForAllInstitutions()'))
  })
})
