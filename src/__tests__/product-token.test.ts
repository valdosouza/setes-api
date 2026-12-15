/// <reference types="jest" />
// D-F13 (F2a, etapa A2 — prompt_apis_fiscais_isoladas.md §22.9) e setes-api:AUTH.E7.P3 (T2; D-AU45, D-AU22): o JWT do produto é RS256
// com `kid`, e o setes-api SÓ VERIFICA (`@shared/auth/product-token`): as chaves são PÚBLICAS, de `JWT_PUBLIC_KEYS`; quem assina é a
// auth-api. Configuração que falha ALTO, rotação por `kid`, o token de seleção recusado e a recusa do kid de teste em produção.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { generateKeyPairSync, createPublicKey, createPrivateKey } from 'crypto'
import jwt from 'jsonwebtoken'
import * as productToken from '../shared/auth/product-token'
import { loadJwtKeyRing, resetJwtKeyRing, assertJwtKeys, verifyFinalToken, CONTRACT_TEST_KID } from '../shared/auth/product-token'
import { testToken } from '../test-setup/test-token'
import { TEST_JWT_KID } from '../test-setup/jwt-keys'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'product-token-'))
/** Um par novo; devolve os dois caminhos. */
function pair(name: string, kind: 'rsa2048' | 'rsa1024' | 'ec' = 'rsa2048'): { priv: string; pub: string } {
  const p = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
    : generateKeyPairSync('rsa', { modulusLength: kind === 'rsa1024' ? 1024 : 2048 })
  const priv = path.join(DIR, `${name}.private.pem`), pub = path.join(DIR, `${name}.public.pem`)
  fs.writeFileSync(priv, p.privateKey.export({ type: 'pkcs8', format: 'pem' }))
  fs.writeFileSync(pub, p.publicKey.export({ type: 'spki', format: 'pem' }))
  return { priv, pub }
}
const ENV0 = { ...process.env }
const FINAL = { institutionId: 1, userId: 1, role: 'super', schemaName: 'setes_setes' }
const kids = (env: NodeJS.ProcessEnv) => [...loadJwtKeyRing(env).publicKeys.keys()]

afterEach(() => { process.env = { ...ENV0 }; resetJwtKeyRing() })
afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

describe('configuração — falha ALTO, nunca cai para HS256', () => {
  it('sem JWT_PUBLIC_KEYS (ou só com vírgulas) → erro que manda configurar (e diz que JWT_SECRET aposentou); o boot não sobe', () => {
    expect(() => loadJwtKeyRing({ JWT_SECRET: 'x' })).toThrow(/Configure JWT_PUBLIC_KEYS[\s\S]*JWT_SECRET \(HS256\) foi aposentada/)
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: ' , ' })).toThrow(/Configure JWT_PUBLIC_KEYS/)
    delete process.env.JWT_PUBLIC_KEYS
    resetJwtKeyRing()
    expect(() => assertJwtKeys()).toThrow(/JWT_PUBLIC_KEYS/)
  })
  it('arquivo ausente, chave EC ou RSA < 2048 → erro sem expor a chave', () => {
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: `a=${path.join(DIR, 'nao-existe.pem')}` })).toThrow(/'a' ilegível/)
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: `a=${pair('ec', 'ec').pub}` })).toThrow(/não é RSA/)
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: `a=${pair('small', 'rsa1024').pub}` })).toThrow(/1024 bits/)
    const broken = path.join(DIR, 'quebrada.pem'); fs.writeFileSync(broken, fs.readFileSync(pair('q').pub, 'utf8').slice(0, 80))
    try { loadJwtKeyRing({ JWT_PUBLIC_KEYS: `a=${broken}` }); throw new Error('passou') } catch (e: any) {
      expect(e.message).toMatch(/'a' ilegível/)
      expect(e.message).not.toMatch(/BEGIN/)                          // nunca o conteúdo da chave
    }
  })
  it('mal formada, kid fora do formato ou repetido → erro', () => {
    const { pub } = pair('k')
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: pub })).toThrow(/mal formada/)
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: `a b=${pub}` })).toThrow(/mal formada/)
    expect(() => loadJwtKeyRing({ JWT_PUBLIC_KEYS: `x=${pub},x=${pub}` })).toThrow(/repete o kid 'x'/)
  })
})

