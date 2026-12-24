import {
  PRIVILEGE_INSERIR, PRIVILEGE_ALTERAR, PRIVILEGE_EXCLUIR, PRIVILEGE_IMPRIMIR, PRIVILEGE_FATURAR,
  PRIVILEGE_VISUALIZAR, PRIVILEGE_CANCELAR, PRIVILEGE_DESCONTO, PRIVILEGE_TRANSMITIR,
  PRIVILEGE_CATALOGAR, PRIVILEGE_CONFIGURAR, PRIVILEGE_CONSULTAR,
} from '@shared/auth/privileges'
import { INTERFACE_KEY_FORM } from '@shared/access'
import { REGISTRY_DECLARATION } from '@shared/auth/registry-declaration'

/**
 * O que o CÓDIGO opera de cada interface — D-PV9 (= Q-PV9 (a), Valdo 2026-10-18) fundida com a guarda por roteador (D-PV2) pela
 * D-PV14, com a IGUALDADE da D-PV51 (Valdo 2026-10-27) — `Infra-IA/prompts/prompt_privilegios_interfaces.md`. Por quê: os botões e o
 * veredito vêm do REGISTRO (`setes_central.tb_interface_has_privilege` — a view `vw_user_access`, costura A1): par operado que falta no
 * registro esconde o botão e nega a ação até do admin (o C1: o "trocar a cobrança" da Baixa ficou invisível de 2026-09-13 a 2026-10-18
 * sem nenhum gate perceber); par registrado que nenhum código opera é promessa falsa na tela de permissões (D-PV51).
 *
 * setes-api:AUTH.E7.P2.T7 (D-AU38, D-AU41): o conjunto OPERADO (`consumedPrivileges()`) é a DECLARAÇÃO do pacote da auth-api
 * (`auth-api/registry-declaration.json`, pelo adaptador `registry-declaration.ts`) — a guarda por roteador (`listGatedRoutes()`, D-PV14),
 * o RAMO do billing, as políticas de controller, as guardas da nfse-api e da nfe-api (o verbo pelo NOME — D-PV53) e os botões do
 * setes-app, com os consumidores fundidos por par. Saiu a lista à mão e saiu a fusão com a tabela do roteador: os pares do roteador
 * deixam de ser MONTADOS aqui e passam a ser CONFERIDOS contra a declaração pela cerca.
 * O conjunto REGISTRADO tem de ser IGUAL, por interface (D-PV51), a: operados (menos os "ausentes por decisão" e os DERIVADOS — D-AU39)
 * ∪ REGRA do menu (VISUALIZAR em toda tela) ∪ REGRA do CONFIGURAR (toda interface com config ou campo no catálogo + `general-configs` —
 * D-PV25; com config/campo o par é derivado, D-AU29) ∪ RESERVADOS (`RESERVED_PRIVILEGES`, com motivo). Quem confere:
 *  - a CERCA (`src/__tests__/privilege-catalog-fence.test.ts`, predicado em `src/test-setup/privilege-fence.ts` e
 *    `src/test-setup/registry-declaration-fence.ts`): código ↔ declaração, nos dois sentidos;
 *  - o TESTE AO VIVO (`privilege-catalog-live.test.ts`, D-PV41) e o roteiro de publicação (D-PV16): declaração ↔ registro;
 *  - o BOOT (`assert-privilege-catalog.ts`): a mesma igualdade, só ALARMA — nunca recusa subir (D-PV52).
 *
 * Par novo: entra na declaração pelo passo da auth-api que regera o pacote, e o seed dos pares vai ao banco ANTES do app (skill
 * `setes-api/skills/novo-modulo.md`, "Interface e privilégios").
 */

/** Nome do privilégio = `tb_privilege.description` — o app compara POR ESTE NOME e a view também (D-PV53). */
export type PrivilegeName =
  | 'INSERIR' | 'ALTERAR' | 'EXCLUIR' | 'IMPRIMIR' | 'FATURAR' | 'VISUALIZAR' | 'CANCELAR' | 'DESCONTO' | 'TRANSMITIR'
  | 'CATALOGAR' | 'CONFIGURAR' | 'CONSULTAR'

