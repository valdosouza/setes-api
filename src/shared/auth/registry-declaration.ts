import type { ConsumedPrivilege, ReservedPrivilege } from '@shared/auth/privilege-catalog'
import declaration from 'auth-api/registry-declaration.json'

/**
 * A DECLARAÇÃO do que o código opera — o arquivo de contrato da auth-api (`auth-api/registry-declaration.json`, D-AU38; no pacote do
 * `vendor/` desde a 0.6.0 — D-AU41), no lugar da lista própria que o setes-api mantinha (`CONSUMED_PRIVILEGES`, `RESERVED_PRIVILEGES`,
 * `APP_INTERFACE_ROUTE_KEYS` de `src/shared/auth/` — setes-api:AUTH.E7.P2.T7). Uma cópia só: a auth-api escreve o registro por ela, e o
 * setes-api confere o catálogo (boot, teste ao vivo, `check:privileges`) e o próprio código (a cerca) contra ela.
 *
 * Este é o ÚNICO arquivo do setes-api que importa o subpath (cerca F2a). Quem LÊ: `privilege-catalog.ts` e `app-interface-routes.ts`.
 * A FORMA (chave, verbo do vocabulário, consumidores, `derivedBy` só em CONFIGURAR…) e a IGUALDADE com o código são da cerca
 * (`src/__tests__/privilege-catalog-fence.test.ts`), não deste adaptador: o pacote é fixo por versão (regra 17) e a auth-api só o publica
 * com a forma conferida.
 */
export interface RegistryDeclaration {
  /** Informativo (os commits lidos pelo gerador da auth-api) — fora de toda comparação. */
  source: Readonly<Record<string, string>>
  consumed: readonly ConsumedPrivilege[]
  reserved: readonly ReservedPrivilege[]
  appRouteKeys: readonly string[]
}

const raw = declaration as unknown as RegistryDeclaration

export const REGISTRY_DECLARATION: RegistryDeclaration = Object.freeze({
  source: Object.freeze({ ...raw.source }),
  consumed: Object.freeze(raw.consumed.map(c => Object.freeze({ ...c, consumers: Object.freeze([...c.consumers]) }))),
  reserved: Object.freeze(raw.reserved.map(r => Object.freeze({ ...r }))),
  appRouteKeys: Object.freeze([...raw.appRouteKeys]),
})
