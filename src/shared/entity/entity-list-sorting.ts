import type { ListSorting } from '@shared/list'

/**
 * ORDENAÇÃO comum às listas de PAPEL da cadeia de entidade (customers, carriers,
 * collaborators, providers, salesmen) — irmã da `entityRoleSearchCriteria`: a cadeia é
 * uma só, o que muda por papel é o alias da tabela. A linha mostra o nome fantasia ou,
 * na falta dele, a razão social; a ordem segue o mesmo COALESCE.
 *
 * @param moduleKey chave i18n do módulo (`sort.<moduleKey>.<key>`)
 * @param alias     alias da tabela do papel na query base (PK = tb_entity.id)
 */
export function entityRoleListSorting(moduleKey: string, alias: string): ListSorting {
  return {
    options: [
      { key: 'code', labelKey: `sort.${moduleKey}.code`, expr: `${alias}.id`, initialDirection: 'asc' },
      { key: 'nickTrade', labelKey: `sort.${moduleKey}.nickTrade`,
        expr: 'COALESCE(e.nick_trade, e.name_company)', initialDirection: 'asc' },
      { key: 'nameCompany', labelKey: `sort.${moduleKey}.nameCompany`, expr: 'e.name_company', initialDirection: 'asc' },
    ],
    defaultOrder: 'e.nick_trade',
    tieBreak:     `${alias}.id`,
  }
}