/** Nome → id do catálogo (`@shared/auth/privileges`; ids estáveis desde o gestão desktop + seeds 51/55/59/66/68). */
export const PRIVILEGE_ID: Readonly<Record<PrivilegeName, number>> = Object.freeze({
  INSERIR:    PRIVILEGE_INSERIR,
  ALTERAR:    PRIVILEGE_ALTERAR,
  EXCLUIR:    PRIVILEGE_EXCLUIR,
  IMPRIMIR:   PRIVILEGE_IMPRIMIR,
  FATURAR:    PRIVILEGE_FATURAR,
  VISUALIZAR: PRIVILEGE_VISUALIZAR,
  CANCELAR:   PRIVILEGE_CANCELAR,
  DESCONTO:   PRIVILEGE_DESCONTO,
  TRANSMITIR: PRIVILEGE_TRANSMITIR,
  CATALOGAR:  PRIVILEGE_CATALOGAR,
  CONFIGURAR: PRIVILEGE_CONFIGURAR,
  CONSULTAR:  PRIVILEGE_CONSULTAR,
})

const NAME_BY_ID: ReadonlyMap<number, PrivilegeName> =
  new Map(Object.entries(PRIVILEGE_ID).map(([n, id]) => [id, n as PrivilegeName]))

/** O nome de um id do catálogo — `null` fora do vocabulário. */
export const privilegeNameById = (id: number): PrivilegeName | null => NAME_BY_ID.get(Number(id)) ?? null

/**
 * Interfaces que o RAMO de um pedido pode resolver — a view `vw_order_interface` (D-F32): o resolver do billing
 * (`billing.interface-resolver.ts`, tipo `OrderInterfaceKey`) e o `erp.orderInterface` das guardas da nfse-api. Guarda "pelo
 * ramo" consome o privilégio nas TRÊS (a cerca confere o tipo contra esta lista).
 */
export const ORDER_BRANCH_INTERFACES = ['orders', 'service-orders', 'order-returns'] as const

/**
 * REGRA do menu: o menu (`core.service.getMenus`, costura A1) só mostra a tela com VISUALIZAR na `vw_user_access` — vale para TODA tela
 * (kind 'T'), inclusive as do grupo Super: o menu do super é o catálogo central inteiro filtrado pelo mesmo VISUALIZAR. Sem o par a tela
 * some do menu de todos (o C2 do prompt; para o grupo Super, some até do super). Conferida pela regra, não par a par.
 */
export const MENU_PRIVILEGE: PrivilegeName = 'VISUALIZAR'

/**
 * REGRA do CONFIGURAR (D-PV25/D-PV26): gravar o valor da institution de uma config, ou o required/caption/mask de um campo, da tela X
 * exige CONFIGURAR em X (`@shared/auth/configure-privilege`, dinâmica pela interface ALVO) — o par existe para TODA interface com config
 * ou campo no catálogo (`tb_interface_has_config`/`tb_interface_has_field` vivos) e para estas, que o têm SEMPRE (a "Configurações
 * Gerais" é a dona das configs sem tela). O mesmo critério do seed 68.
 */
export const CONFIGURE_PRIVILEGE: PrivilegeName = 'CONFIGURAR'
export const CONFIGURE_RULE_KEYS: readonly string[] = Object.freeze(['general-configs'])

/**
 * Quem consome: guarda/política do setes-api ('api'), guarda da API da NFS-e ('nfse') e da NF-e ('nfe' — as duas leem o veredito pela
 * view do schema do cliente, D-F13/D-AU6), botão do setes-app ('app'). A cerca daqui confere o conjunto EXATO de 'api', 'nfse' e 'app';
 * o 'nfe' é conferido pela cerca da auth-api, que lê a nfe-api (D-AU38). O rótulo é só o nome: o setes-api é PASSIVO e nunca fala com as
 * APIs fiscais (D-F4 — a cerca da F2a reprova URL/nome delas em literal do src/).
 */