describe('AUTH.E7.P3 T2 — só chaves públicas, e a recusa da D-AU22 (A-6 da ficha)', () => {
  it('os seis casos', () => {
    const a = pair('auth-api')
    // 1. só com JWT_PUBLIC_KEYS, carrega — e o anel não tem chave privada
    const ring = loadJwtKeyRing({ JWT_PUBLIC_KEYS: ` auth-api-2026 = ${a.pub} ` })
    expect([...ring.publicKeys.keys()]).toEqual(['auth-api-2026'])
    expect(Object.keys(ring)).toEqual(['publicKeys'])
    // 2. sem chave nenhuma, lança
    expect(() => loadJwtKeyRing({})).toThrow(/Configure JWT_PUBLIC_KEYS/)
    // 3. um token assinado por um kid da lista é aceito
    process.env.JWT_PUBLIC_KEYS = `auth-api-2026=${a.pub}`
    resetJwtKeyRing()
    expect(verifyFinalToken(testToken(FINAL, { kid: 'auth-api-2026', keyPath: a.priv }))).toEqual(FINAL)
    // 4. com NODE_ENV=production, o kid do vetor de contrato na lista faz lançar (sozinho ou junto de outra chave)
    const contract = `${CONTRACT_TEST_KID}=${a.pub}`
    expect(CONTRACT_TEST_KID).toBe('auth-api-contract-test')
    expect(() => loadJwtKeyRing({ NODE_ENV: 'production', JWT_PUBLIC_KEYS: contract })).toThrow(/o kid do vetor de contrato é só de teste/)
    expect(() => loadJwtKeyRing({ NODE_ENV: 'production', JWT_PUBLIC_KEYS: `ok=${a.pub},${contract}` }))
      .toThrow(/o kid do vetor de contrato é só de teste/)
    // 5. com NODE_ENV=' Production ' (espaços e caixa), também lança
    expect(() => loadJwtKeyRing({ NODE_ENV: ' Production ', JWT_PUBLIC_KEYS: contract })).toThrow(/o kid do vetor de contrato é só de teste/)
    // 6. fora de produção, o mesmo kid carrega
    expect(kids({ NODE_ENV: 'development', JWT_PUBLIC_KEYS: contract })).toEqual([CONTRACT_TEST_KID])
    expect(kids({ JWT_PUBLIC_KEYS: contract })).toEqual([CONTRACT_TEST_KID])
    expect(kids({ NODE_ENV: 'prod', JWT_PUBLIC_KEYS: contract })).toEqual([CONTRACT_TEST_KID])   // "prod" não é produção (o boot avisa)
  })

  it('o módulo não assina: nenhuma exportação de assinatura, e o texto não carrega chave privada', () => {
    expect(Object.keys(productToken).filter(k => /sign|select|derive|secret/i.test(k))).toEqual([])
    const src = fs.readFileSync(path.join(__dirname, '..', 'shared', 'auth', 'product-token.ts'), 'utf8')
    expect(src).not.toMatch(/createPrivateKey|jwt\.sign\(|PRIVATE_KEY|hkdf/i)
  })
})

describe('verificação', () => {
  it('token final de um kid da lista: verificado devolve só os 4 campos (o role tolerado, D-AU19)', () => {
    expect(verifyFinalToken(testToken({ ...FINAL, extra: 'x' }))).toEqual(FINAL)
    const semRole = { institutionId: 1, userId: 1, schemaName: 'setes_setes' }
    expect(verifyFinalToken(testToken(semRole))).toEqual({ ...semRole, role: '' })
  })
  it('o token de SELEÇÃO (scope) não vale como final, nem o híbrido', () => {
    expect(() => verifyFinalToken(testToken({ userId: 7, scope: 'select-institution' }, { expiresIn: '5m' }))).toThrow(/Token inválido/)
    expect(() => verifyFinalToken(testToken({ ...FINAL, scope: 'select-institution' }))).toThrow(/Token inválido/)
  })
  it('HS256 com o PEM público como segredo (confusão de algoritmo) → recusado', () => {
    const pub = createPublicKey(createPrivateKey(fs.readFileSync(process.env.TEST_JWT_PRIVATE_KEY_PATH!, 'utf8')))
      .export({ type: 'spki', format: 'pem' }).toString()
    const forged = jwt.sign(FINAL, pub, { algorithm: 'HS256', keyid: TEST_JWT_KID } as any)
    expect(() => verifyFinalToken(forged)).toThrow(/Token inválido/)
  })
  it('ROTAÇÃO: as duas chaves da lista valem; tirada a anterior, o token dela é recusado', () => {
    const novo = pair('novo')
    const oldToken = testToken(FINAL)
    const newToken = testToken(FINAL, { kid: 'novo', keyPath: novo.priv })
    process.env.JWT_PUBLIC_KEYS = `novo=${novo.pub},${ENV0.JWT_PUBLIC_KEYS}`
    resetJwtKeyRing()
    expect(assertJwtKeys()).toBe(`RS256, só verifica — 2 chave(s) pública(s): 'novo', '${TEST_JWT_KID}'`)
    expect([verifyFinalToken(oldToken), verifyFinalToken(newToken)]).toEqual([FINAL, FINAL])
    process.env.JWT_PUBLIC_KEYS = `novo=${novo.pub}`
    resetJwtKeyRing()
    expect(() => verifyFinalToken(oldToken)).toThrow(/Token inválido/)
    expect(verifyFinalToken(newToken)).toEqual(FINAL)
  })
  it('expirado → "Token expirado"; lixo, sem kid, kid desconhecido ou outra chave com o kid certo → "Token inválido" (401)', () => {
    expect(() => verifyFinalToken(testToken(FINAL, { expiresIn: -1 }))).toThrow(/Token expirado/)
    const others = ['', 'a.b.c', testToken(FINAL, { kid: null }), testToken(FINAL, { kid: 'outro' }),
      testToken(FINAL, { keyPath: process.env.TEST_JWT_OTHER_KEY_PATH })]
    for (const t of others) {
      try { verifyFinalToken(t); throw new Error('passou') } catch (e: any) { expect(e).toMatchObject({ statusCode: 401, message: 'Token inválido' }) }
    }
  })
})
