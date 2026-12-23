/**
 * Testes AO VIVO (setes-api:AUTH.E7.P2.T3 — molde setes-sync `jest.live.config.js`): usam o servidor do `.env` e NÃO rodam no `npm test`
 * (o jest padrão ignora `*.live.test.ts`). Só em descartáveis (`setes_adv_e7p2_*`, `auth_api_adv_e7p2`, `auth_api_adv_e7p4`) e com as
 * contas de teste `setes_adv_e7p2_app` e `setes_adv_e7p4_app` (AUTH.E7.P4), criados e apagados pela própria suíte — o servidor do dev é o
 * MESMO que guarda o banco vivo (ficha §11).
 *   npm run test:grants                                   o documento `ops/grants.sql` aplicado = SHOW GRANTS (mudança 5)
 *   npm run test:live -- src/__tests__/<arquivo>.live.test.ts
 */
const base = require('./package.json').jest

module.exports = {
  ...base,
  testPathIgnorePatterns: ['/node_modules/'],
  testMatch: ['<rootDir>/src/**/*.live.test.ts'],
}
