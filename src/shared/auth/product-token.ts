import fs from 'fs'
import { createPublicKey, KeyObject } from 'crypto'
import jwt, { JwtHeader } from 'jsonwebtoken'
import { InstitutionPayload } from '@shared/types/express'
import { HttpError } from '@shared/errors/http-error'
import { ErrorCodes } from '@shared/errors/error-codes'
import { isProduction } from '@shared/env/node-env'

/**
 * JWT do PRODUTO em RS256 com `kid` (D-F13 — Valdo 2026-10-03; ligado no setes-api na F2a, etapa A2,
 * Infra-IA/prompts/prompt_apis_fiscais_isoladas.md §22.9). Desde o setes-api:AUTH.E7.P3 (D-AU45, T2) o setes-api SÓ VERIFICA: quem
 * assina é a auth-api, com a chave e o `kid` dela (D-AU16). Como as outras APIs do produto (nfse-api, nfe-api), o setes-api só tem
 * chaves PÚBLICAS — verifica, nunca forja. O mesmo token serve a todos (D-F4: o app fala direto com as APIs do produto).
 *
 * Antes era HS256 com `JWT_SECRET` — segredo simétrico que qualquer verificador também usaria para ASSINAR (e
 * que vazou: estava fixo num script versionado de repositório público). HS256 é recusado por construção
 * (`algorithms: ['RS256']`); `JWT_SECRET` não é lida.
 *
 * O token FINAL `{ institutionId, userId, role?, schemaName }` é a identidade mínima (PADROES_BANCO §7): o verificador exige a forma e
 * recusa `scope` (o token de SELEÇÃO da auth-api nunca autentica uma rota). Desde a D-AU19 o `role` é OPCIONAL na verificação (o token
 * da auth-api não o leva — D-AU3) e nunca decide: o perfil é sempre o VIVO.
 *
 * Configuração (falha ALTA no boot sem chave — `assertJwtKeys`):
 *  - `JWT_PUBLIC_KEYS` (obrigatória) — "kid=caminho.pem,…": as chaves PÚBLICAS aceitas, pelo menos uma (a da auth-api). Numa ROTAÇÃO
 *    da auth-api, a chave anterior fica na lista até o último token dela expirar.
 *  - Em produção (`NODE_ENV=production`, normalizado — `@shared/env/node-env`), o `kid` do vetor de contrato da auth-api
 *    (`CONTRACT_TEST_KID`, um par só de teste) na lista faz o boot recusar (D-AU22; a mesma regra da auth-api).
 * Token sem `kid` ou com `kid` desconhecido, ou sem `exp`, = 401.
 */

export const JWT_ALGORITHM = 'RS256' as const
/** O `kid` do vetor de contrato da auth-api — par de chaves SÓ DE TESTE; nunca aceito em produção (D-AU22). */
export const CONTRACT_TEST_KID = 'auth-api-contract-test'

const KID_RE = /^[A-Za-z0-9._-]{1,64}$/
const SCHEMA_RE = /^setes_[a-z0-9_]+$/               // o mesmo de @shared/db/schema (validado aqui sem lançar 400)

/** As chaves que verificam: só públicas, por `kid`. */
export interface JwtKeyRing {
  publicKeys: ReadonlyMap<string, KeyObject>
}

function rsaKey(key: KeyObject, what: string): KeyObject {
  if (key.asymmetricKeyType !== 'rsa') throw new Error(`${what}: a chave não é RSA (D-F13 — RS256)`)
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0
  if (bits < 2048) throw new Error(`${what}: chave RSA de ${bits} bits — o mínimo é 2048`)
  return key
}

/** Lê e confere as chaves do ambiente. Lança erro com a instrução (nunca com o conteúdo da chave). */
export function loadJwtKeyRing(env: NodeJS.ProcessEnv = process.env): JwtKeyRing {
  const list = String(env.JWT_PUBLIC_KEYS ?? '').trim()
  const parts = list ? list.split(',').map(s => s.trim()).filter(Boolean) : []
  if (!parts.length) {
    throw new Error('Configure JWT_PUBLIC_KEYS ("kid=caminho.pem,…", a chave PÚBLICA da auth-api — D-AU16): o setes-api só verifica o '
      + 'token (D-AU45); JWT_SECRET (HS256) foi aposentada na F2a')
  }
  const production = isProduction(env)
  const publicKeys = new Map<string, KeyObject>()
  for (const part of parts) {
    const i = part.indexOf('=')
    const k = i > 0 ? part.slice(0, i).trim() : ''
    if (!KID_RE.test(k)) throw new Error('JWT_PUBLIC_KEYS mal formada — use "kid=caminho.pem,…"')
    if (publicKeys.has(k)) throw new Error(`JWT_PUBLIC_KEYS repete o kid '${k}' (cada chave aparece uma vez só)`)
    if (k === CONTRACT_TEST_KID && production) throw new Error('o kid do vetor de contrato é só de teste')
    let pub: KeyObject
    try {
      pub = createPublicKey(fs.readFileSync(part.slice(i + 1).trim(), 'utf8'))
    } catch (err: any) {
      throw new Error(`JWT_PUBLIC_KEYS: chave '${k}' ilegível ou não é PEM (${err?.code ?? err?.message ?? 'erro'})`)
    }
    publicKeys.set(k, rsaKey(pub, `JWT_PUBLIC_KEYS '${k}'`))
  }
  return { publicKeys }
}

