/// <reference types="jest" />
// MENU.E3.P6 (PM-42, SETES-APP#40) — a regra "tela só da Setes" sai do NOME do grupo padrão ('Super') e vira a marca própria da tela no
// catálogo central (`setes_central.tb_interface.vendor_only`, script central 89). Ficha:
// Vault/projetos/setes-api/SUBJECT/MENU/ficha-menu-e3-p6-marca-tela-da-setes.md (§5, Testes). O banco é um dublê; a prova contra o
// MariaDB está em scripts/prove-menu-e3-p6-vendor-only.ts.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))

import pool from '../shared/db/connection'
import { getModuleInterfaces, getUngroupedInterfaces, getDelegableSuperInterfaces } from '../modules/core/core.repository'
import { listEligibleInterfaces, findIneligibleInterfaceIds } from '../modules/modules/modules.repository'
import { listInterfacesWithGrant } from '../shared/institution-interfaces'
import { isMenuScreen } from '../shared/auth/privilege-catalog'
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

// ---------------------------------------------------------------------------------------------------------------------------------
// (a)–(f): os leitores deixam a tela da Setes de fora pela MARCA, e não mais pelo nome do grupo padrão (T3).
// O dublê do pool guarda o SQL e os parâmetros (molde: institution-interfaces-d-pv34.test.ts:79-84).
// ---------------------------------------------------------------------------------------------------------------------------------

const poolQuery = (pool as any).query as jest.Mock
const CLIENT = "i.vendor_only = 'N'"
const VENDOR = "i.vendor_only = 'S'"
/** A cláusula WHERE do SQL (do 1º WHERE até o ORDER BY), sem quebras — onde a regra decide. */
const whereOf = (sql: string) => {
  const at = sql.search(/\bWHERE\b/)
  const end = sql.search(/\bORDER BY\b/)
  return sql.slice(at, end === -1 ? undefined : end).replace(/\s+/g, ' ')
}
const lastSql = () => String(poolQuery.mock.calls[poolQuery.mock.calls.length - 1][0])
const lastParams = () => poolQuery.mock.calls[poolQuery.mock.calls.length - 1][1]

beforeEach(() => { poolQuery.mockReset(); poolQuery.mockResolvedValue([[]]) })

describe('(a) o menu do cliente: a tela da Setes fica de fora pela marca', () => {
  it.each([
    ['getModuleInterfaces', () => getModuleInterfaces('setes_alpha')],
    ['getUngroupedInterfaces', () => getUngroupedInterfaces('setes_alpha')],
  ])('%s filtra por vendor_only = N, e a cláusula WHERE não cita group_default', async (_n, run) => {
    await run()
    const where = whereOf(lastSql())
    expect(where).toContain(CLIENT)
    expect(where).not.toMatch(/group_default/)
  })
})

describe('(b) o cadastro de módulos: só tela do cliente é elegível, pela marca (as duas ramas, com e sem licença)', () => {
  it.each([
    ['listEligibleInterfaces com licença', () => listEligibleInterfaces('setes_alpha', 7)],
    ['listEligibleInterfaces sem licença (super)', () => listEligibleInterfaces('setes_alpha', 7, true)],
    ['findIneligibleInterfaceIds com licença', () => findIneligibleInterfaceIds('setes_alpha', 7, [1, 2])],
    ['findIneligibleInterfaceIds sem licença (super)', () => findIneligibleInterfaceIds('setes_alpha', 7, [1, 2], true)],
  ])('%s', async (_n, run) => {
    await run()
    const where = whereOf(lastSql())
    expect(where).toContain(CLIENT)
    expect(where).not.toMatch(/group_default/)
    expect(JSON.stringify(lastParams())).not.toMatch(/Super/)
  })
})

describe('(c) o "vendável" da porta delegada lê a marca, sem parâmetro Super', () => {
  it('listInterfacesWithGrant(sellableOnly)', async () => {
    await listInterfacesWithGrant('setes_alpha', 7, { sellableOnly: true })
    const where = whereOf(lastSql())
    expect(where).toMatch(/i\.kind IN \('T', 'R'\)/)
    expect(where).toContain(CLIENT)
    expect(where).not.toMatch(/group_default/)
    expect(lastParams()).toEqual([7])
  })

  it('sem sellableOnly (a porta do Super) não filtra nada', async () => {
    await listInterfacesWithGrant('setes_alpha', 7)
    expect(whereOf(lastSql())).not.toMatch(/vendor_only|group_default/)
    expect(lastParams()).toEqual([7])
  })
})

describe('(d) a tela delegável (D-PV11) só vem se for da Setes', () => {
  it('getDelegableSuperInterfaces exige vendor_only = S', async () => {
    await getDelegableSuperInterfaces(['institution-interfaces'])
    expect(whereOf(lastSql())).toContain(VENDOR)
  })
})

describe('(e) trocar o grupo padrão de uma tela não muda quem a vê', () => {
  /** O catálogo do dublê: telas vivas, de tipo T e sem módulo (os outros filtros da WHERE o dublê ignora). */
  const CATALOG = [
    { interfaceId: 1, moduleDescription: 'Vendas', i18nKey: 'tela-a', vendorOnly: 'S' },   // da Setes, rotulada "Vendas"
    { interfaceId: 2, moduleDescription: 'Super',  i18nKey: 'tela-b', vendorOnly: 'N' },   // do cliente, rotulada "Super"
  ]
  beforeEach(() => {
    poolQuery.mockImplementation(async (sql: string) => {
      const where = whereOf(sql)
      if (where.includes(CLIENT)) return [CATALOG.filter(r => r.vendorOnly === 'N')]
      if (where.includes("COALESCE(i.group_default, '') <> 'Super'")) return [CATALOG.filter(r => r.moduleDescription !== 'Super')]
      throw new Error(`o dublê não reconhece a regra desta WHERE: ${where}`)
    })
  })

  it('o grupo padrão do cliente traz a tela do cliente rotulada "Super" e não traz a da Setes rotulada "Vendas"', async () => {
    const rows = await getUngroupedInterfaces('setes_alpha')
    expect(rows.map(r => r.i18nKey)).toEqual(['tela-b'])
  })
})

describe('(f) isMenuScreen: tela do menu do CLIENTE = tipo T e marca N (o grupo não decide)', () => {
  it('pela marca', () => {
    expect([isMenuScreen('T', 'N'), isMenuScreen('t', 'n'), isMenuScreen(null, 'N'), isMenuScreen('T', null)]).toEqual([true, true, true, true])
    expect([isMenuScreen('T', 'S'), isMenuScreen('T', 's'), isMenuScreen('R', 'N')]).toEqual([false, false, false])
  })
})
