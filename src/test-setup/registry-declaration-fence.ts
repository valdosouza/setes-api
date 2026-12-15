// A CONFERÊNCIA código × declaração da auth-api (setes-api:AUTH.E7.P2.T7 — D-AU38, D-AU39, D-AU41). Mora em `src/test-setup/` porque o
// jest trata qualquer .ts de `__tests__` como suíte; PURA (o código já vem lido pelas varreduras de `privilege-fence.ts` e pela tabela do
// roteador), para as sondas da cerca provarem que ela morde sem tocar o pacote instalado. Molde: `auth-api src/registry/
// declaration-compare.ts` (`declarationProblems`, `routerPairs`) e `src/registry/declaration.ts` (`declarationFormProblems`) @ v0.6.0, com
// UMA diferença: aqui só se leem o setes-api, a nfse-api e o setes-app — o consumidor `nfe` é conferido pela cerca da auth-api, que lê a
// nfe-api (`registry-declaration-fence.fence.test.ts` de lá).
import type { GatedRoute } from '../shared/auth/module-privilege-gate'
import {
  PRIVILEGE_ID, PRIVILEGE_CONSUMERS, CONFIGURE_PRIVILEGE, INTERFACE_KEY_PATTERN, PrivilegeConsumer, PrivilegeName, ConsumedPrivilege,
  ReservedPrivilege, pairKey, canonicalKey, privilegeNameById,
} from '../shared/auth/privilege-catalog'
import type { FoundPair } from './privilege-fence'

/** O que a conferência lê de uma declaração (a do pacote, ou uma sonda mudada). */
export interface DeclarationShape {
  consumed: readonly ConsumedPrivilege[]
  reserved: readonly ReservedPrivilege[]
  appRouteKeys: readonly string[]
}

/** Os consumidores que ESTA cerca lê (o `nfe` fica com a cerca da auth-api). */
export const FENCE_CONSUMERS: readonly PrivilegeConsumer[] = Object.freeze(['api', 'nfse', 'app'] as PrivilegeConsumer[])

/** O prefixo do site dos pares da guarda POR ROTEADOR — a marca que a regra da `absentBy` procura. */
export const ROUTER_SITE = 'guarda por roteador (D-PV2)'

/**
 * Os pares da guarda POR ROTEADOR (D-PV2), da MESMA tabela que ela usa (`listGatedRoutes()` — D-PV14): cada rota com privilégio dá
 * (interface, verbo) para cada interface que pode conferir (dinâmica = todas as possíveis); `openRoute` (privilégio nulo) fica fora; id
 * fora do vocabulário não vira par (`routesOutsideVocabulary` reprova a rota). Era o `routerConsumedPrivileges` do catálogo, que
 * MONTAVA o conjunto operado; agora só alimenta a conferência.
 */
export function routerPairs(routes: readonly GatedRoute[]): FoundPair[] {
  const out: FoundPair[] = []
  for (const r of routes) {
    if (r.privilegeId === null) continue
    const privilege = privilegeNameById(r.privilegeId)
    if (!privilege) continue
    const site = `${ROUTER_SITE}: ${r.method} /api/${r.moduleKey}${r.path === '/' ? '' : r.path}`
    for (const k of r.interfaces) out.push({ interface: k, privilege, consumer: 'api', site })
  }
  return out
}

