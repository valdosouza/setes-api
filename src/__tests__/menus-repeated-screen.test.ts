/// <reference types="jest" />
// MENU.E3.P1 (PM-39 — template de menu, SETES-APP#26/#27/#31): o primeiro template põe a MESMA tela em mais de um módulo (Produtos em
// Vendas, Compras e Estoque). O menu repete a tela vinculada a mais de um módulo do cliente: cada ocorrência na posição do seu vínculo
// e com os mesmos botões — a tela tem UMA identidade no catálogo (rota, chave e permissões) e o vínculo só guarda presença e posição
// (parecer do guardião conceitual, prompt_organizacao_modulos_menus.md §5 A).
// O que NÃO muda: dentro do mesmo módulo a tela aparece uma vez só; a tela que está num módulo não volta no grupo padrão; a delegável
// do Super (D-PV11) e o catálogo do superusuário seguem sem repetição.
// O repositório é dublado (só o ARRANJO); QUAIS telas e QUAIS botões vêm do dublê da `vw_user_access` (costura A1 — `accessAnswer`).
// As duas cercas de texto do fim fixam o que o serviço espera das consultas: uma linha por vínculo, na ordem da posição do vínculo, e
// o grupo padrão sem a tela vinculada.
import fs from 'fs'
import path from 'path'
import pool from '../shared/db/connection'
import * as repo from '../modules/core/core.repository'
import { getMenus } from '../modules/core/core.service'
import { InstitutionPayload } from '../shared/types/express'
import { accessAnswer, AccessModel } from '../test-setup/access-model'

jest.mock('../modules/core/core.repository')
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn() } }))

const mockQuery        = (pool as any).query as jest.Mock
const mockModuleIfaces = repo.getModuleInterfaces         as jest.Mock
const mockUngrouped    = repo.getUngroupedInterfaces      as jest.Mock
const mockAllCentral   = repo.getAllCentralInterfaces     as jest.Mock
const mockDelegable    = repo.getDelegableSuperInterfaces as jest.Mock

const SUPER:       InstitutionPayload = { institutionId: 1, userId: 1, role: 'super', schemaName: 'setes_setes' }
const ADMIN_SETES: InstitutionPayload = { institutionId: 1, userId: 2, role: 'admin', schemaName: 'setes_setes' }
const ADMIN:       InstitutionPayload = { institutionId: 7, userId: 5, role: 'admin', schemaName: 'setes_acme' }
const REGULAR:     InstitutionPayload = { institutionId: 7, userId: 9, role: 'user',  schemaName: 'setes_acme' }

/** As telas do catálogo usadas aqui: chave → id e nome. */
const SCREENS = {
  orders:                   { id: 29, description: 'Pedidos' },
  products:                 { id: 31, description: 'Produtos' },
  providers:                { id: 12, description: 'Fornecedores' },
  customers:                { id: 9,  description: 'Clientes' },
  users:                    { id: 8,  description: 'Usuários' },
  'institution-interfaces': { id: 41, description: 'Telas contratadas' },   // a delegável do Super (D-PV11)
} as const
type ScreenKey = keyof typeof SCREENS
const IDS = Object.fromEntries(Object.entries(SCREENS).map(([k, s]) => [k, s.id])) as Record<ScreenKey, number>

/** Os módulos do cliente (`tb_module`), na ordem do menu. */
const MODULES = {
  1: { description: 'Vendas',  icon: 'store' },
  2: { description: 'Compras', icon: 'shopping_cart' },
  3: { description: 'Estoque', icon: 'inventory' },
} as const
type ModuleId = keyof typeof MODULES

/** Linha de VÍNCULO módulo × tela, como `getModuleInterfaces` devolve: uma por vínculo, na ordem do módulo e da posição do vínculo. */
const link = (moduleId: ModuleId, key: ScreenKey): repo.MenuInterfaceRow => ({
  moduleId, moduleDescription: MODULES[moduleId].description, moduleIcon: MODULES[moduleId].icon,
  interfaceId: SCREENS[key].id, interfaceDescription: SCREENS[key].description, i18nKey: key,
  buttonAction: null, imgIndex: null,
})
/** Linha de GRUPO PADRÃO (sem módulo), como as fontes `getUngroupedInterfaces`, `getDelegableSuperInterfaces` e `getAllCentralInterfaces`. */
const grouped = (group: string, key: ScreenKey): repo.MenuInterfaceRow => ({
  moduleId: null, moduleDescription: group, moduleIcon: null,
  interfaceId: SCREENS[key].id, interfaceDescription: SCREENS[key].description, i18nKey: key,
  buttonAction: null, imgIndex: null,
})