export type PrivilegeConsumer = 'api' | 'nfse' | 'nfe' | 'app'
/** Os consumidores na ordem da declaração da auth-api (`PRIVILEGE_CONSUMERS` de lá). */
export const PRIVILEGE_CONSUMERS: readonly PrivilegeConsumer[] = Object.freeze(['api', 'nfse', 'nfe', 'app'] as PrivilegeConsumer[])

export interface ConsumedPrivilege {
  /** `tb_interface.i18n_key`. */
  interface: string
  privilege: PrivilegeName
  consumers: readonly PrivilegeConsumer[]
  /** Onde (documentação para quem lê; a cerca confere o par e os consumidores, não este texto). */
  where: string
  /**
   * Consumido só porque a guarda resolve a interface pelo RAMO, mas AUSENTE do catálogo por decisão (o motivo). O boot não
   * grita por ele; se o par aparecer no catálogo, o boot avisa para tirar a marca.
   */
  absentBy?: string
  /**
   * Par DERIVADO (D-AU39 — o CONFIGURAR da engrenagem do app, que só aparece com config no catálogo): o código o opera (a cerca o
   * confere), mas o registro NÃO o exige — quem o dá é a `vw_interface_privilege` (D-AU29). Só em CONFIGURAR consumido só pelo app.
   */
  derivedBy?: string
}

/** O par operado que o REGISTRO exige: nem ausente por decisão (`absentBy`, que não vale para botão) nem derivado (D-AU39). */
export const registryRequires = (c: ConsumedPrivilege): boolean => !absentMarkHolds(c) && !c.derivedBy

/**
 * Par REGISTRADO que nenhum código opera hoje e que uma DECISÃO manda manter (D-PV51: "salvo marca 'reservado' com motivo") — a mesma
 * forma da marca `absentBy`, ao contrário: este TEM de estar no catálogo. A cerca reprova reservado que o código passou a operar
 * (tirar a marca) e o boot grita reservado que saiu do catálogo.
 */
export interface ReservedPrivilege {
  interface: string
  privilege: PrivilegeName
  reason: string
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A DECLARAÇÃO da auth-api (setes-api:AUTH.E7.P2.T7 — D-AU38): o que o código opera, os reservados e as chaves de rota do app
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Os pares OPERADOS pelo código das três APIs e do app (`consumed` da declaração): a guarda por roteador, o RAMO do billing, as
 * políticas de controller, as guardas fiscais e os botões, com os consumidores fundidos por par e o CONFIGURAR da engrenagem marcado
 * como derivado (`derivedBy`, D-AU39). Saiu daqui a lista à mão (`FACTORY_SCREENS` e as entradas por tela): a mesma informação mora
 * na declaração, e a cerca confere código ↔ declaração.
 */
export const CONSUMED_PRIVILEGES: readonly ConsumedPrivilege[] = REGISTRY_DECLARATION.consumed

/**
 * RESERVADOS (D-PV51): registrados por DECISÃO sem código que os opere hoje — o motivo diz qual (`reserved` da declaração). Marca nova
 * só com decisão citada, pelo passo da auth-api que regera o pacote; nunca para o teste passar.
 */
export const RESERVED_PRIVILEGES: readonly ReservedPrivilege[] = REGISTRY_DECLARATION.reserved

/** `interface|id` — a chave dos conjuntos da cerca, do boot e da guarda. */
export const pairKey = (interfaceKey: string, privilegeId: number): string => `${interfaceKey}|${privilegeId}`

/**
 * A chave como o BANCO a compara (`utf8mb4_general_ci` + PAD SPACE): sem caixa, sem acento e sem espaço no fim — é assim que a
 * guarda acha (`'settlements' = 'séttlements'` no banco).
 */
export const canonicalKey = (k: string): string => String(k).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ +$/, '')

/**
 * D-PV42 (Valdo 2026-10-20): a `i18n_key` é identificador TÉCNICO, em inglês, no formato da rota do app (`/home/<chave>/`):
 * `^[a-z][a-z0-9-]*$` — aqui sem hífen repetido nem no fim (a forma que o DTO já exigia desde a D-PV15). É a forma da BIBLIOTECA do
 * veredito (`auth-api/access` · `INTERFACE_KEY_FORM`, pelo adaptador): uma cópia só — a guarda do catálogo e o veredito julgam igual.
 */