/** As rotas cujo privilégio não está no vocabulário (a tabela só usa verbos do catálogo). */
export function routesOutsideVocabulary(routes: readonly GatedRoute[]): string[] {
  return routes.filter(r => r.privilegeId !== null && !privilegeNameById(r.privilegeId))
    .map(r => `${r.moduleKey} ${r.method} ${r.path} → ${r.privilegeId}`)
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

/** O motivo de um reservado: ≥ 20 caracteres e a decisão (a regra que a auth-api copiou desta cerca — D-PV51). */
export const RESERVED_REASON_FORM = /D-PV\d+|A-PV\d+/

/**
 * A FORMA da declaração (vazio = serve): chave canônica (D-PV42), verbo do vocabulário, consumidores do conjunto fechado sem repetir,
 * o "onde", a marca `absentBy` com motivo, o `derivedBy` só no CONFIGURAR consumido só pelo app e citando a D-AU29 (D-AU39 — o boot
 * deixa de EXIGIR o par derivado: num par de guarda ele esconderia um par faltando), par sem repetir, reservado com o motivo e nunca
 * operado, as chaves de rota na forma e sem repetir.
 */
export function declarationFormProblems(decl: DeclarationShape): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  decl.consumed.forEach((c, i) => {
    const at = `consumed[${i}] ${c?.interface}|${c?.privilege}`
    if (!isText(c?.interface) || !INTERFACE_KEY_PATTERN.test(c.interface)) out.push(`${at}: chave fora da forma (D-PV42)`)
    if (!(c?.privilege in PRIVILEGE_ID)) out.push(`${at}: verbo fora do vocabulário`)
    const cons = Array.isArray(c?.consumers) ? c.consumers : []
    if (cons.length === 0 || cons.some(x => !PRIVILEGE_CONSUMERS.includes(x)) || new Set(cons).size !== cons.length) {
      out.push(`${at}: consumidores vazios, repetidos ou fora de ${PRIVILEGE_CONSUMERS.join('/')}`)
    }
    if (!isText(c?.where)) out.push(`${at}: sem o "onde"`)
    if (c?.absentBy !== undefined && (!isText(c.absentBy) || c.absentBy.trim().length < 20)) out.push(`${at}: "ausente por decisão" sem motivo`)
    if (c?.derivedBy !== undefined && (c.privilege !== CONFIGURE_PRIVILEGE || cons.length !== 1 || cons[0] !== 'app' ||
      !isText(c.derivedBy) || !/D-AU29/.test(c.derivedBy))) {
      out.push(`${at}: "derivado" só no CONFIGURAR consumido só pelo app, com o motivo citando a D-AU29 (D-AU39)`)
    }
    if (isText(c?.interface) && c?.privilege in PRIVILEGE_ID) {
      const k = pairKey(canonicalKey(c.interface), PRIVILEGE_ID[c.privilege])
      if (seen.has(k)) out.push(`${at}: par repetido`)
      seen.add(k)
    }
  })
  const seenReserved = new Set<string>()
  decl.reserved.forEach((r, i) => {
    const at = `reserved[${i}] ${r?.interface}|${r?.privilege}`
    if (!isText(r?.interface) || !INTERFACE_KEY_PATTERN.test(r.interface)) out.push(`${at}: chave fora da forma (D-PV42)`)
    if (!(r?.privilege in PRIVILEGE_ID)) out.push(`${at}: verbo fora do vocabulário`)
    if (!isText(r?.reason) || r.reason.trim().length < 20 || !RESERVED_REASON_FORM.test(r.reason)) out.push(`${at}: reservado sem o motivo com a decisão (D-PV51)`)
    if (isText(r?.interface) && r?.privilege in PRIVILEGE_ID) {
      const k = pairKey(canonicalKey(r.interface), PRIVILEGE_ID[r.privilege])
      if (seen.has(k)) out.push(`${at}: reservado e operado ao mesmo tempo (tirar a marca)`)
      if (seenReserved.has(k)) out.push(`${at}: reservado repetido`)
      seenReserved.add(k)
    }
  })
  const keys = new Set<string>()
  decl.appRouteKeys.forEach((k, i) => {
    if (!isText(k) || !INTERFACE_KEY_PATTERN.test(k)) out.push(`appRouteKeys[${i}] ${k}: chave fora da forma (D-PV42)`)
    if (keys.has(k)) out.push(`appRouteKeys[${i}] ${k}: repetida`)
    keys.add(k)
  })
  return out
}

/** Um problema da igualdade código × declaração, com a classe (para o teste dizer QUAL). */
export interface DeclarationProblem { kind: string; detail: string }

const sortConsumers = (cs: Iterable<PrivilegeConsumer>): PrivilegeConsumer[] => {
  const set = new Set(cs)
  return PRIVILEGE_CONSUMERS.filter(c => set.has(c))
}

