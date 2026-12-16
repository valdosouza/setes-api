/**
 * setes-api:AUTH.E7.P3 (T2; A-1 da ficha — D-AU45): o setes-api não assina mais token — quem emite é a auth-api (D-AU16). Os scripts de
 * prova que chamam a API leem o token FINAL de uma variável de ambiente (`SETES_TOKEN`, ou a que o script nomear), emitido pelo login da
 * auth-api para a institution que o script usa. Chamado na PRIMEIRA linha do `main`, antes de qualquer consulta ou pedido: sem a
 * variável, o script para (código 1) com a instrução.
 */
export function requireSetesToken(name = 'SETES_TOKEN'): string {
  const token = (process.env[name] ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!token) {
    console.error(`${name} vazio: o setes-api não assina token (setes-api:AUTH.E7.P3). Entre pela auth-api, copie o token FINAL da `
      + `institution que o script usa e rode de novo com ${name}=<token>.`)
    process.exit(1)
  }
  return token
}
