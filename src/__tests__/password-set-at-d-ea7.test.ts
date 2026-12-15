/// <reference types="jest" />
// D-EA7 (Valdo 2026-10-31 — Infra-IA/prompts/prompt_endurecer_autenticacao.md; parecer do guardião): trocar a senha derruba as sessões
// emitidas ANTES. O fato "a senha que vale hoje foi definida em T" (`tb_user.password_set_at`, script sql/70) é gravado SÓ pela peça
// "definir a senha", JUNTO do hash; a sessão viva compara o `iat` do token com ele NA MESMA leitura (`vw_user_link`). Cercas:
//  - todo SQL de PRODUÇÃO que grava `tb_user.password` grava `password_set_at` no MESMO comando (o par);
//  - o middleware confere a sessão COM o `iat` (a troca do token de SELEÇÃO saiu com o `/auth` — setes-api:AUTH.E7.P3);
//  - token sem `iat` = 401 (sem ele a revogação seria falha aberta).
// A semântica da fronteira (`iat = T` vale; `iat < T` revoga; NULL = sem revogação) é provada em banco descartável:
// `scripts/prove-user-access-views.ts`.
import fs from 'fs'
import path from 'path'
import jwt from 'jsonwebtoken'
import request from 'supertest'
import app from '../app'
import { verifyFinalTokenWithIat } from '../shared/auth/product-token'
import { TEST_JWT_KID } from '../test-setup/jwt-keys'
import * as access from '../shared/access'

// setes-api:AUTH.E7.P3: o par (hash, T) e o relógio do `passwordSetAt` são da auth-api, que grava a senha (T1 e T3); a prova de que
// o setes-api não grava é a cerca `auth-e7-p3-credential-fence`.

describe('D-EA7 — a sessão confere com o iat', () => {
  const key = () => fs.readFileSync(process.env.TEST_JWT_PRIVATE_KEY_PATH!, 'utf8')
  const sign = (payload: object, opts: jwt.SignOptions = {}) =>
    jwt.sign(payload, key(), { algorithm: 'RS256', keyid: TEST_JWT_KID, expiresIn: '1h', ...opts })
  const WHO = { institutionId: 1, userId: 3, role: 'admin', schemaName: 'setes_setes' }

  it('token final SEM iat → 401 (o verificador exige; o middleware nem lê a sessão)', async () => {
    expect(() => verifyFinalTokenWithIat(sign(WHO, { noTimestamp: true }))).toThrow()
    const live = access.liveSession as jest.Mock
    live.mockClear()
    const r = await request(app).get('/api/core/me').set('Authorization', `Bearer ${sign(WHO, { noTimestamp: true })}`)
    expect([r.status, r.body.code]).toEqual([401, 'UNAUTHORIZED'])
    expect(live).not.toHaveBeenCalled()
  })

  it('o middleware passa o iat do token à sessão viva', async () => {
    const live = access.liveSession as jest.Mock
    live.mockClear()
    const iat = Math.floor(Date.now() / 1000) - 30
    await request(app).get('/api/core/me').set('Authorization', `Bearer ${sign({ ...WHO, iat })}`)
    expect(live).toHaveBeenCalledWith(expect.objectContaining({ userId: 3, institutionId: 1 }), iat)
  })

  it('sessão revogada (senha trocada depois do token) → 401 SESSION_REVOKED', async () => {
    ;(access.liveSession as jest.Mock).mockResolvedValueOnce(null)
    const r = await request(app).get('/api/core/me').set('Authorization', `Bearer ${sign(WHO)}`)
    expect([r.status, r.body.code]).toEqual([401, 'SESSION_REVOKED'])
  })

})
