/// <reference types="jest" />
// D-PV2/D-PV7/D-PV8 (Valdo 2026-10-18 — prompt_privilegios_interfaces.md): o mapa REAL do gateway — quais módulos passam
// pela guarda por roteador, o privilégio de cada ato de processo e as exceções nomeadas. Cerca: rota nova com POST (onde os
// atos se escondem) precisa ser classificada aqui — criação (INSERIR pelo verbo) ou ato (`privilegeAct`).
import fs from 'fs'
import path from 'path'
import router from '../gateway/router'
import { listGatedRoutes, listGatedModules } from '../shared/auth/module-privilege-gate'
import {
  PRIVILEGE_INSERIR as I, PRIVILEGE_ALTERAR as A, PRIVILEGE_EXCLUIR as E, PRIVILEGE_IMPRIMIR as P, PRIVILEGE_FATURAR as F,
  PRIVILEGE_VISUALIZAR as V, PRIVILEGE_CANCELAR as C, PRIVILEGE_TRANSMITIR as T, PRIVILEGE_CONFIGURAR as CF, PRIVILEGE_CONSULTAR as CS,
  PRIVILEGE_CATALOGAR as CT,
} from '../shared/auth/privileges'

void router                                                     // montar o gateway registra as guardas

const rows = listGatedRoutes()
const at = (m: string, method: string, path: string) => {
  const r = rows.find(x => x.moduleKey === m && x.method === method && x.path === path)
  if (!r) throw new Error(`rota ausente: ${m} ${method} ${path}`)
  return [r.privilegeId, r.interfaces.join('|')]
}

describe('módulos sob a guarda por roteador', () => {
  it('as 28 telas do cliente (a 26ª é a merchandise, a 27ª a invoice-sequence-control — NFE.E1.P6, a 28ª a taxes-ibscbs — IBS.E10.P2) + a tela do Super delegável (D-PV11) — e só elas', () => {
    expect([...listGatedModules()].sort()).toEqual([
      'bank-accounts', 'bank-charge-agreements', 'bank-slips', 'carriers', 'cashier', 'categories', 'checks', 'collaborators',
      'contracts', 'customers', 'financial-plans', 'institution-interfaces', 'interface-configs', 'interface-fields', 'invoice-sequence-control', 'merchandise', 'order-returns', 'orders',
      'payment-types', 'price-lists', 'providers', 'salesmen', 'service-orders', 'service-tax-rules', 'services',
      'settlement-rules', 'settlements', 'tax-rules', 'taxes-ibscbs',
    ])
  })
  it('fora da guarda por NOME: core, erp, admin, entities, billing, geográficos, Super, perfil admin, modules, state-tax-rates', () => {
    for (const k of ['core', 'erp', 'admin', 'entities', 'billing', 'countries', 'states', 'cities', 'interfaces', 'privileges',
      'cfop', 'service-list', 'banks', 'institutions', 'users', 'establishment', 'modules', 'state-tax-rates']) {
      expect([k, listGatedModules().includes(k)]).toEqual([k, false])
    }
  })
})

