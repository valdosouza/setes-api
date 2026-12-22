// setes-api:IBS.E9.P2, mudança 1 da ficha `D:\Vault\projetos\setes-api\SUBJECT\FATURAMENTO\ficha-ibs-e9-p2-conferencia-titulos-nfse.md`:
// o veredito PURO da conferência dos títulos da NFS-e com os valores do fisco (D-IB12, D-IB148, D-IB151 a D-IB154).
// Casos do vetor do Vault `fiscal-api/VETORES_TESTE/nfse-vtotnf.json` (RF-PRC-08), cópia conferida por sha256: cada VTN dá o
// `vTotNF` que o fisco devolve; o líquido do ERP é o `vLiq` do caso.
import {
  ServiceTitleCheckError, centsOfCanonical, serviceTitleCheckVerdict, textOfCents,
} from '@shared/service-title-check'
import { VectorCase, loadIbscbsVector } from '../test-setup/ibscbs-vectors'

type VtnInput = { opSimpNac: number; regApIBSCBSSN: number | null; anoCompetencia: number; vLiq: string; vCBS: string; vIBSTot: string }

const authority = (totalInvoiceValue: string, ibsTotalValue = '0.00', cbsValue = '0.00') =>
  ({ totalInvoiceValue, ibsTotalValue, cbsValue })

describe('IBS.E9.P2 — veredito com o vetor nfse-vtotnf.json', () => {
  const cases: VectorCase<VtnInput, { vTotNF: string }>[] = loadIbscbsVector('nfse-vtotnf.json').casos
  const expected: Record<string, string> = {
    'VTN-001': 'confere', 'VTN-004': 'confere', 'VTN-006': 'confere', 'VTN-008': 'confere', 'VTN-010': 'confere',
    'VTN-007': 'confere',            // DAS de 2027: vTotNF = vLiq (D-IB154)
    'VTN-002': 'diverge-maior', 'VTN-005': 'diverge-maior', 'VTN-003': 'diverge-maior',   // vLiq + vCBS + vIBSTot em 2027
    'VTN-009': 'diverge-maior',      // regApIBSCBSSN 2 em 2027: vLiq + vIBSTot
  }

  it('o vetor tem os 10 casos, todos com veredito esperado', () => {
    expect(cases.map(c => c.id).sort()).toEqual(Object.keys(expected).sort())
  })

  it.each(['VTN-001', 'VTN-002', 'VTN-003', 'VTN-004', 'VTN-005', 'VTN-006', 'VTN-007', 'VTN-008', 'VTN-009', 'VTN-010'])(
    '%s', id => {
      const c = cases.find(x => x.id === id)!
      const das = c.entrada.opSimpNac === 3 && c.entrada.regApIBSCBSSN === 1 && c.entrada.anoCompetencia >= 2027
      const r = serviceTitleCheckVerdict({
        authority: authority(c.saida.vTotNF, c.entrada.vIBSTot, c.entrada.vCBS),
        erpNetValue: c.entrada.vLiq, complementsValue: '0.00', simplesDasActive: das,
      })
      expect(r.verdict).toBe(expected[id])
    })

  it('VTN-009: a diferença é só o vIBSTot (o vCBS é 0,00)', () => {
    const c = cases.find(x => x.id === 'VTN-009')!
    const r = serviceTitleCheckVerdict({
      authority: authority(c.saida.vTotNF, c.entrada.vIBSTot, c.entrada.vCBS),
      erpNetValue: c.entrada.vLiq, complementsValue: '0.00', simplesDasActive: false,
    })
    expect(r.difference).toBe('10.00')
  })
})

