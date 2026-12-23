/// <reference types="jest" />
// MENU.E3.P6 (PM-42, SETES-APP#40) — a regra "tela só da Setes" sai do NOME do grupo padrão ('Super') e vira a marca própria da tela no
// catálogo central (`setes_central.tb_interface.vendor_only`, script central 89). Ficha:
// Vault/projetos/setes-api/SUBJECT/MENU/ficha-menu-e3-p6-marca-tela-da-setes.md (§5, Testes). O banco é um dublê; a prova contra o
// MariaDB está em scripts/prove-menu-e3-p6-vendor-only.ts.
import {
  VENDOR_ONLY_COLUMN, CK_INTERFACE_VENDOR_ONLY, INTERFACE_VENDOR_ONLY_CLAUSE, interfaceVendorOnlyProblem, assertInterfaceVendorOnly,
} from '../shared/catalog/vendor-only'
import { DELEGABLE_SUPER_INTERFACES } from '../shared/auth/delegable-interfaces'

/** A coluna como o MariaDB 10.4 a descreve depois do 89 (NOT NULL sem DEFAULT: COLUMN_DEFAULT nulo). */
const COLUMN_OK = { type: 'char', len: 1, coll: 'utf8mb4_general_ci', nullable: 'NO', dflt: null }
/** O corpo como o MariaDB 10.4 o devolve (palavras em minúsculas, literais intactos). */
const STORED = "`vendor_only` collate utf8mb4_bin in ('S','N')"
const DELEGABLE_OK = DELEGABLE_SUPER_INTERFACES.map(k => ({ k, v: 'S' }))

/** Dublê do banco: responde pela consulta (COLUMNS, CHECK_CONSTRAINTS, a leitura das delegáveis) e guarda as chamadas. */
function db(opts: { column?: Record<string, unknown> | null; checks?: Array<{ clause: string }>; delegable?: Array<{ k: string; v: string }> }) {
  const query = jest.fn(async (sql: string, _params?: unknown[]) => {
    if (/information_schema\.COLUMNS/.test(sql)) return [opts.column === null ? [] : [opts.column ?? COLUMN_OK]]
    if (/information_schema\.CHECK_CONSTRAINTS/.test(sql)) return [opts.checks ?? [{ clause: STORED }]]
    if (/FROM `[^`]+`\.tb_interface WHERE deleted = 'N' AND i18n_key IN/.test(sql)) return [opts.delegable ?? DELEGABLE_OK]
    throw new Error(`consulta inesperada no dublê: ${sql}`)
  })
  return { query }
}

describe('(g) a sonda do boot da marca (script 89) — @shared/catalog/vendor-only', () => {
  it('os nomes e o corpo são os que o 89 grava', () => {
    expect(VENDOR_ONLY_COLUMN).toBe('vendor_only')
    expect(CK_INTERFACE_VENDOR_ONLY).toBe('ck_interface_vendor_only')
    expect(INTERFACE_VENDOR_ONLY_CLAUSE).toBe("`vendor_only` COLLATE utf8mb4_bin IN ('S','N')")
  })

  it('na forma: sobe, e procura PELO NOME na tb_interface do schema pedido', async () => {
    const q = db({})
    expect(await assertInterfaceVendorOnly(q)).toMatch(/^ck_interface_vendor_only ok/)
    expect(q.query.mock.calls[0][1]).toEqual(['setes_central', 'vendor_only'])
    expect(q.query.mock.calls[1][1]).toEqual(['setes_central', 'ck_interface_vendor_only'])
    expect(q.query.mock.calls[2][0]).toContain('`setes_central`.tb_interface')
    expect(q.query.mock.calls[2][1]).toEqual([DELEGABLE_SUPER_INTERFACES])
  })

  it('o COLUMN_DEFAULT "NULL" em texto (forma antiga do information_schema) também é "sem DEFAULT"', async () => {
    expect(await interfaceVendorOnlyProblem(db({ column: { ...COLUMN_OK, dflt: 'NULL' } }), 'setes_central')).toBeNull()
  })

  it('sem a coluna: NÃO sobe, o erro manda aplicar o 89, e a leitura das delegáveis nem roda', async () => {
    const q = db({ column: null })
    await expect(assertInterfaceVendorOnly(q)).rejects.toThrow(
      /setes_central\.tb_interface sem a coluna vendor_only.*aplique o script sql\/89_interface_vendor_only_ddl\.sql em setes_central ANTES do setes-api/)
    expect(q.query).toHaveBeenCalledTimes(2)
  })

  it('com o DEFAULT ainda lá (o ato do 89 pela metade): NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ column: { ...COLUMN_OK, dflt: "'N'" } })))
      .rejects.toThrow(/com DEFAULT 'N' \(o ato do script 89 ficou pela metade\)/)
  })

  it('aceitando NULL: NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ column: { ...COLUMN_OK, nullable: 'YES' } }))).rejects.toThrow(/aceita NULL/)
  })

  it('de outro tipo ou outra colação: NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ column: { ...COLUMN_OK, type: 'varchar', len: 1 } }))).rejects.toThrow(/com outra forma/)
    await expect(assertInterfaceVendorOnly(db({ column: { ...COLUMN_OK, len: 2 } }))).rejects.toThrow(/com outra forma/)
    await expect(assertInterfaceVendorOnly(db({ column: { ...COLUMN_OK, coll: 'utf8mb4_bin' } }))).rejects.toThrow(/com outra forma/)
  })

  it('sem o CHECK: NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ checks: [] }))).rejects.toThrow(/sem o CHECK ck_interface_vendor_only/)
  })

  it('com o CHECK de outro corpo (sem o COLLATE binário, ou com outra caixa no literal): NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ checks: [{ clause: "`vendor_only` in ('S','N')" }] })))
      .rejects.toThrow(/CHECK ck_interface_vendor_only de outra forma/)
    await expect(assertInterfaceVendorOnly(db({ checks: [{ clause: "`vendor_only` collate utf8mb4_bin in ('s','n')" }] })))
      .rejects.toThrow(/CHECK ck_interface_vendor_only de outra forma/)
  })

  it('tela delegável (D-PV11) sem a marca: NÃO sobe', async () => {
    const delegable = DELEGABLE_SUPER_INTERFACES.map(k => ({ k, v: 'N' }))
    await expect(assertInterfaceVendorOnly(db({ delegable }))).rejects.toThrow(/tela delegável institution-interfaces sem a marca vendor_only = 'S'/)
  })

  it('tela delegável ausente ou excluída: NÃO sobe', async () => {
    await expect(assertInterfaceVendorOnly(db({ delegable: [] }))).rejects.toThrow(/tela delegável institution-interfaces ausente ou excluída/)
  })

  it('a prova em descartável passa o schema e a lista dela', async () => {
    const q = db({ delegable: [{ k: 'x', v: 'S' }] })
    expect(await interfaceVendorOnlyProblem(q, 'menu_e3p6_prova', ['x'])).toBeNull()
    expect(q.query.mock.calls[2][0]).toContain('`menu_e3p6_prova`.tb_interface')
    expect(q.query.mock.calls[2][1]).toEqual([['x']])
  })
})
