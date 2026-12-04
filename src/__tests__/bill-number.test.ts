/// <reference types="jest" />
// NFE.E1.P6.T5 (D-NE303; fecha a pendência da D-NE266) — a troca do número do título quando o número da nota chega: todos os
// títulos vivos do pedido com o nome de nascimento (`pedido/pedido-parcela`) passam a `pedido/nota-parcela`, sem condição de baixa
// nem de boleto; cheque e compensação não são tocados; repetir não muda nada.
import { billNumberOf, renumberInvoiceBills } from '../shared/bill-number'
import { SequenceFakeDb } from '../test-setup/sequence-fake-db'

const S = 'setes_teste'
const INST = 7

describe('billNumberOf — o texto do número do título', () => {
  it('pedido/nota-parcela com número; sem número o pedido entra no lugar da nota (D-NE266)', () => {
    expect(billNumberOf(1500, '7', 2)).toBe('1500/7-2')
    expect(billNumberOf(1500, null, 1)).toBe('1500/1500-1')
  })
})

describe('renumberInvoiceBills — troca pelo número da nota', () => {
  let db: SequenceFakeDb
  beforeEach(() => { db = new SequenceFakeDb(INST) })

  it('todos os títulos de nascimento do pedido trocam, e a função diz quantos', async () => {
    db.bills.push({ orderId: 1500, parcel: 1, number: '1500/1500-1' }, { orderId: 1500, parcel: 2, number: '1500/1500-2' },
      { orderId: 1500, parcel: 3, number: '1500/1500-3' })
    expect(await renumberInvoiceBills(db, S, INST, 1500, '3138')).toBe(3)
    expect(db.bills.map(b => b.number)).toEqual(['1500/3138-1', '1500/3138-2', '1500/3138-3'])
  })

  it('sem condição de baixa nem de boleto: o comando só olha pedido, parcela e o texto de nascimento', async () => {
    db.bills.push({ orderId: 1500, parcel: 1, number: '1500/1500-1' })
    await renumberInvoiceBills(db, S, INST, 1500, '3138')
    const sql = db.log.join(' | ')
    expect(sql).not.toMatch(/tb_financial_payment|tb_bank_slip|situation|stage|paid/i)
    expect(db.writes()).toEqual([
      "UPDATE `setes_teste`.tb_financial_bills SET number = ?, updated_at = NOW() WHERE tb_institution_id = ? AND tb_order_id = ? AND terminal = 0 AND parcel = ? AND deleted = 'N' AND number = ?",
    ])
  })

  it('só o título com o nome de nascimento DA PARCELA troca: texto de cheque, de compensação ou já trocado fica', async () => {
    db.bills.push(
      { orderId: 1500, parcel: 1, number: '1500/1500-1' },
      { orderId: 1500, parcel: 2, number: '1500/CH-1' },          // cheque
      { orderId: 1500, parcel: 3, number: '1500/PA-1' },          // compensação
      { orderId: 1500, parcel: 4, number: '1500/PA-C4' },
      { orderId: 1500, parcel: 5, number: '1500/77-5' },          // já tem número de nota
      { orderId: 1500, parcel: 6, number: '1500/1500-1' },        // nome de nascimento de OUTRA parcela: não é o desta
    )
    expect(await renumberInvoiceBills(db, S, INST, 1500, '3138')).toBe(1)
    expect(db.bills.map(b => b.number)).toEqual(['1500/3138-1', '1500/CH-1', '1500/PA-1', '1500/PA-C4', '1500/77-5', '1500/1500-1'])
  })

  it('títulos de OUTRO pedido e título excluído não são tocados', async () => {
    db.bills.push({ orderId: 1500, parcel: 1, number: '1500/1500-1' }, { orderId: 1501, parcel: 1, number: '1501/1501-1' },
      { orderId: 1500, parcel: 2, number: '1500/1500-2', deleted: true })
    expect(await renumberInvoiceBills(db, S, INST, 1500, '3138')).toBe(1)
    expect(db.bills.map(b => b.number)).toEqual(['1500/3138-1', '1501/1501-1', '1500/1500-2'])
  })

  it('repetir não muda nada', async () => {
    db.bills.push({ orderId: 1500, parcel: 1, number: '1500/1500-1' })
    await renumberInvoiceBills(db, S, INST, 1500, '3138')
    db.log.length = 0
    expect(await renumberInvoiceBills(db, S, INST, 1500, '3138')).toBe(0)
    expect(db.writes()).toEqual([])
    expect(db.bills[0].number).toBe('1500/3138-1')
  })

  it('o número da nota igual ao do pedido: o texto já é o certo, nada a gravar', async () => {
    db.bills.push({ orderId: 1500, parcel: 1, number: '1500/1500-1' })
    expect(await renumberInvoiceBills(db, S, INST, 1500, '1500')).toBe(0)
    expect(db.writes()).toEqual([])
  })

  it('pedido sem título: zero; número fora do domínio e schema inválido falham alto', async () => {
    expect(await renumberInvoiceBills(db, S, INST, 1500, '3138')).toBe(0)
    await expect(renumberInvoiceBills(db, S, INST, 1500, '003138')).rejects.toThrow(/fora do domínio/)
    await expect(renumberInvoiceBills(db, S, INST, 1500, '')).rejects.toThrow(/fora do domínio/)
    await expect(renumberInvoiceBills(db, 'a`b', INST, 1500, '3138')).rejects.toThrow(/schema inválido/)
  })
})
