import { Router, Request, Response } from 'express'
import { z } from 'zod'
import {
  getInstitutionData, getSessionInfo,
  getUserPreferences, setUserPreference,
  getInstitutionTheme, setInstitutionTheme,
  getMenus,
} from './core.service'
import { HttpError } from '@shared/errors/http-error'
import logger from '@shared/logger/logger'
import { adminGuard } from '@gateway/admin.guard'

const router = Router()

function handleError(res: Response, err: unknown, context: string) {
  if (err instanceof HttpError) {
    res.status(err.statusCode).json({ error: err.message })
    return
  }
  logger.error(`Erro em ${context}`, { err })
  res.status(500).json({ error: 'Erro interno' })
}

/**
 * @swagger
 * /api/core/info:
 *   get:
 *     summary: Informações da institution do JWT (id, nome, ativa) — pelo id da sessão, nunca pela 1ª linha do schema (D-GE4)
 *     tags: [Core]
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Informações da institution
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok:
 *                   type: boolean
 *                 data:
 *                   type: object
 *       401:
 *         description: JWT inválido
 *       500:
 *         description: Erro interno
 */
router.get('/info', async (req: Request, res: Response) => {
  try {
    const data = await getInstitutionData(req.institution!)
    res.json({ ok: true, data })
  } catch (err) {
    handleError(res, err, 'core/info')
  }
})

/**
 * @swagger
 * /api/core/me:
 *   get:
 *     summary: Identificação do usuário logado (nome, papel, institution)
 *     tags: [Core]
 */
router.get('/me', async (req: Request, res: Response) => {
  try {
    const data = await getSessionInfo(req.institution!)
    res.json({ ok: true, data })
  } catch (err) {
    handleError(res, err, 'core/me GET')
  }
})

// ---------------------------------------------------------------------
// Preferências do usuário (setes-app Fase 1, decisão 14)
// ---------------------------------------------------------------------

/**
 * @swagger
 * /api/core/preferences:
 *   get:
 *     summary: Preferências do usuário autenticado (ex. locale)
 *     tags: [Core]
 */
router.get('/preferences', async (req: Request, res: Response) => {
  try {
    const data = await getUserPreferences(req.institution!.userId)
    res.json({ ok: true, data })
  } catch (err) {
    handleError(res, err, 'core/preferences GET')
  }
})

const preferenceSchema = z.object({
  key:   z.string().min(1).max(50).regex(/^[a-z0-9_.-]+$/i, 'key deve ser alfanumérica'),
  value: z.string().max(255),
})

/**
 * @swagger
 * /api/core/preferences:
 *   put:
 *     summary: Grava uma preferência do usuário (upsert por chave)
 *     tags: [Core]
 */
router.put('/preferences', async (req: Request, res: Response) => {
  const parsed = preferenceSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Body inválido', details: parsed.error.flatten().fieldErrors })
    return
  }
  try {
    await setUserPreference(req.institution!.userId, parsed.data.key, parsed.data.value)
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'core/preferences PUT')
  }
})

// ---------------------------------------------------------------------
// Tema por institution (setes-app Fase 1, decisão 16)
// ---------------------------------------------------------------------

/**
 * @swagger
 * /api/core/theme:
 *   get:
 *     summary: Tema/logomarca da institution do JWT (carregado após o login)
 *     tags: [Core]
 */
router.get('/theme', async (req: Request, res: Response) => {
  try {
    const data = await getInstitutionTheme(req.institution!.institutionId)
    res.json({ ok: true, data })
  } catch (err) {
    handleError(res, err, 'core/theme GET')
  }
})

const COLOR_RE = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/
const themeSchema = z.object({
  primaryColor:   z.string().regex(COLOR_RE, 'cor em #RRGGBB ou #RRGGBBAA').optional(),
  secondaryColor: z.string().regex(COLOR_RE, 'cor em #RRGGBB ou #RRGGBBAA').optional(),
  logoBase64:     z.string().max(2_100_000).optional(), // data URI
})

/**
 * @swagger
 * /api/core/theme:
 *   put:
 *     summary: Atualiza tema/logomarca da institution — só o perfil ADMIN (D-PV31; o super passa)
 *     tags: [Core]
 *     responses:
 *       403: { description: 'Acesso restrito a administradores' }
 */
// D-PV31 (Valdo 2026-10-20, fecha a Q-PV26 = (a)): o tema é a MARCA da empresa — exige admin (LOW do gate adversarial da
// D-PV2: qualquer regular trocava cores e logo). Se o tema ganhar tela própria, o verbo natural é CONFIGURAR em `establishment`.
router.put('/theme', adminGuard, async (req: Request, res: Response) => {
  const parsed = themeSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Body inválido', details: parsed.error.flatten().fieldErrors })
    return
  }
  try {
    await setInstitutionTheme(req.institution!.institutionId, parsed.data)
    res.json({ ok: true })
  } catch (err) {
    handleError(res, err, 'core/theme PUT')
  }
})

// ---------------------------------------------------------------------
// Menus dinâmicos (setes-app Fase 1, decisões 18 e 21)
// ---------------------------------------------------------------------

/**
 * @swagger
 * /api/core/menus:
 *   get:
 *     summary: Árvore módulos → interfaces → privilégios, filtrada pelo usuário
 *     description: >
 *       A tela vinculada a mais de um módulo do cliente vem em cada um deles, na posição do vínculo, com o mesmo `id`,
 *       a mesma chave e os mesmos privilégios (MENU.E3.P1). Dentro do mesmo módulo ela vem uma vez só, e a tela que está
 *       num módulo não volta no grupo padrão.
 *     tags: [Core]
 */
router.get('/menus', async (req: Request, res: Response) => {
  try {
    const data = await getMenus(req.institution!)
    res.json({ ok: true, data })
  } catch (err) {
    handleError(res, err, 'core/menus GET')
  }
})

export default router
