/// <reference types="jest" />
// setes-api:AUTH.E7.P3 (A-2 da ficha): a peça `@shared/env/node-env` — o predicado de produção e o aviso da grafia do `NODE_ENV`, que
// vieram do mailer (D-RS5; o `it` de `mailer-d-rs5.test.ts:93-107` na árvore do 9caec72, sem a parte do SMTP, que saiu com o login).
import { isProduction, nodeEnvWarning } from '../shared/env/node-env'

describe('NODE_ENV normalizado (gate adversarial da D-RS5)', () => {
  it('"Production" e "production " SÃO produção (com aviso de grafia); "prod" NÃO é, e o boot avisa que as exigências estão desligadas', () => {
    expect(isProduction({ NODE_ENV: 'Production' })).toBe(true)
    expect(nodeEnvWarning({ NODE_ENV: 'Production' })).toMatch(/lido como production/)
    expect(isProduction({ NODE_ENV: 'production ' })).toBe(true)
    expect(nodeEnvWarning({ NODE_ENV: 'production ' })).toMatch(/lido como production/)
    expect(isProduction({ NODE_ENV: 'prod' })).toBe(false)
    expect(nodeEnvWarning({ NODE_ENV: 'prod' })).toMatch(/NÃO é reconhecido como produção.*DESLIGADA/)
    expect(nodeEnvWarning({ NODE_ENV: 'development' })).toBeUndefined()
    expect(nodeEnvWarning({ NODE_ENV: 'production' })).toBeUndefined()
    expect(isProduction({ NODE_ENV: 'production' })).toBe(true)
  })

  it('sem NODE_ENV (vazio ou ausente): fora de produção, sem aviso', () => {
    expect(isProduction({})).toBe(false)
    expect(isProduction({ NODE_ENV: '' })).toBe(false)
    expect(nodeEnvWarning({})).toBeUndefined()
    expect(nodeEnvWarning({ NODE_ENV: '' })).toBeUndefined()
  })

  it('sem argumento, lê o process.env', () => {
    const saved = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = ' PRODUCTION'
      expect(isProduction()).toBe(true)
      expect(nodeEnvWarning()).toMatch(/lido como production/)
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = saved
    }
  })
})