/** O arranjo do primeiro template (SETES-APP#31), na ordem em que a consulta devolve: Produtos é a 2ª de Vendas e a 1ª das outras duas. */
const TEMPLATE_LINKS = [
  link(1, 'orders'),   link(1, 'products'),
  link(2, 'products'), link(2, 'providers'),
  link(3, 'products'), link(3, 'customers'),
]

const CLIENT_CONTRACT = ['orders', 'products', 'providers', 'customers', 'users'] as const
let models: Record<string, AccessModel>             // `${userId}:${institutionId}` → o que as views dão
beforeEach(() => {
  jest.clearAllMocks()
  models = {
    '1:1': { profile: 'super', vendor: true, interfaceIds: IDS },
    '2:1': {
      profile: 'admin', vendor: true, contracted: ['orders', 'products'],
      granted: { 'institution-interfaces': ['VISUALIZAR'] }, interfaceIds: IDS,
    },
    '5:7': { profile: 'admin', contracted: CLIENT_CONTRACT, interfaceIds: IDS },
    '9:7': {
      profile: 'user', contracted: CLIENT_CONTRACT,
      granted: { products: ['VISUALIZAR', 'ALTERAR'], orders: ['VISUALIZAR'] }, interfaceIds: IDS,
    },
  }
  mockQuery.mockImplementation(async (sql: string, params: any[] = []) => {
    const a = accessAnswer(sql, params, (u, i) => models[`${u}:${i}`] ?? null)
    if (a) return [a, []]
    throw new Error(`SQL inesperado: ${sql}`)
  })
  mockModuleIfaces.mockResolvedValue([])
  mockUngrouped.mockResolvedValue([])
  mockAllCentral.mockResolvedValue([])
  mockDelegable.mockResolvedValue([])
})

const shape = (menus: Awaited<ReturnType<typeof getMenus>>) =>
  menus.map(m => [m.module.description, m.interfaces.map(i => i.i18nKey)])
const occurrences = (menus: Awaited<ReturnType<typeof getMenus>>, key: ScreenKey) =>
  menus.flatMap(m => m.interfaces.filter(i => i.i18nKey === key))

describe('MENU.E3.P1 — a tela vinculada a mais de um módulo do cliente aparece em cada um', () => {
  it('(a) administrador: Produtos em Vendas, Compras e Estoque aparece nos três, na posição de cada vínculo', async () => {
    mockModuleIfaces.mockResolvedValue(TEMPLATE_LINKS)

    const menus = await getMenus(ADMIN)
    expect(shape(menus)).toEqual([
      ['Vendas',  ['orders', 'products']],
      ['Compras', ['products', 'providers']],
      ['Estoque', ['products', 'customers']],
    ])
    expect(menus.map(m => m.module)).toEqual([
      { id: 1, description: 'Vendas',  icon: 'store' },
      { id: 2, description: 'Compras', icon: 'shopping_cart' },
      { id: 3, description: 'Estoque', icon: 'inventory' },
    ])
    // a MESMA tela nas três ocorrências: um id, uma chave, um nome
    expect(occurrences(menus, 'products').map(i => [i.id, i.i18nKey, i.description])).toEqual([
      [31, 'products', 'Produtos'], [31, 'products', 'Produtos'], [31, 'products', 'Produtos'],
    ])
  })

  it('(b) usuário comum: os botões da tela repetida são os mesmos em cada módulo; sem o VISUALIZAR ela não aparece em nenhum', async () => {
    mockModuleIfaces.mockResolvedValue(TEMPLATE_LINKS)

    const menus = await getMenus(REGULAR)
    // sem nada em Fornecedores e Clientes: Compras e Estoque ficam só com Produtos
    expect(shape(menus)).toEqual([
      ['Vendas',  ['orders', 'products']],
      ['Compras', ['products']],
      ['Estoque', ['products']],
    ])
    expect(occurrences(menus, 'products').map(i => i.privileges)).toEqual([
      ['ALTERAR', 'VISUALIZAR'], ['ALTERAR', 'VISUALIZAR'], ['ALTERAR', 'VISUALIZAR'],
    ])

    // VISUALIZAR dá o item: sem ele a tela some de TODOS os módulos (o ALTERAR sozinho não a mostra)
    models['9:7'] = { ...models['9:7'], granted: { products: ['ALTERAR'], orders: ['VISUALIZAR'] } }
    expect(shape(await getMenus(REGULAR))).toEqual([['Vendas', ['orders']]])
  })
})

