/// <reference types="jest" />
// D-PV15/D-PV51 — o que o catálogo não pode perder em cada interface (`requiredPairsOf`, peça pura): os pares que o código opera, a
// regra do menu (VISUALIZAR) e a do CONFIGURAR, e os reservados. setes-api:AUTH.E7.P2 (D-AU25, 2026-12-14): as GUARDAS do registro
// (D-PV15/D-PV42 nas telas do Super Interfaces e Privilégios) saíram com as escritas do catálogo — o registro é escrito pela auth-api; fica
// a peça pura, que a exclusão de config ainda usa (`interfaces.service.ts`, o CONFIGURAR derivado da D-AU29).
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn(), end: jest.fn() } }))

import { requiredPairsOf, isMenuScreen, isScreen, RESERVED_PRIVILEGES, InterfaceRules } from '../shared/auth/privilege-catalog'

const pairs = (k: string | null, rules: InterfaceRules) => requiredPairsOf(k, rules).map(r => r.privilege).sort()

describe('D-PV15/D-PV51 — o que o catálogo não pode perder (peça pura)', () => {
  it('tela = kind T (qualquer grupo — o menu do super também pede VISUALIZAR); tela do menu do CLIENTE = T fora do grupo Super', () => {
    expect([isScreen('T'), isScreen(null), isScreen('t'), isScreen('R')]).toEqual([true, true, true, false])
    expect([isMenuScreen('T', 'Financeiro'), isMenuScreen(null, null), isMenuScreen('t', 'Cadastros')]).toEqual([true, true, true])
    expect([isMenuScreen('R', 'Cadastros'), isMenuScreen('T', 'Super'), isMenuScreen('T', 'super ')]).toEqual([false, false, false])
  })

  it('pares exigidos = os que o código opera (a declaração — D-AU38 —, sem os ausentes nem os derivados) + VISUALIZAR se tela + CONFIGURAR da regra + reservados', () => {
    // D-AU39: o CONFIGURAR da engrenagem é DERIVADO — sem config, a regra não o pede (a engrenagem nem aparece); com config, pede
    expect(pairs('settlements', { screen: true })).toEqual(['ALTERAR', 'DESCONTO', 'EXCLUIR', 'INSERIR', 'VISUALIZAR'])
    expect(pairs('settlements', { screen: true, configurable: true }))
      .toEqual(['ALTERAR', 'CONFIGURAR', 'DESCONTO', 'EXCLUIR', 'INSERIR', 'VISUALIZAR'])
    // a devolução: o TRANSMITIR passou a ser exigido no NFE.E1.P4.T2 (D-NE25, seed 79), o CONSULTAR no NFE.E1.P10.T1 (Q-NFE-P1-3,
    // seed 83) e o CANCELAR no NFE.E1.P11.T2 (PM-38, seed 84 — sai a marca da A-PV12)
    expect(pairs('order-returns', { screen: true }))
      .toEqual(['ALTERAR', 'CANCELAR', 'CONSULTAR', 'EXCLUIR', 'FATURAR', 'INSERIR', 'TRANSMITIR', 'VISUALIZAR'])
    expect(pairs('legacy-report', { screen: false })).toEqual([])                     // ninguém usa
    expect(pairs('legacy-report', { screen: true })).toEqual(['VISUALIZAR'])           // a regra do menu
    expect(pairs('legacy-report', { screen: false, configurable: true })).toEqual(['CONFIGURAR'])   // a regra do CONFIGURAR
    expect(pairs('general-configs', { screen: true })).toEqual(['CONFIGURAR', 'VISUALIZAR'])        // sempre tem CONFIGURAR (D-PV25)
    expect(pairs('Settlements ', { screen: false })).toEqual(['ALTERAR', 'DESCONTO', 'EXCLUIR', 'INSERIR', 'VISUALIZAR'])
    expect(pairs(null, { screen: true })).toEqual(['VISUALIZAR'])
    // reservado por decisão (D-PV3/A-PV3): também não sai
    const inst = requiredPairsOf('institutions', { screen: true, configurable: true })
    for (const r of RESERVED_PRIVILEGES.filter(x => x.interface === 'institutions')) {
      expect(inst.find(p => p.privilege === r.privilege)?.by).toMatch(/^reservado: D-PV3/)
    }
  })
})
