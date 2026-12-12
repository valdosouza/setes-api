/// <reference types="jest" />
// IBS.E10.P2 — a peça @shared/taxes-ibscbs: a conferência do boot dos três CHECK da migration 090 (NOME e CORPO, PADROES §11 regra 11
// (f)), a conversão do percentual de diferimento pelo motor (Q-CLS14 (b); A-CLS4) e o SQL da leitura travante e da contagem das regras
// ligadas. O banco é um dublê; a prova contra o MariaDB está em scripts/prove-090-taxes-ibscbs.ts.
import fs from 'fs'
import path from 'path'
import {
  TAXES_IBSCBS_CHECKS, taxesIbscbsCheckProblems, assertTaxesIbscbsChecks, deferralRateText, DEFERRAL_TAXES,
  lockLiveTaxesIbscbs, countLinkedRules,
} from '../shared/taxes-ibscbs'

/** Os corpos como o MariaDB 10.4 os devolve (lidos em banco descartável pela prova da 090 em 2026-12-12). */
const STORED = [
  { t: 'tb_taxes_ibscbs', n: 'ck_taxes_ibscbs_code', clause: "`classification_code` regexp '^[0-9]{6}$'" },
  { t: 'tb_taxes_ibscbs_deferral', n: 'ck_taxes_ibscbs_deferral_tax', clause: "`tax` collate utf8mb4_bin in ('U','M','C')" },
  { t: 'tb_taxes_ibscbs_deferral', n: 'ck_taxes_ibscbs_deferral_rate', clause: '`rate` > 0 and `rate` <= 100' },
]
const with_ = (n: string, clause: string) => STORED.map(r => (r.n === n ? { ...r, clause } : r))
const SCHEMAS = [[{ s: 'setes_a' }, { s: 'setes_b' }]]

describe('@shared/taxes-ibscbs — os CHECK da 090 no boot', () => {
  it('os nomes e os corpos são os que a 090 escreve', () => {
    expect(TAXES_IBSCBS_CHECKS).toEqual([
      ['tb_taxes_ibscbs', 'ck_taxes_ibscbs_code', "`classification_code` REGEXP '^[0-9]{6}$'"],
      ['tb_taxes_ibscbs_deferral', 'ck_taxes_ibscbs_deferral_tax', "`tax` COLLATE utf8mb4_bin IN ('U', 'M', 'C')"],
      ['tb_taxes_ibscbs_deferral', 'ck_taxes_ibscbs_deferral_rate', '`rate` > 0 AND `rate` <= 100'],
    ])
    const migration = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'sql', '090_taxes_ibscbs.sql'), 'utf8')
    for (const [, name, clause] of TAXES_IBSCBS_CHECKS) expect(migration).toContain(`CONSTRAINT \`${name}\` CHECK (${clause})`)
  })

  it('os três presentes com o corpo da 090 em todo schema vivo: sobe e conta', async () => {
    const q = { query: jest.fn().mockResolvedValueOnce(SCHEMAS).mockResolvedValue([STORED]) }
    expect(await assertTaxesIbscbsChecks(q)).toBe('3 CHECK(s) em 2 schema(s)')
    expect(q.query.mock.calls[0][0]).toContain("active = 'S' AND deleted = 'N' AND schema_name IS NOT NULL")
    expect(q.query.mock.calls[1][0]).toContain("TABLE_NAME IN ('tb_taxes_ibscbs', 'tb_taxes_ibscbs_deferral')")
    expect(q.query.mock.calls[1][1]).toEqual(['setes_a'])
    expect(q.query.mock.calls[2][1]).toEqual(['setes_b'])
  })

  it('ausente num schema: NÃO sobe, e o erro diz o schema, a tabela e o nome', async () => {
    const q = { query: jest.fn().mockResolvedValueOnce(SCHEMAS).mockResolvedValueOnce([STORED])
      .mockResolvedValueOnce([STORED.filter(r => r.n !== 'ck_taxes_ibscbs_deferral_tax')]) }
    await expect(assertTaxesIbscbsChecks(q))
      .rejects.toThrow(/setes_b: tb_taxes_ibscbs_deferral sem o CHECK ck_taxes_ibscbs_deferral_tax .* confira a migration 090/)
  })

  it.each([
    ['tributo sem o COLLATE binário (u passaria por U)', 'ck_taxes_ibscbs_deferral_tax', "`tax` in ('U','M','C')"],
    ['tributo com outro domínio', 'ck_taxes_ibscbs_deferral_tax', "`tax` collate utf8mb4_bin in ('U','M','C','X')"],
    ['percentual aceitando zero', 'ck_taxes_ibscbs_deferral_rate', '`rate` >= 0 and `rate` <= 100'],
    ['percentual sem teto', 'ck_taxes_ibscbs_deferral_rate', '`rate` > 0'],
    ['código com outra forma', 'ck_taxes_ibscbs_code', "`classification_code` regexp '^[0-9]{5,6}$'"],
  ])('corpo de outra forma — %s: NÃO sobe', async (_label, name, clause) => {
    const q = { query: jest.fn().mockResolvedValueOnce([[{ s: 'setes_a' }]]).mockResolvedValueOnce([with_(name, clause)]) }
    await expect(assertTaxesIbscbsChecks(q)).rejects.toThrow(new RegExp(`setes_a: \\w+ com o CHECK ${name} de outra forma`))
  })

  it('a versão por schema (a prova em descartável) devolve os problemas em vez de lançar', async () => {
    expect(await taxesIbscbsCheckProblems({ query: jest.fn().mockResolvedValue([STORED]) }, 'zz_tmp_e10_c')).toEqual([])
    expect(await taxesIbscbsCheckProblems({ query: jest.fn().mockResolvedValue([[]]) }, 'zz_tmp_e10_c')).toHaveLength(3)
  })

  it('o server.ts confere no boot DEPOIS das migrations (a 090 roda nelas)', () => {
    const s = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8')
    const at = s.indexOf('await assertTaxesIbscbsChecks(pool)')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeGreaterThan(s.indexOf('await runMigrationsForAllInstitutions()'))
    expect(at).toBeGreaterThan(s.indexOf('await assertCancelWaiverAccessKeyChecks(pool)'))   // a linha vem depois da 089
  })
})

