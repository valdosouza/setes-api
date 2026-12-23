import fs   from 'fs'
import path from 'path'
import {
  getInstitutionInfo, getUserName,
  getPreferences, upsertPreference,
  getTheme, upsertTheme,
  getModuleInterfaces, getUngroupedInterfaces,
  getAllCentralInterfaces, getDelegableSuperInterfaces,
  MenuInterfaceRow,
} from './core.repository'
import { InstitutionPayload } from '@shared/types/express'
import { isSuper } from '@shared/auth/roles'
import { DELEGABLE_SUPER_INTERFACES } from '@shared/auth/super-delegation'
import { accessRows } from '@shared/access'
import { SessionContext, getSessionContext } from '@shared/session-context'
import { HttpError } from '@shared/errors/http-error'

export async function getInstitutionData(payload: InstitutionPayload) {
  const institution = await getInstitutionInfo(payload.institutionId, payload.schemaName)
  if (!institution) throw new Error('Institution não encontrada')
  return institution
}

// Identificação do usuário logado (UserBadge do setes-app)
export interface SessionInfo {
  userId:          number
  name:            string
  role:            string
  institutionId:   number
  institutionName: string | null
  /** Estado de sessão derivado (decisão 17) — re-hidrata o SessionContext
   *  do app no refresh (o bloco do login não sobrevive ao F5). */
  context:         SessionContext
}

export async function getSessionInfo(payload: InstitutionPayload): Promise<SessionInfo> {
  const [userName, institution, context] = await Promise.all([
    getUserName(payload.userId),
    getInstitutionInfo(payload.institutionId, payload.schemaName),
    getSessionContext(payload),
  ])
  return {
    userId:          payload.userId,
    name:            userName ?? `Usuário ${payload.userId}`,
    role:            payload.role,
    institutionId:   payload.institutionId,
    institutionName: institution?.name ?? null,
    context,
  }
}

// ---------------------------------------------------------------------
// Preferências do usuário (decisão 14) — primeira chave: 'locale'
// Institution padrão NÃO entra aqui (fica local no dispositivo — decisão 15)
// ---------------------------------------------------------------------

export async function getUserPreferences(userId: number): Promise<Record<string, string>> {
  return getPreferences(userId)
}

export async function setUserPreference(userId: number, key: string, value: string): Promise<void> {
  await upsertPreference(userId, key, value)
}

// ---------------------------------------------------------------------
// Tema por institution (decisão 16)
// Logomarca: arquivo em storage servido pela API — nunca BLOB.
// ---------------------------------------------------------------------

const STORAGE_PATH  = process.env.STORAGE_PATH ?? path.resolve(process.cwd(), 'storage')
const MAX_LOGO_SIZE = 1_500_000 // ~1,5 MB decodificado

export interface ThemeData {
  primaryColor:   string | null
  secondaryColor: string | null
  logoBase64:     string | null // data URI pronto para a UI
}

export async function getInstitutionTheme(institutionId: number): Promise<ThemeData> {
  const row = await getTheme(institutionId)
  if (!row) return { primaryColor: null, secondaryColor: null, logoBase64: null }

  let logoBase64: string | null = null
  if (row.logoPath) {
    const full = path.join(STORAGE_PATH, row.logoPath)
    if (fs.existsSync(full)) {
      const ext  = path.extname(full).replace('.', '') || 'png'
      logoBase64 = `data:image/${ext};base64,${fs.readFileSync(full).toString('base64')}`
    }
  }
  return { primaryColor: row.primaryColor, secondaryColor: row.secondaryColor, logoBase64 }
}

export interface ThemeInput {
  primaryColor?:   string
  secondaryColor?: string
  logoBase64?:     string // data URI (data:image/png;base64,...)
}

export async function setInstitutionTheme(institutionId: number, input: ThemeInput): Promise<void> {
  let logoPath: string | null = null

  if (input.logoBase64) {
    const match = /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,(.+)$/.exec(input.logoBase64)
    if (!match) throw new HttpError(400, 'logoBase64 deve ser um data URI de imagem (png/jpeg/webp/svg)')

    const ext    = match[1] === 'svg+xml' ? 'svg' : match[1] === 'jpeg' ? 'jpg' : match[1]
    const buffer = Buffer.from(match[2], 'base64')
    if (buffer.length > MAX_LOGO_SIZE) throw new HttpError(413, 'Logomarca excede o tamanho máximo (1,5 MB)')

    const dir = path.join(STORAGE_PATH, 'logos')
    fs.mkdirSync(dir, { recursive: true })
    logoPath = path.join('logos', `institution_${institutionId}.${ext}`)
    fs.writeFileSync(path.join(STORAGE_PATH, logoPath), buffer)
  }

  await upsertTheme(institutionId, {
    primaryColor:   input.primaryColor ?? null,
    secondaryColor: input.secondaryColor ?? null,
    logoPath,
  })
}