let ring: JwtKeyRing | null = null
function keyRing(): JwtKeyRing {
  return (ring ??= loadJwtKeyRing())
}
/** Testes / troca de chave em runtime. */
export function resetJwtKeyRing(): void {
  ring = null
}

/** Boot: carrega e confere as chaves — o servidor NÃO sobe sem elas. Devolve o resumo para o log (nunca a chave). */
export function assertJwtKeys(): string {
  const kids = [...keyRing().publicKeys.keys()]
  return `RS256, só verifica — ${kids.length} chave(s) pública(s): ${kids.map(k => `'${k}'`).join(', ')}`
}

const unauthorized = (msg: string) => new HttpError(401, msg, undefined, ErrorCodes.UNAUTHORIZED)

/** Verifica assinatura (RS256, `kid` da lista) e validade. Não confere a FORMA — isso é de quem chama. */
function verified(token: string): Record<string, unknown> {
  const decoded = jwt.decode(String(token ?? ''), { complete: true }) as { header: JwtHeader } | null
  if (!decoded || typeof decoded !== 'object' || !decoded.header) throw unauthorized('Token inválido')
  const kid = decoded.header.kid
  const key = kid ? keyRing().publicKeys.get(kid) : undefined
  if (!key) throw unauthorized('Token inválido')
  try {
    const payload = jwt.verify(token, key, { algorithms: [JWT_ALGORITHM] })
    if (!payload || typeof payload !== 'object') throw unauthorized('Token inválido')
    // gates da A2 (F2A2-ADV-07): validade OBRIGATÓRIA — token sem `exp` (só quem tem a chave forja) nunca vale para sempre
    if (!Number.isFinite((payload as any).exp)) throw unauthorized('Token inválido')
    return payload as Record<string, unknown>
  } catch (err: any) {
    if (err instanceof HttpError) throw err
    throw unauthorized(err?.name === 'TokenExpiredError' ? 'Token expirado' : 'Token inválido')
  }
}

const isPositiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0

/** Token FINAL — a identidade da institution; o token de seleção NÃO serve. Devolve só os 4 campos. */
export function verifyFinalToken(token: string): InstitutionPayload {
  return verifyFinalTokenWithIat(token).payload
}

/**
 * O token final + o `iat` (segundos). D-EA7 (Valdo 2026-10-31, costura A1): a sessão viva compara o `iat` com o instante em que a senha foi
 * definida — token sem `iat` inteiro = 401 (molde do `exp`: sem ele a revogação seria falha ABERTA).
 */
export function verifyFinalTokenWithIat(token: string): { payload: InstitutionPayload; iat: number } {
  const p = verified(token)
  const ok = p.scope === undefined
    && isPositiveInt(p.institutionId)
    && Number.isSafeInteger(p.userId) && (p.userId as number) >= 0
    && typeof p.schemaName === 'string' && SCHEMA_RE.test(p.schemaName)
  if (!ok) throw unauthorized('Token inválido')
  if (!isPositiveInt(p.iat)) throw unauthorized('Token inválido')
  return {
    // D-AU19 (Valdo 2026-11-15 — `setes-api:AUTH.E6.P1`): `role` TOLERADO e IGNORADO. O token da auth-api não o leva (D-AU3: só a
    // identidade); o antigo do setes-api o levava. Nada decide por ele: o `authMiddleware` (ÚNICO chamador) troca o campo pelo PERFIL
    // VIVO (`liveSession`, D-UC9) antes de qualquer leitor. Aqui só passa adiante — texto ou ''.
    payload: {
      institutionId: p.institutionId as number, userId: p.userId as number,
      role: typeof p.role === 'string' ? p.role : '', schemaName: p.schemaName as string,
    },
    iat: p.iat as number,
  }
}