/**
 * A IGUALDADE da D-PV51 entre o código lido AQUI e a declaração, por par e nos dois sentidos (D-AU38): todo par operado está declarado;
 * os consumidores lidos aqui (`FENCE_CONSUMERS`) são EXATAMENTE os declarados; todo par declarado com um consumidor daqui é operado;
 * reservado nunca operado; a marca `absentBy` nunca em par de botão nem da guarda por roteador; o `derivedBy` (D-AU39) só e sempre no
 * CONFIGURAR que o código pergunta SÓ pela engrenagem (`gearSite`); `appRouteKeys` = o `interfaceRoutes` do app.
 */
export function declarationProblems(
  code: readonly FoundPair[], decl: DeclarationShape, appRouteKeys: readonly string[], gearSite: string,
): DeclarationProblem[] {
  const problems: DeclarationProblem[] = []
  const operated = new Map<string, { interface: string; privilege: PrivilegeName; consumers: Set<PrivilegeConsumer>; sites: string[] }>()
  for (const p of code) {
    const k = pairKey(canonicalKey(p.interface), PRIVILEGE_ID[p.privilege])
    if (!operated.has(k)) operated.set(k, { interface: p.interface, privilege: p.privilege, consumers: new Set(), sites: [] })
    const e = operated.get(k)!
    e.consumers.add(p.consumer)
    if (!e.sites.includes(p.site)) e.sites.push(p.site)
  }
  const declared = new Map(decl.consumed.map(c => [pairKey(canonicalKey(c.interface), PRIVILEGE_ID[c.privilege]), c] as const))
  for (const [k, o] of operated) {
    const d = declared.get(k)
    const got = sortConsumers(o.consumers)
    if (!d) {
      problems.push({ kind: 'operado-sem-declaracao',
        detail: `${o.interface} × ${o.privilege} operado (${got.join('+')}) e não declarado — ${o.sites.slice(0, 3).join('; ')}` })
      continue
    }
    const want = sortConsumers(d.consumers.filter(c => FENCE_CONSUMERS.includes(c)))
    if (want.join('+') !== got.join('+')) {
      problems.push({ kind: 'consumidores', detail: `${o.interface} × ${o.privilege}: o código mostra ${got.join('+')}, a declaração diz ` +
        `${sortConsumers(d.consumers).join('+')} (o nfe é da cerca da auth-api)` })
    }
    if (d.absentBy && (got.includes('app') || o.sites.some(s => s.startsWith(ROUTER_SITE)))) {
      problems.push({ kind: 'ausente-em-botao-ou-roteador', detail: `${o.interface} × ${o.privilege}: marca "ausente por decisão" em par de botão ou da guarda por roteador` })
    }
    const onlyGear = o.privilege === CONFIGURE_PRIVILEGE && o.sites.length > 0 && o.sites.every(s => s === gearSite)
    if (onlyGear && !d.derivedBy) {
      problems.push({ kind: 'derivado', detail: `${o.interface} × ${o.privilege}: só a engrenagem do app o pergunta e a declaração não o marca derivado (D-AU39)` })
    }
    if (!onlyGear && d.derivedBy) {
      problems.push({ kind: 'derivado', detail: `${o.interface} × ${o.privilege}: marcado derivado (D-AU39) e perguntado fora da engrenagem — ${o.sites.slice(0, 3).join('; ')}` })
    }
  }
  for (const [k, d] of declared) {
    if (!operated.has(k) && d.consumers.some(c => FENCE_CONSUMERS.includes(c))) {
      problems.push({ kind: 'declarado-sem-codigo', detail: `${d.interface} × ${d.privilege} declarado (${d.consumers.join('+')}) e nenhum código daqui o opera` })
    }
  }
  for (const r of decl.reserved) {
    const k = pairKey(canonicalKey(r.interface), PRIVILEGE_ID[r.privilege])
    if (operated.has(k)) problems.push({ kind: 'reservado-operado', detail: `${r.interface} × ${r.privilege} reservado e operado pelo código (tirar a marca)` })
  }
  const a = [...new Set(appRouteKeys)].sort()
  const b = [...new Set(decl.appRouteKeys)].sort()
  for (const k of a) if (!b.includes(k)) problems.push({ kind: 'chave-de-rota', detail: `${k}: o app abre a tela por esta chave e ela não está em appRouteKeys` })
  for (const k of b) if (!a.includes(k)) problems.push({ kind: 'chave-de-rota', detail: `${k}: em appRouteKeys e o app não a usa` })
  return problems
}
