/**
 * Setup GLOBAL do jest (D-F13 — F2a, etapa A2; setes-api:AUTH.E7.P3, T2): o setes-api só VERIFICA o JWT do produto em RS256 com `kid`
 * (`@shared/auth/product-token`, pelas chaves PÚBLICAS de `JWT_PUBLIC_KEYS`) e NÃO lê `JWT_SECRET`. Aqui nasce o par de chaves de
 * TESTE — gerado uma vez por máquina numa pasta temporária (gerar RSA a cada arquivo de teste custaria segundos) — e o ambiente aponta
 * para ele: a pública na lista que o verificador lê; a privada só para o assinador de teste (`./test-token`), por um nome que só os
 * testes usam. Nada disto é chave de produção. A assinatura fica só aqui e nos testes.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'crypto'

export const TEST_JWT_DIR = path.join(os.tmpdir(), 'setes-api-jest-jwt-v1')
export const TEST_JWT_KID = 'test'

/** Grava `conteúdo` em `file` de forma atômica: outro worker nunca lê meia chave. */
function writeAtomic(file: string, content: string | Buffer): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
}

function ensureKey(name: string): string {
  const file = path.join(TEST_JWT_DIR, `${name}.private.pem`)
  if (!fs.existsSync(file)) {
    fs.mkdirSync(TEST_JWT_DIR, { recursive: true })
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    writeAtomic(file, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  }
  return file
}

/** A pública derivada da privada de [name] (gravada do mesmo jeito, uma vez). */
function ensurePublicKey(name: string): string {
  const file = path.join(TEST_JWT_DIR, `${name}.public.pem`)
  if (!fs.existsSync(file)) {
    const priv = createPrivateKey(fs.readFileSync(ensureKey(name), 'utf8'))
    writeAtomic(file, createPublicKey(priv).export({ type: 'spki', format: 'pem' }))
  }
  return file
}

process.env.TEST_JWT_PRIVATE_KEY_PATH = ensureKey('signer')
process.env.JWT_PUBLIC_KEYS = `${TEST_JWT_KID}=${ensurePublicKey('signer')}`
process.env.TEST_JWT_OTHER_KEY_PATH = ensureKey('other')   // chave de um "outro" emissor: assinatura válida, kid desconhecido