describe('MENU.E3.P1 — o que não muda', () => {
  it('(c) dentro do mesmo módulo a tela aparece uma vez só', async () => {
    mockModuleIfaces.mockResolvedValue([link(1, 'orders'), link(1, 'products'), link(1, 'products')])

    expect(shape(await getMenus(ADMIN))).toEqual([['Vendas', ['orders', 'products']]])
  })

  it('(d) a tela que está num módulo não volta no grupo padrão', async () => {
    mockModuleIfaces.mockResolvedValue([link(1, 'products')])
    // a fonte do grupo padrão devolvendo a tela vinculada (a consulta real já a exclui — cerca (h)): o serviço também não a repete
    mockUngrouped.mockResolvedValue([grouped('Cadastros', 'products'), grouped('Sistema', 'users')])

    expect(shape(await getMenus(ADMIN))).toEqual([['Vendas', ['products']], ['Sistema', ['users']]])
  })

  it('(e) a delegável do Super que já está num módulo não volta no grupo dela (D-PV11)', async () => {
    // Estado só possível com a delegável FORA do grupo Super (o cenário do adversarial-pv11-gate): com ela no grupo Super a consulta
    // dos módulos a exclui e o cadastro de módulos a recusa.
    mockModuleIfaces.mockResolvedValue([link(1, 'orders'), link(1, 'institution-interfaces')])
    mockDelegable.mockResolvedValue([grouped('Sistema', 'institution-interfaces')])

    const menus = await getMenus(ADMIN_SETES)
    expect(shape(menus)).toEqual([['Vendas', ['orders', 'institution-interfaces']]])
    // os botões da delegável seguem sendo só o que o Super marcou
    expect(occurrences(menus, 'institution-interfaces').map(i => i.privileges)).toEqual([['VISUALIZAR']])
  })

  it('(f) superusuário: o catálogo central segue com cada tela uma vez', async () => {
    mockAllCentral.mockResolvedValue([
      grouped('Cadastros', 'products'), grouped('Sistema', 'users'), grouped('Cadastros', 'products'),
    ])

    expect(shape(await getMenus(SUPER))).toEqual([['Cadastros', ['products']], ['Sistema', ['users']]])
    expect(mockModuleIfaces).not.toHaveBeenCalled()
    expect(mockUngrouped).not.toHaveBeenCalled()
  })
})

describe('MENU.E3.P1 — o que o serviço espera das consultas de arranjo (cercas de texto)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../modules/core/core.repository.ts'), 'utf-8')
  /** Corpo da função até a chave que a fecha. Tolerante ao fim de linha: o arquivo sai em CRLF no checkout com `core.autocrlf`. */
  const bodyOf = (fn: string): string => {
    const start = source.indexOf(`export async function ${fn}(`)
    expect({ fn, found: start >= 0 }).toEqual({ fn, found: true })
    return source.slice(start).split(/\r?\n\}\r?\n/)[0]
  }

  it('(g) a consulta dos módulos devolve uma linha por vínculo, na ordem da posição do vínculo', () => {
    const body = bodyOf('getModuleInterfaces')
    // uma linha por vínculo (módulo × tela): nada que junte as ocorrências da mesma tela
    expect(body).not.toMatch(/\bDISTINCT\b/i)
    expect(body).not.toMatch(/\bGROUP\s+BY\b/i)
    // ordem do menu: o módulo (posição, id) e, dentro dele, a posição do VÍNCULO
    expect(body).toMatch(/ORDER BY COALESCE\(m\.position, 999999\), m\.id,\s+COALESCE\(mhi\.position, 999999\), i\.description/)
  })

  it('(h) a consulta do grupo padrão deixa de fora a tela com vínculo vivo em módulo vivo', () => {
    const body = bodyOf('getUngroupedInterfaces')
    expect(body).toMatch(new RegExp([
      'AND NOT EXISTS \\(SELECT 1 FROM \\\\`\\$\\{s\\}\\\\`\\.tb_module_has_interface mhi',
      'INNER JOIN \\\\`\\$\\{s\\}\\\\`\\.tb_module m2',
      "ON \\(m2\\.id = mhi\\.tb_module_id AND m2\\.deleted = 'N'\\)",
      'WHERE mhi\\.tb_interface_id = i\\.id',
      "AND mhi\\.active = 'S' AND mhi\\.deleted = 'N'\\)",
    ].join('\\s+')))
  })
})
