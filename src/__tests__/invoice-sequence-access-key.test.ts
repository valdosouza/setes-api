/// <reference types="jest" />
// NFE.E1.P6 (D-NE283) — o número da nota sai da chave de 44: modelo nas posições 21-22, série nas 23-25, número nas 26-34.
// Casos do vetor do Vault `fiscal-api/VETORES_TESTE/nfe-controle-sequencia.json` (SEQ-001 a SEQ-004), montados aqui: o vetor mora
// fora do repositório e o teste não o lê.
import { numberOfAccessKey } from '../shared/invoice-sequence-control'

/** DV da chave (módulo 11 sobre as 43 posições; cada caractere vale ASCII − 48 — RF-NFE-53, RF-NFE-33). */
function dv(p43: string): string {
  let sum = 0
  for (let i = 0; i < p43.length; i++) sum += (p43.charCodeAt(p43.length - 1 - i) - 48) * (2 + (i % 8))
  const r = sum % 11
  return r === 0 || r === 1 ? '0' : String(11 - r)
}
const keyOf = (cnpj: string, serie: string, number: string) => {
  const p43 = `412612${cnpj}55${serie}${number}148213057`
  expect(p43).toHaveLength(43)
  return p43 + dv(p43)
}

describe('numberOfAccessKey — modelo, série e número pela chave de 44', () => {
  it('as 43 posições do exemplo do MOC 7.00 com o DV do CHA-001: modelo 55, série 12, número 780', () => {
    const p43 = '5206043300991100250655012000000780026730161'
    expect(dv(p43)).toBe('5')
    expect(numberOfAccessKey(p43 + '5')).toEqual({ model: '55', serie: 12, number: 780 })
  })

  it('série 001 e número 000003138 saem como inteiros, sem zeros à esquerda', () => {
    expect(numberOfAccessKey(keyOf('33009911002506', '001', '000003138'))).toEqual({ model: '55', serie: 1, number: 3138 })
  })

  it('CNPJ alfanumérico nas posições 7 a 20 é aceito (a chave não é só dígito)', () => {
    const key = keyOf('AB12CD34EF5600', '001', '000000345')
    expect(/^\d{44}$/.test(key)).toBe(false)
    expect(numberOfAccessKey(key)).toEqual({ model: '55', serie: 1, number: 345 })
  })

  it('série 0 e o maior número do domínio', () => {
    expect(numberOfAccessKey(keyOf('33009911002506', '000', '999999999'))).toEqual({ model: '55', serie: 0, number: 999999999 })
  })

  it('chave nula, vazia ou com tamanho diferente de 44 é recusada (a recusa mora na função)', () => {
    expect(() => numberOfAccessKey(null)).toThrow(/44 posições \(nula\)/)
    expect(() => numberOfAccessKey(undefined)).toThrow(/44 posições/)
    expect(() => numberOfAccessKey('')).toThrow(/44 posições \(0 posições\)/)
    expect(() => numberOfAccessKey(keyOf('33009911002506', '001', '000003138').slice(0, 43))).toThrow(/43 posições/)
    expect(() => numberOfAccessKey(keyOf('33009911002506', '001', '000003138') + '0')).toThrow(/45 posições/)
  })

  it('trecho do modelo, série ou número com letra, e número zero, são recusados', () => {
    expect(() => numberOfAccessKey(keyOf('33009911002506', '0A1', '000003138'))).toThrow(/não numéricos/)
    expect(() => numberOfAccessKey(keyOf('33009911002506', '001', '000000000'))).toThrow(/número de nota zero/)
  })
})