// ---------------------------------------------------------------------
// Menus dinâmicos (decisões 18 e 21): árvore módulos → interfaces →
// privilégios, já filtrada pelo usuário — o app só renderiza.
// Superusuário (institution 1, role 'super') enxerga tudo (decisão 14 Fase 2).
// ---------------------------------------------------------------------

export interface MenuInterface {
  id:           number
  description:  string | null
  i18nKey:      string | null // decisão 26: app traduz 'menu.interfaces.<key>' com fallback na description
  buttonAction: string | null
  imgIndex:     number | null
  privileges:   string[]
}

export interface MenuModule {
  // icon = nome de ícone Material (string) desde o Módulo de Menus
  // (D4, 2026-08-04 — image_icon INT do legado aposentado).
  module: { id: number | null; description: string | null; icon: string | null }
  interfaces: MenuInterface[]
}

/**
 * O menu do usuário no estabelecimento (decisões 18/21 da Fase 1). Costura A1 da auth-api (D-AU3/D-AU6): UMA leitura da `vw_user_access`
 * (biblioteca única) diz QUAIS telas (VISUALIZAR) e QUAIS botões (os verbos) — super, admin, regular e a tela do Super delegada saem da
 * MESMA regra das guardas (o super tudo; o admin todo verbo registrado das telas contratadas; o regular o concedido; a delegável só pelo
 * verbo marcado pelo Super). Daqui só o ARRANJO: o super vê o catálogo central agrupado (inclusive o grupo Super); os demais, os módulos
 * do schema + as telas sem módulo por `group_default`, fora a tela da Setes (D-PV55; pela marca `vendor_only` do catálogo central desde
 * o MENU.E3.P6, PM-42 — o `group_default` é só o rótulo) — e, ao usuário da Setes, a delegável.
 * MENU.E3.P1 (PM-39; template de menu, SETES-APP#26/#27): a tela vinculada a MAIS DE UM módulo do schema aparece em cada um, na posição
 * do seu vínculo e com os mesmos botões (a tela é uma só no catálogo; o vínculo só guarda presença e posição). Dentro do mesmo módulo ela
 * aparece uma vez, e a tela que está num módulo não volta no grupo padrão.
 */
export async function getMenus(payload: InstitutionPayload): Promise<MenuModule[]> {
  const superUser = isSuper(payload)
  const { schemaName } = payload

  const rows = await accessRows(payload)
  const privMap = new Map<number, string[]>()
  for (const r of rows) {
    if (!privMap.has(r.interfaceId)) privMap.set(r.interfaceId, [])
    privMap.get(r.interfaceId)!.push(r.privilege)
  }
  const visible = (interfaceId: number) => (privMap.get(interfaceId) ?? []).includes('VISUALIZAR')

  const [inModules, ungrouped, delegable] = superUser
    ? [[] as MenuInterfaceRow[], await getAllCentralInterfaces(), [] as MenuInterfaceRow[]]
    : await Promise.all([
        getModuleInterfaces(schemaName),
        getUngroupedInterfaces(schemaName),
        getDelegableSuperInterfaces(DELEGABLE_SUPER_INTERFACES),
      ])

  const modules = new Map<string, MenuModule>()
  const seen = new Set<number>()     // telas que já estão no menu, em qualquer lugar
  const linked = new Set<string>()   // vínculos (módulo do cliente × tela) já postos
  const add = (row: MenuInterfaceRow) => {
    if (!visible(row.interfaceId)) return
    if (row.moduleId !== null) {
      // MENU.E3.P1: a tela vinculada a mais de um módulo do cliente entra em CADA um — uma vez por módulo
      const link = `${row.moduleId}:${row.interfaceId}`
      if (linked.has(link)) return
      linked.add(link)
    } else if (seen.has(row.interfaceId)) {
      // grupo padrão (telas sem módulo, a delegável, o catálogo do super): só a tela que ainda não está em lugar nenhum do menu
      return
    }
    seen.add(row.interfaceId)
    const key = row.moduleId !== null ? `m:${row.moduleId}` : `g:${row.moduleDescription ?? 'Geral'}`
    if (!modules.has(key)) {
      modules.set(key, {
        module: { id: row.moduleId, description: row.moduleDescription ?? 'Geral', icon: row.moduleIcon },
        interfaces: [],
      })
    }
    modules.get(key)!.interfaces.push({
      id:           row.interfaceId,
      description:  row.interfaceDescription,
      i18nKey:      row.i18nKey ?? null,
      buttonAction: row.buttonAction ?? null,
      imgIndex:     row.imgIndex ?? null,
      privileges:   privMap.get(row.interfaceId) ?? [],
    })
  }

  inModules.forEach(add)
  ungrouped.forEach(add)
  delegable.forEach(add)

  return Array.from(modules.values())
}
