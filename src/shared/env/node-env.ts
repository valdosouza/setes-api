/**
 * O ambiente do processo (setes-api:AUTH.E7.P3, A-2 da ficha): o predicado de produção e o aviso da grafia do `NODE_ENV`. Vieram do
 * mailer (D-RS5), que saiu com o login (P-AUTH-5). Não são de e-mail: o boot e o pré-voo avisam da grafia, e a recusa do `kid` de teste
 * do vetor de contrato em produção (D-AU22) usa o predicado.
 *
 * Produção = `NODE_ENV=production` — a casa não tem outro marcador de ambiente no setes-api. Normalizado (espaços e caixa — gate
 * adversarial: `Production`/`production ` desligavam a exigência em silêncio); `prod`/`produção` NÃO são produção, mas o boot avisa
 * (`nodeEnvWarning`). `npm start` liga `production` por padrão (`scripts/start-production.js` — Q-RS11).
 */
export type ProcessEnvLike = Record<string, string | undefined>

const normalizedNodeEnv = (env: ProcessEnvLike) => (env.NODE_ENV ?? '').trim().toLowerCase()

export function isProduction(env: ProcessEnvLike = process.env): boolean {
  return normalizedNodeEnv(env) === 'production'
}

/** Aviso do boot/pré-voo quando `NODE_ENV` parece produção mas não é a grafia exata (fail-open silencioso é o que se quer evitar). */
export function nodeEnvWarning(env: ProcessEnvLike = process.env): string | undefined {
  const raw = env.NODE_ENV
  if (raw === undefined || raw === '') return undefined
  const n = normalizedNodeEnv(env)
  if (n === 'production') return raw === 'production' ? undefined : `NODE_ENV=${JSON.stringify(raw)} lido como production (normalizado — prefira a grafia exata)`
  if (/^prod/.test(n)) return `NODE_ENV=${JSON.stringify(raw)} NÃO é reconhecido como produção — as exigências de produção estão DESLIGADAS; use exatamente "production"`
  return undefined
}