export const INTERFACE_KEY_PATTERN: RegExp = INTERFACE_KEY_FORM

/** A marca `absentBy` não vale para par que um BOTÃO consome: botão sem o par no catálogo é o próprio C1 (some até do admin). */
export const absentMarkHolds = (c: ConsumedPrivilege): boolean => !!c.absentBy && !c.consumers.includes('app')

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// O conjunto operado = a declaração (D-AU38). A guarda por roteador (D-PV2) continua lida pela MESMA tabela que ela usa
// (`listGatedRoutes()` — D-PV14), mas pela CERCA, que confere os pares dela contra a declaração (`src/test-setup/registry-declaration-fence.ts`).
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * O conjunto OPERADO pelo código: a declaração do pacote da auth-api (D-AU38). Lista nova a cada chamada (cópia rasa por par: quem
 * a recebe pode mexer sem tocar a declaração congelada). Não depende mais do gateway montado.
 */
export function consumedPrivileges(): ConsumedPrivilege[] {
  return CONSUMED_PRIVILEGES.map(c => ({ ...c, consumers: [...c.consumers] }))
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Conferência — IGUALDADE por interface (D-PV51). PURA: o boot e o teste ao vivo só buscam as linhas e entregam aqui.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Tela (kind 'T', qualquer grupo): o menu a mostra só com VISUALIZAR — a REGRA do menu (comparado como o banco: sem caixa). */
export const isScreen = (kind: string | null | undefined): boolean => canonicalKey(kind ?? 'T') === 't'

/**
 * Tela do menu do CLIENTE: kind 'T' e a marca `vendor_only` = 'N' — o MESMO predicado do `core.repository` (`ONLY_SCREEN_KIND` +
 * `CLIENT_INTERFACE_ONLY`). MENU.E3.P6 (PM-42): pela MARCA da tela no catálogo central, e não mais pelo nome do grupo padrão (que é só
 * rótulo). Usado pela guarda: tela do cliente que o código usa não vira recurso nem tela da Setes.
 */
export const isMenuScreen = (kind: string | null | undefined, vendorOnly: string | null | undefined): boolean =>
  isScreen(kind) && canonicalKey(vendorOnly ?? 'N') !== 's'

/** Vínculo VIVO e ATIVO do catálogo — o MESMO predicado da view `vw_user_access` (vínculo ativo/vivo + `tb_privilege` viva). */
export interface CatalogPairRow { interfaceKey: string; privilegeId: number }
/** `tb_privilege` viva. */
export interface PrivilegeDefinitionRow { id: number; description: string | null }

/** O que o boot/teste ao vivo lê do banco. */
export interface CatalogFacts {
  /** Pares registrados (vivos e ativos). */
  catalog: readonly CatalogPairRow[]
  privileges: readonly PrivilegeDefinitionRow[]
  /** Telas vivas (kind 'T', inclusive o grupo Super) — a REGRA do menu. */
  screens: readonly string[]
  /** Interfaces vivas com config ou campo no catálogo — a REGRA do CONFIGURAR (+ `CONFIGURE_RULE_KEYS`). */
  configurable: readonly string[]
  /** Todas as `i18n_key` vivas (repetição e forma). */
  interfaceKeys?: readonly string[]
}

export interface PrivilegeCatalogProblems {
  /** Par OPERADO pelo código sem vínculo vivo e ativo — o botão some e a ação é negada até do admin. */
  missing: { interface: string; privilege: PrivilegeName; id: number }[]
  /** Privilégio consumido sem linha viva, ou com descrição ≠ nome: app e view comparam pelo NOME — o par some em silêncio. */
  misnamed: { privilege: PrivilegeName; id: number; description: string | null }[]
  /** OUTRA linha viva com o nome de um privilégio consumido: o app libera pelo nome (qualquer linha), a API decide pelo id. */
  duplicateNames: { privilege: PrivilegeName; id: number; otherIds: number[] }[]
  /** Tela sem VISUALIZAR no catálogo — não entra no menu de ninguém (C2; no grupo Super, nem no do super). */
  menuWithoutView: string[]
  /** Interface da REGRA do CONFIGURAR sem o par — a engrenagem some e o valor da institution não se grava (D-PV25). */
  configureMissing: string[]
  /** Par REGISTRADO que nenhum código opera, fora das regras e sem a marca "reservado" — promessa falsa na tela de permissões (D-PV51). */
  surplus: { interface: string; privilegeId: number; privilege: PrivilegeName | null; description: string | null }[]
  /** Marcado "reservado" mas fora do catálogo: a decisão manda manter — o seed falta ou a marca apodreceu. */
  reservedAbsent: { interface: string; privilege: PrivilegeName }[]
  /** Marcado `absentBy` mas o par já está no catálogo: tirar a marca (a lista mente) ou o par. */
  absentButPresent: { interface: string; privilege: PrivilegeName }[]
  /**
   * `i18n_key` em mais de uma interface viva (pela regra do banco: sem caixa e sem espaço no fim): a resolução por chave pega uma
   * linha sem ordem e o menu pelo id — o par pode estar numa linha e a guarda/botão olhar a outra.
   */
  duplicateKeys: string[]
  /**
   * `i18n_key` fora da forma canônica (D-PV42 — `INTERFACE_KEY_PATTERN`): a guarda acha pela colação do banco, mas o app
   * (`interfaceRoutes`) e esta lista comparam EXATO — a tela nem abre e a conferência acusaria "falta o par" enganando.
   */
  nonCanonicalKeys: string[]
}

/**
 * O nome do privilégio consumido é EXATO (A-PV26, gate adversarial da costura A1): quem DECIDE é a `vw_user_access` + a biblioteca
 * `auth-api/access` — binário, sem PAD SPACE (migration 075) e o vocabulário fechado `PRIVILEGE_NAMES` (D-PV53). O app só recebe o que
 * passou por esse filtro (`accessRows`). Antes da A1 a API decidia pelo ID e o app comparava sem caixa — por isso a regra antiga aceitava
 * 'faturar'; hoje 'faturar' tiraria o FATURAR de todos, inclusive do super.
 */
const exactName = (description: string | null, name: PrivilegeName): boolean => description === name

/**
 * OUTRA linha "com o nome" de um consumido — a comparação MAIS FROUXA de qualquer leitor (caixa e espaços das pontas não contam): uma
 * 2ª 'FATURAR ' (PAD SPACE) ou 'faturar' é sempre recusada/acusada, mesmo que a view de hoje já a ignore (A-PV26).
 */
const collidesWith = (description: string | null, name: PrivilegeName): boolean =>
  description !== null && description.trim().toUpperCase() === name

export function privilegeCatalogProblems(
  facts: CatalogFacts,
  consumed: readonly ConsumedPrivilege[] = consumedPrivileges(),
  reserved: readonly ReservedPrivilege[] = RESERVED_PRIVILEGES,
): PrivilegeCatalogProblems {
  const registered = new Set(facts.catalog.map(r => pairKey(canonicalKey(r.interfaceKey), Number(r.privilegeId))))
  // D-AU29 (setes-api:AUTH.E7.P2): o CONFIGURAR de interface com config ou campo vivo é DERIVADO (`vw_interface_privilege`) — conta como
  // presente sem linha no registro; o registrado segue valendo (o par exigido pelo código, e os guardados por config até a janela)
  const derivedConfigure = facts.configurable.map(k => pairKey(canonicalKey(k), PRIVILEGE_ID[CONFIGURE_PRIVILEGE]))
  const present = new Set([...registered, ...derivedConfigure])
  const rows = facts.privileges.map(p => ({ id: Number(p.id), description: p.description == null ? null : String(p.description) }))
  const byId = new Map(rows.map(p => [p.id, p.description]))
  const out: PrivilegeCatalogProblems = {
    missing: [], misnamed: [], duplicateNames: [], menuWithoutView: [], configureMissing: [], surplus: [], reservedAbsent: [],
    absentButPresent: [], duplicateKeys: [], nonCanonicalKeys: [],
  }
  /** O conjunto ESPERADO no registro (D-PV51) e os pares "ausentes por decisão" (relatados à parte). */
  const expected = new Set<string>()
  const absent = new Set<string>()

  // REGRA do menu: VISUALIZAR em toda tela
  const viewId = PRIVILEGE_ID[MENU_PRIVILEGE]
  for (const k of new Set(facts.screens.map(canonicalKey))) {
    expected.add(pairKey(k, viewId))
    if (!present.has(pairKey(k, viewId))) out.menuWithoutView.push(k)
  }
  // REGRA do CONFIGURAR: toda interface com config/campo + as que o têm sempre (se vivas)
  const configureId = PRIVILEGE_ID[CONFIGURE_PRIVILEGE]
  const live = facts.interfaceKeys ? new Set(facts.interfaceKeys.map(canonicalKey)) : null
  const configurable = new Set([
    ...facts.configurable.map(canonicalKey),
    ...CONFIGURE_RULE_KEYS.map(canonicalKey).filter(k => live === null || live.has(k)),
  ])
  for (const k of configurable) {
    expected.add(pairKey(k, configureId))
    if (!present.has(pairKey(k, configureId))) out.configureMissing.push(k)
  }
  // OPERADOS pelo código (cada par faltando relatado UMA vez: o que a regra já acusa não se repete aqui)
  for (const c of consumed) {
    const id = PRIVILEGE_ID[c.privilege]
    const key = pairKey(canonicalKey(c.interface), id)
    const has = present.has(key)
    if (absentMarkHolds(c)) { absent.add(key); if (has) out.absentButPresent.push({ interface: c.interface, privilege: c.privilege }); continue }
    // D-AU39: o CONFIGURAR da engrenagem é DERIVADO — nem exigido nem esperado por ele mesmo (a REGRA do CONFIGURAR acima já espera o
    // par da interface com config/campo; sem config, a engrenagem nem aparece e o par registrado SOBRA)
    if (!registryRequires(c)) continue
    const ruleTold = expected.has(key)
    expected.add(key)
    if (!has && !ruleTold) out.missing.push({ interface: c.interface, privilege: c.privilege, id })
  }
  // RESERVADOS
  for (const r of reserved) {
    const key = pairKey(canonicalKey(r.interface), PRIVILEGE_ID[r.privilege])
    expected.add(key)
    if (!present.has(key)) out.reservedAbsent.push({ interface: r.interface, privilege: r.privilege })
  }
  // SOBRANDO: registrado fora do esperado (o par "ausente por decisão" já foi relatado à parte)
  const seenSurplus = new Set<string>()
  for (const r of facts.catalog) {
    const k = canonicalKey(r.interfaceKey)
    const id = Number(r.privilegeId)
    const key = pairKey(k, id)
    if (expected.has(key) || absent.has(key) || seenSurplus.has(key)) continue
    seenSurplus.add(key)
    out.surplus.push({ interface: k, privilegeId: id, privilege: privilegeNameById(id), description: byId.get(id) ?? null })
  }
  out.surplus.sort((a, b) => a.interface.localeCompare(b.interface) || a.privilegeId - b.privilegeId)

  // os NOMES que o código consome (app e view comparam pelo nome — D-PV53)
  const used = new Set<PrivilegeName>([MENU_PRIVILEGE, ...consumed.map(c => c.privilege)])
  if (configurable.size) used.add(CONFIGURE_PRIVILEGE)
  for (const name of used) {
    const id = PRIVILEGE_ID[name]
    const description = byId.has(id) ? byId.get(id)! : null
    if (!exactName(description, name)) out.misnamed.push({ privilege: name, id, description })
  }
  // A-PV27: a repetição se confere em TODO o vocabulário fechado (o nome que a view lê como verbo), não só nos usados
  for (const name of Object.keys(PRIVILEGE_ID) as PrivilegeName[]) {
    const id = PRIVILEGE_ID[name]
    const otherIds = rows.filter(r => r.id !== id && collidesWith(r.description, name)).map(r => r.id).sort((a, b) => a - b)
    if (otherIds.length) out.duplicateNames.push({ privilege: name, id, otherIds })
  }
  out.misnamed.sort((a, b) => a.id - b.id)
  out.menuWithoutView.sort()
  out.configureMissing.sort()

  const seen = new Map<string, number>()
  for (const raw of facts.interfaceKeys ?? []) {
    const k = String(raw)
    seen.set(canonicalKey(k), (seen.get(canonicalKey(k)) ?? 0) + 1)
    if (!INTERFACE_KEY_PATTERN.test(k)) out.nonCanonicalKeys.push(JSON.stringify(k))   // a forma das rotas do app (D-PV42)
  }
  out.duplicateKeys = [...seen].filter(([, n]) => n > 1).map(([k]) => k).sort()
  out.nonCanonicalKeys.sort()
  return out
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Guarda do CATÁLOGO em tempo de execução — D-PV15 (= Q-PV17 (a), Valdo 2026-10-18) + D-PV42 (= Q-PV50 (a), Valdo 2026-10-20): as telas
// do Super Interfaces e Privilégios RECUSAM (409, nomeando o consumidor) a mudança que recriaria o C1 na hora — tirar do catálogo um par
// que o código opera (ou que uma regra/reserva exige), renomear QUALQUER chave de interface existente (D-PV42: identificador técnico, não
// se renomeia — mudar é código + seed), excluir/tirar do menu a interface cuja chave o código usa para abrir ou montar uma tela,
// renomear/apagar um privilégio consumido pelo NOME, ou repetir esse nome em outra linha. É integridade do catálogo, não autorização:
// vale também para o super (A-PV14; a D-PV3 trata das verificações de PERMISSÃO). O boot e o teste ao vivo continuam como 2ª e 3ª linha.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RequiredPair { privilegeId: number; privilege: PrivilegeName; by: string }

const MENU_BY = 'menu (só entra a tela com VISUALIZAR — de todos, inclusive o super no grupo Super)'
const CONFIGURE_BY = 'regra do CONFIGURAR (config/campo da tela no catálogo ou Configurações Gerais — D-PV25)'

/** A interface é da REGRA do menu e/ou do CONFIGURAR (o service lê `configurable` do banco). */
export interface InterfaceRules { screen: boolean; configurable?: boolean }

/**
 * O que o catálogo NÃO pode perder nesta interface: os pares que o código opera (fora os ausentes por decisão e os derivados — D-AU39:
 * a engrenagem do app só aparece com config) + VISUALIZAR se é tela + CONFIGURAR se tem config/campo (ou é das que o têm sempre) + os
 * reservados.
 */
export function requiredPairsOf(
  interfaceKey: string | null | undefined, rules: InterfaceRules,
  consumed: readonly ConsumedPrivilege[] = consumedPrivileges(), reserved: readonly ReservedPrivilege[] = RESERVED_PRIVILEGES,
): RequiredPair[] {
  const out: RequiredPair[] = []
  const k = interfaceKey == null ? null : canonicalKey(interfaceKey)
  const add = (privilege: PrivilegeName, by: string): void => {
    if (!out.some(r => r.privilege === privilege)) out.push({ privilegeId: PRIVILEGE_ID[privilege], privilege, by })
  }
  if (k !== null) {
    for (const c of consumed) if (registryRequires(c) && canonicalKey(c.interface) === k) add(c.privilege, c.where)
  }
  if (rules.screen) add(MENU_PRIVILEGE, MENU_BY)
  if (rules.configurable || (k !== null && CONFIGURE_RULE_KEYS.map(canonicalKey).includes(k))) add(CONFIGURE_PRIVILEGE, CONFIGURE_BY)
  if (k !== null) for (const r of reserved) if (canonicalKey(r.interface) === k) add(r.privilege, `reservado: ${r.reason}`)
  return out
}

// AUTH.E7.P2 (D-AU25, 2026-12-14): as guardas do REGISTRO (D-PV42 — chave congelada, privilégio consumido) saíram com as escritas do
// catálogo (POST/PUT/DELETE de interfaces e privilégios); o registro é escrito pela auth-api.
