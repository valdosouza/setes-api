import { REGISTRY_DECLARATION } from '@shared/auth/registry-declaration'

/**
 * As chaves (`tb_interface.i18n_key`) que o setes-app usa para ABRIR uma tela — o mapa `interfaceRoutes` do app
 * (`apps/web/lib/app/modules/home/interface_routes.dart`: chave → `/home/<chave>/`). D-PV42 (Valdo 2026-10-20 — fecha a Q-PV50 = (a),
 * `Infra-IA/prompts/prompt_privilegios_interfaces.md`): uma chave que o código usa para abrir ou montar uma tela é congelada — trocar ou
 * excluir uma destas esconderia a tela de todos (o app cai no `/home/pending/`).
 *
 * setes-api:AUTH.E7.P2.T7 (D-AU38): a lista é a `appRouteKeys` da declaração do pacote da auth-api (quem escreve o registro e guarda a
 * chave é a auth-api) — saiu a cópia que o setes-api mantinha. A CERCA (`privilege-catalog-fence.test.ts`) a confere contra o
 * `interfaceRoutes` do app irmão: tela nova no app entra na declaração pelo passo da auth-api que regera o pacote.
 */
export const APP_INTERFACE_ROUTE_KEYS: readonly string[] = REGISTRY_DECLARATION.appRouteKeys