describe('IBS.E9.P2 — casos próprios do veredito', () => {
  const base = { erpNetValue: '1000.00', complementsValue: '0.00', simplesDasActive: false }

  it('confere no limite de R$ 0,01, para mais e para menos', () => {
    expect(serviceTitleCheckVerdict({ ...base, authority: authority('1000.01') })).toEqual({ verdict: 'confere', difference: '0.01' })
    expect(serviceTitleCheckVerdict({ ...base, authority: authority('999.99') })).toEqual({ verdict: 'confere', difference: '-0.01' })
  })

  it('diverge-maior com R$ 0,02', () => {
    expect(serviceTitleCheckVerdict({ ...base, authority: authority('1000.02') })).toEqual({ verdict: 'diverge-maior', difference: '0.02' })
  })

  it('diverge-menor com R$ 0,02 a menos', () => {
    expect(serviceTitleCheckVerdict({ ...base, authority: authority('999.98') })).toEqual({ verdict: 'diverge-menor', difference: '-0.02' })
  })

  it('explicada-das: diferença = vIBSTot + vCBS com o Simples no DAS na data (rede de segurança, D-IB154)', () => {
    const r = serviceTitleCheckVerdict({ ...base, simplesDasActive: true, authority: authority('1100.00', '10.00', '90.00') })
    expect(r).toEqual({ verdict: 'explicada-das', difference: '100.00' })
  })

  it('explicada-das aceita R$ 0,01 de folga sobre o IBS/CBS; R$ 0,02 já é diverge-maior', () => {
    expect(serviceTitleCheckVerdict({ ...base, simplesDasActive: true, authority: authority('1100.01', '10.00', '90.00') }).verdict)
      .toBe('explicada-das')
    expect(serviceTitleCheckVerdict({ ...base, simplesDasActive: true, authority: authority('1100.02', '10.00', '90.00') }).verdict)
      .toBe('diverge-maior')
  })

  it('a mesma diferença fora do DAS (regime regular) é diverge-maior', () => {
    expect(serviceTitleCheckVerdict({ ...base, authority: authority('1100.00', '10.00', '90.00') }).verdict).toBe('diverge-maior')
  })

  it('o complemento já gerado entra na conta (D-IB150): fecha a diferença', () => {
    const r = serviceTitleCheckVerdict({ ...base, complementsValue: '100.00', authority: authority('1100.00', '10.00', '90.00') })
    expect(r).toEqual({ verdict: 'confere', difference: '0.00' })
  })

  it('sem os valores do fisco: nao-conferido, nunca confere (D-IB152)', () => {
    expect(serviceTitleCheckVerdict({ ...base, authority: null })).toEqual({ verdict: 'nao-conferido', difference: null })
  })

  it('ISS retido: o líquido do ERP é a base (D-IB153) — 100,00 com 5% retido confere com vTotNF 95,00', () => {
    const r = serviceTitleCheckVerdict({ ...base, erpNetValue: '95.00', authority: authority('95.00') })
    expect(r.verdict).toBe('confere')
  })

  it('valor no limite do DECIMAL(17,2) sem perda (fato V3)', () => {
    const r = serviceTitleCheckVerdict({
      ...base, erpNetValue: '999999999999999.98', authority: authority('999999999999999.99'),
    })
    expect(r).toEqual({ verdict: 'confere', difference: '0.01' })
  })

  it.each([
    ['vírgula', '1000,00'], ['uma casa', '1000.0'], ['três casas', '1000.000'], ['zero à esquerda', '01000.00'],
    ['sinal', '-1.00'], ['número JS', 1000], ['16 dígitos', '1000000000000000.00'], ['vazio', ''], ['nulo', null],
  ])('texto fora do formato canônico falha alto: %s', (_n, value) => {
    expect(() => serviceTitleCheckVerdict({ ...base, authority: authority(value as string) })).toThrow(ServiceTitleCheckError)
    expect(() => serviceTitleCheckVerdict({ ...base, erpNetValue: value as string, authority: null })).toThrow(ServiceTitleCheckError)
  })

  it('centavos e texto vão e voltam', () => {
    expect(centsOfCanonical('x', '0.05')).toBe(5n)
    expect(textOfCents(-5n)).toBe('-0.05')
    expect(textOfCents(123456n)).toBe('1234.56')
  })
})