describe('@shared/taxes-ibscbs — o percentual de diferimento (A-CLS4, Q-CLS14 (b))', () => {
  it('os tributos são as letras do banco', () => {
    expect(DEFERRAL_TAXES).toEqual(['U', 'M', 'C'])
  })

  it.each([
    ['8.5', '8.5000'], ['8,5', '8.5000'], [8.5, '8.5000'], ['100', '100.0000'], [100, '100.0000'], ['0.0001', '0.0001'],
    [' 33.3333 ', '33.3333'], ['008.50', '8.5000'], [0.1 + 0.2, '0.3000'],
  ])('%p é aceito como %p (sem ponto flutuante)', (value, expected) => {
    expect(deferralRateText(value)).toBe(expected)
  })

  it.each([
    ['zero (sem linha — o zero nunca é gravado)', '0'], ['zero com casas', '0.0000'], ['zero número', 0],
    ['acima de 100', '100.0001'], ['acima de 100 (número)', 101], ['5 casas', '8.12345'], ['negativo', '-1'], ['negativo número', -1],
    ['número minúsculo que viraria 0%', 1e-11], ['notação científica em texto', '1e2'], ['vazio', ''], ['texto qualquer', 'abc'],
    ['NaN', NaN], ['Infinity', Infinity], ['null', null], ['undefined', undefined], ['booleano', true], ['objeto', {}],
    ['milhar com separador', '1.000,5'],
  ])('recusa %s', (_label, value) => {
    expect(deferralRateText(value)).toBeNull()
  })
})

describe('@shared/taxes-ibscbs — leitura travante e contagem das regras ligadas', () => {
  it('a leitura travante pega só o registro VIVO da institution, com LOCK IN SHARE MODE', async () => {
    const q = { query: jest.fn().mockResolvedValue([[{ id: 4, classification_code: '000001' }]]) }
    expect(await lockLiveTaxesIbscbs(q, 'setes_x', 98, 4)).toEqual({ id: 4, classificationCode: '000001' })
    const [sql, params] = q.query.mock.calls[0]
    expect(sql.replace(/\s+/g, ' ')).toBe(
      "SELECT id, classification_code FROM `setes_x`.tb_taxes_ibscbs WHERE id = ? AND tb_institution_id = ? AND deleted = 'N' LOCK IN SHARE MODE")
    expect(params).toEqual([4, 98])
  })

  it('inexistente, excluído ou de outro estabelecimento: null', async () => {
    expect(await lockLiveTaxesIbscbs({ query: jest.fn().mockResolvedValue([[]]) }, 'setes_x', 98, 4)).toBeNull()
  })

  it('a contagem: regras VIVAS do estabelecimento que apontam para o registro', async () => {
    const q = { query: jest.fn().mockResolvedValue([[{ n: 3 }]]) }
    expect(await countLinkedRules(q, 'setes_x', 98, 4)).toBe(3)
    const [sql, params] = q.query.mock.calls[0]
    expect(sql.replace(/\s+/g, ' ')).toBe(
      "SELECT COUNT(*) AS n FROM `setes_x`.tb_tax_rule WHERE tb_taxes_ibscbs_id = ? AND tb_institution_id = ? AND deleted = 'N'")
    expect(params).toEqual([4, 98])
    expect(await countLinkedRules({ query: jest.fn().mockResolvedValue([[{ n: '0' }]]) }, 'setes_x', 98, 4)).toBe(0)
  })
})