describe('cerca do gateway: tudo que está MONTADO é guardado OU exceção nomeada (falha fechada por omissão)', () => {
  // Gate socrático da D-PV2: a lista dos 25 não pega o módulo NOVO montado sem `gatedModule` — esta lê o gateway.
  const EXCEPTIONS = new Set(['core', 'erp', 'admin', 'entities', 'billing', 'countries', 'states', 'cities', 'interfaces',
    'privileges', 'cfop', 'service-list', 'banks', 'institutions', 'users', 'modules', 'establishment', 'state-tax-rates'])
  const src = fs.readFileSync(path.join(__dirname, '..', 'gateway', 'router.ts'), 'utf8')
  const mounts = [...src.matchAll(/^\s*router\.use\(\s*'\/([a-z0-9-]+)'\s*,([^\r\n]*)\)/gm)].map(m => ({ key: m[1], rest: m[2] }))

  it('o gateway monta exatamente os guardados + as exceções nomeadas — nada fora das duas listas', () => {
    expect(mounts.length).toBeGreaterThan(40)
    // montagem escrita em mais de uma linha (ou fora do padrão) não escapa: todo `router.use(` do arquivo foi lido
    expect(mounts.length).toBe((src.match(/^\s*router\.use\(/gm) ?? []).length)
    const strays = mounts.filter(m => !EXCEPTIONS.has(m.key) && !/gatedModule\(\s*'([a-z0-9-]+)'/.test(m.rest))
    expect(strays.map(m => m.key)).toEqual([])
  })
  it('cada guardado monta com a SUA chave (a URL = a interface) e toda chave de `gatedModule` está montada', () => {
    for (const m of mounts) {
      const g = /gatedModule\(\s*'([a-z0-9-]+)'/.exec(m.rest)
      if (g) expect([m.key, g[1]]).toEqual([m.key, m.key])
    }
    expect([...listGatedModules()].sort()).toEqual(mounts.filter(m => /gatedModule\(/.test(m.rest)).map(m => m.key).sort())
  })
  it('o app monta em /api SÓ o gateway (nenhuma rota de tela pendurada em app.ts por fora da cerca)', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.ts'), 'utf8')
    const apiMounts = [...appSrc.matchAll(/app\.use\(\s*'(\/api[^']*)'\s*,\s*([A-Za-z]+)/g)].map(m => `${m[1]} ${m[2]}`)
    expect(apiMounts).toEqual(['/api authMiddleware', '/api featureFlagMiddleware', '/api rateLimitMiddleware', '/api apiRouter'])
  })
  it('D-PV11: só a tela do Super delegável usa a guarda DELEGADA (veredito da delegação, sem licença)', () => {
    const delegated = [...new Set(rows.filter(r => r.delegatedSuper).map(r => r.moduleKey))]
    expect(delegated).toEqual(['institution-interfaces'])
    expect(rows.filter(r => r.moduleKey === 'institution-interfaces').map(r => `${r.method} ${r.path} ${r.privilegeId}`).sort())
      .toEqual(['GET / 6', 'GET /:id 6'])      // AUTH.E7.P2 (D-AU25): a marca (PUT …/interfaces/:interfaceId, D-PV34) é gravada pela auth-api
  })
  it('exceção nomeada nunca é guardada por engano (as duas listas não se cruzam)', () => {
    expect(listGatedModules().filter(k => EXCEPTIONS.has(k))).toEqual([])
  })
})

describe('atos de processo (D-PV7) e rotina mensal/excluir OS (D-PV8)', () => {
  it.each([
    ['settlements', 'POST', '/', I], ['settlements', 'POST', '/reversal', E], ['settlements', 'PUT', '/bills/:orderId/:parcel/charge', A],
    ['bank-slips', 'POST', '/', I], ['bank-slips', 'POST', '/:id/settle', A], ['bank-slips', 'POST', '/:id/cancel', C],
    ['bank-slips', 'POST', '/:id/reverse', C], ['bank-slips', 'POST', '/:id/register', T], ['bank-slips', 'GET', '/:id/pdf', P],
    ['bank-slips', 'POST', '/batch-issue', I],                                                          // COB.E7.P1: emitir em lote = emitir
    ['bank-slips', 'POST', '/batch-register', T],                                                       // e registrar em lote = registrar
    ['bank-slips', 'POST', '/refresh', CS], ['bank-slips', 'POST', '/:id/refresh', CS], ['bank-slips', 'POST', '/:id/pay-sandbox', T],   // D-PV40
    ['checks', 'POST', '/:id/deposit', A], ['checks', 'POST', '/:id/discount', A], ['checks', 'POST', '/:id/return-refund', A],
    ['checks', 'POST', '/:id/return-good', A], ['checks', 'POST', '/:id/pay', A], ['checks', 'POST', '/:id/return', A],
    ['checks', 'POST', '/:id/reverse', C],
    ['cashier', 'POST', '/open', I], ['cashier', 'POST', '/:id/withdraw', A], ['cashier', 'POST', '/:id/close', A],
    ['service-orders', 'POST', '/monthly-run', F], ['service-orders', 'DELETE', '/:id', E],
    ['service-orders', 'POST', '/:id/invoice', F], ['service-orders', 'POST', '/batch-invoice', F],
    ['orders', 'DELETE', '/:id', E], ['order-returns', 'DELETE', '/:id', E],
    // D-PV21: todo ato sobre o DOCUMENTO ABERTO é ALTERAR (itens e negociação); INSERIR = abrir; EXCLUIR = apagar o documento
    ['orders', 'POST', '/:id/items', A], ['orders', 'PUT', '/:id/items/:itemId', A], ['orders', 'DELETE', '/:id/items/:itemId', A],
    ['orders', 'PUT', '/:id/negotiation', A], ['orders', 'GET', '/:id/negotiation', V],
    ['service-orders', 'POST', '/:id/items', A], ['service-orders', 'PUT', '/:id/items/:itemId', A], ['service-orders', 'DELETE', '/:id/items/:itemId', A],
    ['order-returns', 'PUT', '/:id/items/:itemId', A], ['order-returns', 'DELETE', '/:id/items/:itemId', A],
  ] as const)('%s %s %s → privilégio %i da própria tela', (m, method, path, pid) => {
    expect(at(m, method, path)).toEqual([pid, m])
  })

  it('canal API da conta bancária (inventário: "canal = A"): toda escrita = ALTERAR; as leituras = VISUALIZAR', () => {
    for (const [method, path] of [['PUT', '/:id/channel'], ['DELETE', '/:id/channel'], ['PUT', '/:id/channel/secrets'],
      ['DELETE', '/:id/channel/secrets'], ['POST', '/:id/channel/rotate-token'], ['POST', '/:id/channel/test'],
      ['PUT', '/:id/channel/webhook'], ['DELETE', '/:id/channel/webhook']]) {
      expect([method, path, ...at('bank-accounts', method, path)]).toEqual([method, path, A, 'bank-accounts'])
    }
    expect(at('bank-accounts', 'GET', '/:id/channel')).toEqual([V, 'bank-accounts'])
    expect(at('bank-accounts', 'GET', '/:id/channel/webhook')).toEqual([V, 'bank-accounts'])
  })
})

describe('outra interface e exceções nomeadas', () => {
  it('A-PV2: a aba Parceria (e a lista de apoio dela) confere a interface kind R `partnerships`', () => {
    expect(at('customers', 'GET', '/:id/partnership')).toEqual([V, 'partnerships'])
    expect(at('customers', 'PUT', '/:id/partnership')).toEqual([A, 'partnerships'])
    expect(at('customers', 'GET', '/collaborator-lookup')).toEqual([V, 'partnerships'])
  })
  it('A-PV8 → D-PV25: o VISUALIZAR do painel (ou da "Configurações Gerais" no painel dela) só deixa NAVEGAR — o PUT do valor é V na rota e CONFIGURAR na interface ALVO no service', () => {
    expect(at('interface-configs', 'GET', '/')).toEqual([V, 'interface-configs|general-configs'])
    const panel = rows.filter(r => r.moduleKey === 'interface-configs' && ['/:id', '/:id/:name'].includes(r.path))
    expect(panel.map(r => [r.method, r.privilegeId, r.dynamic, r.interfaces.join('|')])).toEqual([
      ['GET', V, true, 'interface-configs|general-configs'], ['PUT', V, true, 'interface-configs|general-configs'],
    ])
    // o ALTERAR dos painéis perdeu o consumidor (C1 — sai do catálogo no seed 68)
    expect(rows.filter(r => ['interface-configs', 'interface-fields'].includes(r.moduleKey) && r.privilegeId === A)).toEqual([])
  })
  it('D-PV2/A-PV6: as leituras de motor por chave e o override pessoal por chave são ABERTOS — e só elas', () => {
    const open = rows.filter(r => r.privilegeId === null).map(r => `${r.moduleKey} ${r.method} ${r.path}`).sort()
    expect(open).toEqual([
      'interface-configs GET /key/:moduleKey', 'interface-configs PUT /key/:moduleKey/:name', 'interface-fields GET /key/:moduleKey',
    ])
    // D-PV27: o reaplicar pede VISUALIZAR na guarda (chegar ao boleto); o privilégio do EFEITO é da política do controller
    expect(at('bank-slips', 'POST', '/:id/reapply')).toEqual([V, 'bank-slips'])
  })
  it('D-PV6 → D-PV25: salvar o campo configurável passa pela guarda com o VISUALIZAR do painel (navegar); o CONFIGURAR da interface ALVO é do service', () => {
    expect(at('interface-fields', 'PUT', '/:id/:fieldName')).toEqual([V, 'interface-fields'])
  })
})

describe('cerca: POST sem marcador = CRIAÇÃO (INSERIR pelo verbo) — rota nova tem de ser classificada aqui', () => {
  it('a lista fechada dos POST que valem INSERIR', () => {
    const creation = rows.filter(r => r.method === 'POST' && r.privilegeId === I).map(r => `${r.moduleKey} ${r.path}`).sort()
    expect(creation).toEqual([
      'bank-accounts /', 'bank-charge-agreements /', 'bank-slips /', 'bank-slips /batch-issue', 'carriers /', 'cashier /open', 'categories /',
      'collaborators /', 'contracts /', 'customers /', 'financial-plans /', 'merchandise /', 'order-returns /', 'orders /',
      'payment-types /', 'price-lists /', 'providers /', 'salesmen /', 'service-orders /',
      'service-tax-rules /', 'services /', 'settlement-rules /', 'settlements /', 'tax-rules /', 'taxes-ibscbs /',
    ])
  })
  it('D-PR33: as criações na central da mercadoria são ATO — CATALOGAR (10) na interface merchandise, não INSERIR pelo verbo — e só elas', () => {
    expect(rows.filter(r => r.privilegeId === CT).map(r => `${r.moduleKey} ${r.method} ${r.path} ${r.interfaces.join('|')}`).sort()).toEqual([
      'merchandise POST /brands merchandise', 'merchandise POST /measures merchandise', 'merchandise POST /packages merchandise',
    ])
  })
  it('todo privilégio exigido existe no catálogo de privilégios (1..12 — CATALOGAR 10 no seed 66; CONFIGURAR 11 e CONSULTAR 12 nascem no seed 68) e toda rota guardada tem um (exceto as abertas)', () => {
    for (const r of rows) {
      if (r.privilegeId === null) continue
      expect([r.moduleKey, r.method, r.path, [I, A, E, P, F, V, C, 8, T, CT, CF, CS].includes(r.privilegeId)])
        .toEqual([r.moduleKey, r.method, r.path, true])
    }
  })
})
