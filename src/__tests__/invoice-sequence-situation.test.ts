/// <reference types="jest" />
// NFE.E1.P6 (D-NE301, S3 da ficha) — do estado do núcleo para a letra da tabela de controle de sequência. Nenhuma linha sem o ok do
// fisco: só autorizada, cancelada e denegada viram letra.
import { fiscalStateOf } from 'fiscal-api/reading'
import type { FiscalState } from 'fiscal-api/reading'
import { situationOf, SEQUENCE_SITUATIONS, SEQUENCE_CHECKS } from '../shared/invoice-sequence-control'

/** Os 9 estados do vocabulário comum — a lista é conferida contra o tipo (estado novo no núcleo quebra a compilação). */
const EXPECTED: Record<FiscalState, string | null> = {
  none: null, in_flight: null, processing: null, rejected: null, failed: null,
  authorized: 'A', cancel_in_flight: 'A', cancelled: 'C', denied: 'D',
}

describe('situationOf — estado do núcleo → situação gravada', () => {
  it.each(Object.entries(EXPECTED))('%s → %s', (state, letter) => {
    expect(situationOf(state as FiscalState)).toBe(letter)
  })

  it('são 9 estados, e a letra I (inutilizada) nunca sai de uma nota — é do NFE.E1.P8', () => {
    expect(Object.keys(EXPECTED)).toHaveLength(9)
    expect(Object.values(EXPECTED)).not.toContain('I')
    expect([...SEQUENCE_SITUATIONS]).toEqual(['A', 'C', 'D', 'I'])
  })

  it('pela voz do núcleo: A e N (cancelamento rejeitado) autorizam, K segue autorizada, C cancela, D denega; R, F, P, S e sem voz não gravam', () => {
    const of = (lastKind: any) => situationOf(fiscalStateOf({ lastKind }))
    expect(['A', 'N', 'K', 'C', 'D'].map(of)).toEqual(['A', 'A', 'A', 'C', 'D'])
    expect(['R', 'F', 'P', 'S', null].map(of)).toEqual([null, null, null, null, null])
    expect(situationOf(fiscalStateOf(null))).toBeNull()
  })

  it('estado fora do vocabulário falha alto', () => {
    expect(() => situationOf('outro' as FiscalState)).toThrow(/desconhecido/)
  })

  it('os CHECK da 088 têm nome próprio da tabela', () => {
    expect(new Set(SEQUENCE_CHECKS).size).toBe(6)
    for (const n of SEQUENCE_CHECKS) expect(n.startsWith('ck_invoice_sequence_control_')).toBe(true)
  })
})
