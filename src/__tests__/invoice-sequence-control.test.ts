/// <reference types="jest" />
// NFE.E1.P6.T2 e T5 (D-NE259, D-NE301, D-NE302, D-NE303) — o escritor único da tabela de controle de sequência, a cópia por nota,
// a releitura das autorizadas e a leitura da sequência. Banco simulado (src/test-setup/sequence-fake-db.ts); a voz do fisco entra pela
// porta `@shared/fiscal-voice`, simulada. Casos do vetor do Vault `fiscal-api/VETORES_TESTE/nfe-controle-sequencia.json`
// (SEQ-010 a SEQ-022; SEQ-023 a SEQ-028 da versão 2, NFE.E1.P9), montados aqui.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() } }))
jest.mock('../shared/fiscal-voice', () => ({
  __esModule: true,
  readServiceVoiceOfLife: jest.fn(async () => []),
  readMerchandiseVoiceOfLife: jest.fn(),
  readServiceVoicesOfLives: jest.fn(async () => []),
}))

import { readMerchandiseVoiceOfLife, readServiceVoiceOfLife } from '../shared/fiscal-voice'
import {
  syncInvoiceSequence, recheckAuthorizedLines, readSequence, recordSequenceLine, SequenceLine, recordEndedLifeSequenceLine,
} from '../shared/invoice-sequence-control'
import { SequenceFakeDb, attempt, accessKeyOf } from '../test-setup/sequence-fake-db'
import { setInvoiceNumberFromFisco, lockInvoice, lockInvoiceAnyState } from '../shared/invoice'

const S = 'setes_teste'
const INST = 7
const voice = readMerchandiseVoiceOfLife as jest.Mock
/** A voz por nota e vida: `voices['10:1'] = [tentativas]`. */
let voices: Record<string, any[]>
let db: SequenceFakeDb

beforeEach(() => {
  db = new SequenceFakeDb(INST)
  voices = {}
  voice.mockReset()
  voice.mockImplementation(async (_q: unknown, _inst: number, invoiceId: number, lifeEvent: number) => voices[`${invoiceId}:${lifeEvent}`] ?? [])
  ;(readServiceVoiceOfLife as jest.Mock).mockClear()
})

const invoice55 = (id: number, lifeEvent = 1, number: string | null = null) =>
  db.invoices.set(id, { id, number, serie: '1', model: '55', lifeEvent })
const sync = (id: number) => syncInvoiceSequence(db.connection() as any, S, INST, id)
const axis = (environment: 'H' | 'P' = 'H', serie = 1) => ({ institutionId: INST, model: '55', serie, environment })

describe('syncInvoiceSequence — cópia por nota', () => {
  it('autorizada: grava a linha A, leva o número à nota (sem zeros à esquerda) e troca os títulos de nascimento', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' }, { orderId: 10, parcel: 2, number: '10/10-2' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 3138, lastKind: 'A', recorded: true })]
    const out = await sync(10)
    expect(out).toEqual({ orderId: 10, invoiceNumber: '3138', situation: 'A', billsRenumbered: 2, pending: null })
    expect(db.lines).toEqual([{
      institutionId: INST, model: '55', serie: 1, environment: 'H', number: 3138, situation: 'A', invoiceId: 10, terminal: 0,
      lifeEvent: 1, accessKey: accessKeyOf(1, 3138), dtRecord: '2026-12-03 12:00:05', note: null,
    }])
    expect(db.invoices.get(10)!.number).toBe('3138')
    expect(db.bills.map(b => b.number)).toEqual(['10/3138-1', '10/3138-2'])
  })

  it('a trava da nota é o 1º comando e a voz é lida pela vida que ela deu, com o ramo de mercadoria', async () => {
    invoice55(10, 4)
    voices['10:4'] = [attempt({ invoiceId: 10, lifeEvent: 4, number: 5, lastKind: 'A', recorded: true })]
    await sync(10)
    expect(db.log[0]).toMatch(/^SELECT id, number, serie, model, value, status FROM `setes_teste`\.tb_invoice .* FOR UPDATE$/)
    expect(voice).toHaveBeenCalledTimes(1)
    expect(voice.mock.calls[0].slice(1)).toEqual([INST, 10, 4])
  })

  it('repetir a cópia não duplica a linha nem troca título de novo', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 7, lastKind: 'A', recorded: true })]
    await sync(10)
    const again = await sync(10)
    expect(again).toEqual({ orderId: 10, invoiceNumber: '7', situation: 'A', billsRenumbered: 0, pending: null })
    expect(db.lines).toHaveLength(1)
    expect(db.bills[0].number).toBe('10/7-1')
  })

  it('cancelada depois de autorizada: a linha vira C, com a data do cancelamento, e NÃO volta a A', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 12, lastKind: 'A', recorded: true })]
    await sync(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 12, lastKind: 'C', recorded: true, lastDh: '2026-12-04 09:00:00' })]
    expect((await sync(10)).situation).toBe('C')
    expect(db.lines[0]).toMatchObject({ situation: 'C', dtRecord: '2026-12-04 09:00:00' })
    // uma leitura atrasada que ainda diga "autorizada" não desfaz o cancelamento
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 12, lastKind: 'A', recorded: true })]
    expect((await sync(10)).situation).toBe('C')
    expect(db.lines).toHaveLength(1)
    expect(db.lines[0]).toMatchObject({ situation: 'C', dtRecord: '2026-12-04 09:00:00' })
    expect(db.invoices.get(10)!.number).toBe('12')
  })

  it('a 1ª cópia já chega cancelada (S11): linha C, e o número chega à nota e ao título do mesmo jeito', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 13, lastKind: 'C', recorded: true })]
    expect(await sync(10)).toEqual({ orderId: 10, invoiceNumber: '13', situation: 'C', billsRenumbered: 1, pending: null })
    expect(db.lines[0].situation).toBe('C')
  })

  it('denegada: linha D (o número queimou), número na nota; D é final', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 14, environment: 'P', lastKind: 'D', recorded: true })]
    expect(await sync(10)).toMatchObject({ invoiceNumber: '14', situation: 'D', billsRenumbered: 1 })
    expect(db.bills[0].number).toBe('10/14-1')                 // S11: o título troca em toda situação que o fisco registrou
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 14, environment: 'P', lastKind: 'C', recorded: true })]
    expect((await sync(10)).situation).toBe('D')
    expect(db.lines).toEqual([expect.objectContaining({ environment: 'P', number: 14, situation: 'D' })])
  })

  it('a 1ª cópia chega com o pedido de cancelamento EM VOO: a linha A nasce SEM data (a última voz é a do pedido, não a da autorização — ADV-04)', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 50, lastKind: 'K', recorded: true, lastDh: '2026-12-08 10:00:00' })]
    expect((await sync(10)).situation).toBe('A')
    expect(db.lines[0]).toMatchObject({ situation: 'A', dtRecord: null })
    // e o cancelamento que o fisco registrar depois grava a data dele
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 50, lastKind: 'C', recorded: true, lastDh: '2026-12-08 10:05:00' })]
    expect((await sync(10)).situation).toBe('C')
    expect(db.lines[0]).toMatchObject({ situation: 'C', dtRecord: '2026-12-08 10:05:00' })
  })

  it('pedido de cancelamento em voo (K) ou rejeitado (N): a nota segue autorizada', async () => {
    invoice55(10); invoice55(11)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 50, lastKind: 'K', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 51, lastKind: 'N', recorded: true })]
    expect((await sync(10)).situation).toBe('A')
    expect((await sync(11)).situation).toBe('A')
  })

  it.each([
    ['rejeitada', 'R'], ['sem resposta (falha)', 'F'], ['em processamento', 'P'], ['em voo, sem voz', null],
  ])('%s: NÃO grava linha, não numera a nota, não troca título — e devolve o número que a tentativa usa', async (_label, kind) => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 15, environment: 'P', lastKind: kind, recorded: false })]
    expect(await sync(10)).toEqual({
      orderId: 10, invoiceNumber: null, situation: null, billsRenumbered: 0,
      pending: { model: '55', serie: 1, environment: 'P', number: 15 },
    })
    expect(db.lines).toEqual([])
    expect(db.writes()).toEqual([])
    expect(db.invoices.get(10)!.number).toBeNull()
    expect(db.bills[0].number).toBe('10/10-1')
  })

  it('nunca transmitida (sem tentativa na vida): nada a copiar, nada pendente', async () => {
    invoice55(10)
    expect(await sync(10)).toEqual({ orderId: 10, invoiceNumber: null, situation: null, billsRenumbered: 0, pending: null })
    expect(db.writes()).toEqual([])
  })

  it('duas tentativas com o MESMO número (a 1ª rejeitada, a 2ª autorizada com chave nova): uma linha só, com a chave da registrada', async () => {
    invoice55(10)
    voices['10:1'] = [
      attempt({ invoiceId: 10, lifeEvent: 1, attempt: 1, number: 14, cnf: '10000005', lastKind: 'R', recorded: false }),
      attempt({ invoiceId: 10, lifeEvent: 1, attempt: 2, number: 14, cnf: '10000006', lastKind: 'A', recorded: true }),
    ]
    expect((await sync(10)).situation).toBe('A')
    expect(db.lines).toHaveLength(1)
    expect(db.lines[0].accessKey).toBe(accessKeyOf(1, 14, '10000006'))
  })

  it('homologação e produção são sequências independentes: o mesmo número dá duas linhas', async () => {
    invoice55(10); invoice55(11)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 30, environment: 'H', cnf: '10000013', lastKind: 'A', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 30, environment: 'P', cnf: '10000014', lastKind: 'A', recorded: true })]
    await sync(10); await sync(11)
    expect(db.lines.map(l => [l.environment, l.number, l.invoiceId])).toEqual([['H', 30, 10], ['P', 30, 11]])
  })

  it('séries diferentes são sequências diferentes', async () => {
    invoice55(10); db.invoices.set(11, { id: 11, number: null, serie: '2', model: '55', lifeEvent: 1 })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, serie: 1, number: 40, lastKind: 'A', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, serie: 2, number: 40, lastKind: 'A', recorded: true })]
    await sync(10); await sync(11)
    expect(db.lines.map(l => [l.serie, l.number])).toEqual([[1, 40], [2, 40]])
  })

  it('número diferente já gravado na nota, na mesma vida: 409 INVOICE_NUMBER_CONFLICT', async () => {
    invoice55(10, 1, '99')
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 3138, lastKind: 'A', recorded: true })]
    await expect(sync(10)).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBER_CONFLICT' })
    expect(db.invoices.get(10)!.number).toBe('99')
  })

  it('o número já está na sequência para OUTRO documento: 409 INVOICE_NUMBER_CONFLICT, antes de tocar a nota e o título', async () => {
    invoice55(10); invoice55(11)
    db.bills.push({ orderId: 11, parcel: 1, number: '11/11-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 60, cnf: '10000018', lastKind: 'A', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 60, cnf: '10000019', lastKind: 'A', recorded: true })]
    await sync(10)
    await expect(sync(11)).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBER_CONFLICT' })
    expect(db.invoices.get(11)!.number).toBeNull()
    expect(db.bills[0].number).toBe('11/11-1')
    expect(db.lines).toHaveLength(1)
  })

  it('modelo que o ERP numera (SE) não copia: nem lê a voz', async () => {
    db.invoices.set(10, { id: 10, number: '5', serie: '1', model: 'SE', lifeEvent: 1 })
    expect(await sync(10)).toEqual({ orderId: 10, invoiceNumber: '5', situation: null, billsRenumbered: 0, pending: null })
    expect(voice).not.toHaveBeenCalled()
    expect(readServiceVoiceOfLife).not.toHaveBeenCalled()
    expect(db.writes()).toEqual([])
  })

  it('nota sem vida (sincronizada da origem) não copia; nota inexistente = 404 INVOICE_NOT_FOUND', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: null })
    expect((await sync(10)).situation).toBeNull()
    expect(voice).not.toHaveBeenCalled()
    await expect(sync(999)).rejects.toMatchObject({ statusCode: 404, code: 'INVOICE_NOT_FOUND' })
  })

  it('a voz ilegível sobe como veio (503 da porta) e nada é gravado', async () => {
    invoice55(10)
    const unavailable = Object.assign(new Error('fora'), { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE' })
    voice.mockRejectedValueOnce(unavailable)
    await expect(sync(10)).rejects.toBe(unavailable)
    expect(db.writes()).toEqual([])
  })

  it('a chave com modelo diferente do da nota falha alto (linha da voz incoerente)', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 1 })
    const a = attempt({ invoiceId: 10, lifeEvent: 1, number: 8, lastKind: 'A', recorded: true })
    a.accessKey = a.accessKey.slice(0, 20) + '65' + a.accessKey.slice(22)
    voices['10:1'] = [a]
    await expect(sync(10)).rejects.toThrow(/modelo da chave \(65\) não é o da nota \(55\)/)
    expect(db.writes()).toEqual([])
  })
})

// NFE.E1.P9.T1 (D-NE307; ADV-02 do P6, PM-37) — a cópia da VIDA QUE ACABOU: a nota excluída pelo cancelamento local, ou o cabeçalho
// já revivido pelo refaturamento. Casos SEQ-023 a SEQ-028 do vetor (versão 2), montados aqui.
describe('recordEndedLifeSequenceLine — a cópia da vida que acabou (NFE.E1.P9)', () => {
  const ended = (id: number, opts?: { onlyIfDeleted?: boolean }) =>
    recordEndedLifeSequenceLine(db.connection() as any, S, INST, id, opts)
  const cancelled55 = (id: number, lifeEvent = 1) =>
    db.invoices.set(id, { id, number: null, serie: '1', model: '55', lifeEvent, deleted: true })

  it('nota EXCLUÍDA (cancelada no ERP antes do passo — a que a consulta confere) com a vida autorizada em H → linha A; não toca a nota nem os títulos', async () => {
    cancelled55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1', deleted: true })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 100, environment: 'H', lastKind: 'A', recorded: true })]
    expect(await ended(10)).toEqual({ orderId: 10, situation: 'A', pending: null })
    expect(db.lines).toEqual([expect.objectContaining({ environment: 'H', number: 100, situation: 'A', invoiceId: 10, lifeEvent: 1 })])
    expect(db.invoices.get(10)!.number).toBeNull()
    expect(db.bills[0].number).toBe('10/10-1')
    expect(db.writes()).toEqual([expect.stringMatching(/^INSERT INTO `setes_teste`\.tb_invoice_sequence_control /)])
  })

  it('a trava da nota em QUALQUER estado é o 1º comando (texto próprio, sem o filtro deleted); depois a view e o modelo do evento E', async () => {
    cancelled55(10, 3)
    voices['10:3'] = [attempt({ invoiceId: 10, lifeEvent: 3, number: 7, lastKind: 'A', recorded: true })]
    await ended(10)
    expect(db.log[0]).toBe("SELECT id, deleted FROM `setes_teste`.tb_invoice WHERE id = ? AND tb_institution_id = ? AND terminal = 0 FOR UPDATE")
    expect(db.log[1]).toMatch(/FROM `setes_teste`\.vw_invoice_life WHERE .* LOCK IN SHARE MODE$/)
    expect(db.log[2]).toMatch(/^SELECT model FROM `setes_teste`\.tb_invoice_event WHERE .* AND event = \? AND kind = 'E' AND deleted = 'N' LOCK IN SHARE MODE$/)
    expect(voice.mock.calls[0].slice(1)).toEqual([INST, 10, 3])
  })

  it('nota excluída: denegada (302) → linha D; cancelada no fisco (135) → linha C', async () => {
    cancelled55(10); cancelled55(11)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 101, environment: 'H', lastKind: 'D', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 103, environment: 'P', lastKind: 'C', recorded: true })]
    expect((await ended(10)).situation).toBe('D')
    expect((await ended(11)).situation).toBe('C')
    expect(db.lines.map(l => [l.environment, l.number, l.situation])).toEqual([['H', 101, 'D'], ['P', 103, 'C']])
  })

  it.each([
    ['rejeitada (225)', 'R'], ['sem resposta (falha)', 'F'],
  ])('%s: NÃO grava linha e devolve o número que a tentativa usa (SEQ-026)', async (_label, kind) => {
    cancelled55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 104, environment: 'P', lastKind: kind, recorded: false })]
    expect(await ended(10)).toEqual({ orderId: 10, situation: null, pending: { model: '55', serie: 1, environment: 'P', number: 104 } })
    expect(db.writes()).toEqual([])
  })

  it('nunca transmitida (sem tentativa na vida): nada gravado, nada pendente (SEQ-026)', async () => {
    cancelled55(10)
    expect(await ended(10)).toEqual({ orderId: 10, situation: null, pending: null })
    expect(db.writes()).toEqual([])
  })

  it('vida de modelo que o ERP numera (SE): nem lê a voz', async () => {
    db.invoices.set(10, { id: 10, number: '5', serie: '1', model: 'SE', lifeEvent: 1, deleted: true })
    expect(await ended(10)).toEqual({ orderId: 10, situation: null, pending: null })
    expect(voice).not.toHaveBeenCalled()
    expect(readServiceVoiceOfLife).not.toHaveBeenCalled()
  })

  it('sem nota, ou nota sem vida: nada (nunca 404 — a nota excluída também é achada)', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: null, deleted: true })
    expect(await ended(10)).toEqual({ orderId: 10, situation: null, pending: null })
    expect(await ended(999)).toEqual({ orderId: 999, situation: null, pending: null })
    expect(voice).not.toHaveBeenCalled()
    expect(db.writes()).toEqual([])
  })

  it('o número já está na sequência para OUTRO documento: 409 INVOICE_NUMBER_CONFLICT', async () => {
    invoice55(11)
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 60, cnf: '10000019', lastKind: 'A', recorded: true })]
    await sync(11)
    cancelled55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 60, cnf: '10000018', lastKind: 'A', recorded: true })]
    await expect(ended(10)).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBER_CONFLICT' })
    expect(db.lines).toEqual([expect.objectContaining({ number: 60, invoiceId: 11 })])
  })

  it('a voz ilegível sobe como veio (503 da porta) e nada é gravado', async () => {
    cancelled55(10)
    const unavailable = Object.assign(new Error('fora'), { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE' })
    voice.mockRejectedValueOnce(unavailable)
    await expect(ended(10)).rejects.toBe(unavailable)
    expect(db.writes()).toEqual([])
  })

  it('CABEÇALHO REVIVIDO (refaturamento): viva, sem número, modelo SE no cabeçalho e a vida anterior 55 → a linha da vida anterior, pelo modelo do evento E', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: 'SE', lifeEvent: 1, lifeModel: '55' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 106, lastKind: 'A', recorded: true })]
    expect(await ended(10)).toEqual({ orderId: 10, situation: 'A', pending: null })
    expect(db.lines).toEqual([expect.objectContaining({ model: '55', number: 106, situation: 'A', lifeEvent: 1 })])
    expect(db.invoices.get(10)).toMatchObject({ number: null, model: 'SE' })
  })

  it('a chave com modelo diferente do da VIDA falha alto (linha da voz incoerente)', async () => {
    cancelled55(10)
    const a = attempt({ invoiceId: 10, lifeEvent: 1, number: 8, lastKind: 'A', recorded: true })
    a.accessKey = a.accessKey.slice(0, 20) + '65' + a.accessKey.slice(22)
    voices['10:1'] = [a]
    await expect(ended(10)).rejects.toThrow(/modelo da chave \(65\) não é o da vida \(55\)/)
    expect(db.writes()).toEqual([])
  })

  it('onlyIfDeleted (a consulta): a nota VIVA — refaturada entre a lista e a trava — é pulada sem ler a voz', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 9, lastKind: 'A', recorded: true })]
    expect(await ended(10, { onlyIfDeleted: true })).toEqual({ orderId: 10, situation: null, pending: null })
    expect(voice).not.toHaveBeenCalled()
    expect(db.writes()).toEqual([])
    cancelled55(11)
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 10, lastKind: 'A', recorded: true })]
    expect((await ended(11, { onlyIfDeleted: true })).situation).toBe('A')
  })

  it('evento E sem modelo (só o retroativo de cabeçalho sem modelo — 042/046 copiam o do cabeçalho; o issueInvoice grava sempre o do faturamento): não é vida de 55 — nada, sem ler a voz', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 1, lifeModel: null, deleted: true })
    expect(await ended(10)).toEqual({ orderId: 10, situation: null, pending: null })
    expect(voice).not.toHaveBeenCalled()
    expect(db.writes()).toEqual([])
  })

  // De ponta a ponta pelo caminho REAL (gate socrático M1/B1): no cancelamento a porta é `syncInvoiceSequence` sobre a nota ainda
  // VIVA (billing.service → cancelInvoice); a nota cancelada com registro do fisco nunca é excluída; no refaturamento a porta é
  // `recordEndedLifeSequenceLine` sobre o cabeçalho já revivido (sem número) e a vida que a view devolve ainda é a anterior. Os
  // testes das portas estão em invoice-cancel.test.ts e invoice.test.ts; a cerca nfe-e1-p9-life-end-fence prende quem as preenche.
  // SEQ-023 e SEQ-024 são vidas de homologação canceladas SÓ no ERP antes da SETES-API#11 (CANC.E6.P1): a nota excluída com registro do
  // fisco não nasce mais (a autorizada é recusada no plano; a denegada fica viva), mas as que existem ainda são refaturadas.
  const revive = (id: number) => Object.assign(db.invoices.get(id)!, { deleted: false, number: null })   // o upsert do 55

  it('SEQ-023: autorizada em H e cancelada só no ERP antes da SETES-API#11: a cópia pela nota viva (linha A, número e títulos); excluída e refaturada, a cópia do revive acha a mesma linha — uma só', async () => {
    invoice55(10)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 100, environment: 'H', lastKind: 'A', recorded: true, cnf: '10000901' })]
    expect((await sync(10)).situation).toBe('A')                        // a cópia que a porta do cancelamento fez, antes das escritas dele
    expect(db.invoices.get(10)!.number).toBe('100')
    expect(db.bills[0].number).toBe('10/100-1')
    db.invoices.get(10)!.deleted = true; db.bills[0].deleted = true     // o cancelamento de então excluiu a nota e os títulos
    revive(10)
    expect(await ended(10)).toEqual({ orderId: 10, situation: 'A', pending: null })   // porta do revive
    expect(db.lines.map(l => [l.model, l.serie, l.environment, l.number, l.situation, l.invoiceId, l.lifeEvent]))
      .toEqual([['55', 1, 'H', 100, 'A', 10, 1]])
    expect(db.lines[0].accessKey).toBe('41261233009911002506550010000001001100009016')   // a chave do vetor
  })

  it('SEQ-024: denegada em H e cancelada no ERP antes da SETES-API#11: a cópia pela nota viva (D 101); excluída e refaturada, a cópia do revive repete D sem 2ª linha; a vida nova (E = 3) autorizada com 102: D 101 e A 102', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 101, environment: 'H', lastKind: 'D', recorded: true, cnf: '10000902' })]
    expect((await sync(10)).situation).toBe('D')
    expect(db.invoices.get(10)!.number).toBe('101')
    db.invoices.get(10)!.deleted = true
    revive(10)
    expect((await ended(10)).situation).toBe('D')
    db.invoices.get(10)!.lifeEvent = 3                                  // o evento E novo: a vida 3 (E1, C2, E3)
    voices['10:3'] = [attempt({ invoiceId: 10, lifeEvent: 3, number: 102, environment: 'H', lastKind: 'A', recorded: true, cnf: '10000903' })]
    expect((await sync(10)).situation).toBe('A')
    expect(db.lines.map(l => [l.environment, l.number, l.situation, l.lifeEvent])).toEqual([['H', 101, 'D', 1], ['H', 102, 'A', 3]])
    expect(db.lines.map(l => l.accessKey)).toEqual([
      '41261233009911002506550010000001011100009021', '41261233009911002506550010000001021100009037',
    ])
    expect(db.invoices.get(10)!.number).toBe('102')
  })

  it('SEQ-025: cancelada no fisco em P (135) sem cópia depois do evento — o cancelamento no ERP mantém a nota viva (registro fiscal) e a porta copia pela nota: linha C', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 103, environment: 'P', lastKind: 'C', recorded: true, cnf: '10000904' })]
    expect((await sync(10)).situation).toBe('C')
    expect(db.lines.map(l => [l.environment, l.number, l.situation, l.accessKey]))
      .toEqual([['P', 103, 'C', '41261233009911002506550010000001031100009042']])
  })

  it('SEQ-027: a mesma vida copiada depois do evento (A), no cancelamento com o registro do fisco (C; a nota fica viva) e na consulta (releitura): uma linha só, A → C, sem voltar', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 105, lastKind: 'A', recorded: true, cnf: '10000906' })]
    expect((await sync(10)).situation).toBe('A')
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 105, lastKind: 'C', recorded: true, cnf: '10000906', lastDh: '2026-12-04 10:00:00' })]
    expect((await sync(10)).situation).toBe('C')
    await recheckAuthorizedLines(db.pool(), S, axis(), 100, 110)
    expect(db.lines).toEqual([expect.objectContaining({ number: 105, situation: 'C', dtRecord: '2026-12-04 10:00:00', accessKey: '41261233009911002506550010000001051100009063' })])
  })

  it('SEQ-028: vida antiga (cancelada no ERP ANTES do passo, sem linha) — a cópia do refaturamento grava a linha A da vida que acabou', async () => {
    // o cabeçalho acabou de ser revivido pelo upsert; nenhuma linha da vida 1 existe (o cancelamento foi antes do NFE.E1.P9)
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 1 })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 106, environment: 'H', lastKind: 'A', recorded: true, cnf: '10000907' })]
    expect(db.lines).toEqual([])
    expect(await ended(10)).toEqual({ orderId: 10, situation: 'A', pending: null })
    expect(db.lines.map(l => [l.model, l.serie, l.environment, l.number, l.situation, l.accessKey]))
      .toEqual([['55', 1, 'H', 106, 'A', '41261233009911002506550010000001061100009079']])
    expect(db.invoices.get(10)!.number).toBeNull()                      // a vida nova nasce sem número (D-NE257)
  })
})

describe('lockInvoiceAnyState — a nota em qualquer estado (NFE.E1.P9)', () => {
  it('diz se está viva, a vida e o modelo do evento E; sem nota = null; o lockInvoice segue com os mesmos 2 comandos', async () => {
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: 'SE', lifeEvent: 2, lifeModel: '55', deleted: true })
    expect(await lockInvoiceAnyState(db.connection() as any, S, INST, 10))
      .toEqual({ id: 10, alive: false, lifeEvent: 2, lifeModel: '55', lastEvent: 2, lastKind: 'E' })
    expect(await lockInvoiceAnyState(db.connection() as any, S, INST, 999)).toBeNull()
    invoice55(11)
    db.log = []
    await lockInvoice(db.connection() as any, S, INST, 11)
    expect(db.log).toHaveLength(2)
    expect(db.log[0]).toMatch(/^SELECT id, number, serie, model, value, status FROM `setes_teste`\.tb_invoice WHERE .* AND deleted = 'N' FOR UPDATE$/)
    expect(db.log[1]).toMatch(/^SELECT life_event AS lifeEvent, last_event AS lastEvent, last_kind AS lastKind FROM `setes_teste`\.vw_invoice_life /)
  })
})

describe('recordSequenceLine — o único escritor', () => {
  const line = (over: Partial<SequenceLine> = {}): SequenceLine => ({
    institutionId: INST, model: '55', serie: 1, environment: 'H', number: 9, situation: 'A', invoiceId: 10, terminal: 0, lifeEvent: 1,
    accessKey: accessKeyOf(1, 9), dtRecord: '2026-12-03 12:00:05', note: null, ...over,
  })

  it('é um INSERT … ON DUPLICATE KEY UPDATE com a guarda A → C pela mesma chave, e a situação é a ÚLTIMA atribuição', async () => {
    await recordSequenceLine(db, S, line())
    const sql = db.writes()[0]
    expect(sql).toMatch(/^INSERT INTO `setes_teste`\.tb_invoice_sequence_control .* ON DUPLICATE KEY UPDATE /)
    const guard = "(situation COLLATE utf8mb4_bin = 'A' AND VALUES(situation) = 'C' AND access_key = VALUES(access_key))"
    const update = sql.slice(sql.indexOf('ON DUPLICATE KEY UPDATE'))
    expect(update).toBe(`ON DUPLICATE KEY UPDATE dt_record = IF(${guard}, VALUES(dt_record), dt_record), updated_at = IF(${guard}, NOW(), updated_at), situation = IF(${guard}, 'C', situation)`)
    // nota, vida e chave nunca são regravadas numa linha que já existe
    expect(update).not.toMatch(/tb_invoice_id|life_event|terminal|access_key =(?! VALUES)/)
    expect(db.writes()).toHaveLength(1)
  })

  it('devolve a linha como ficou no banco', async () => {
    expect(await recordSequenceLine(db, S, line())).toEqual(line())
    expect(await recordSequenceLine(db, S, line({ situation: 'C', dtRecord: '2026-12-05 08:00:00' })))
      .toEqual(line({ situation: 'C', dtRecord: '2026-12-05 08:00:00' }))
    expect(await recordSequenceLine(db, S, line({ situation: 'A' }))).toMatchObject({ situation: 'C' })
  })

  it('recusa a inutilizada COM nota, vida, chave ou terminal (NFE.E1.P8), linha de nota sem nota ou sem vida, e valor fora do domínio — antes de qualquer comando', async () => {
    const voided = { situation: 'I' as const, invoiceId: null, lifeEvent: null, accessKey: null, terminal: null }
    await expect(recordSequenceLine(db, S, line({ ...voided, invoiceId: 10 }))).rejects.toThrow(/inutilizada não tem nota, vida, chave nem terminal/)
    await expect(recordSequenceLine(db, S, line({ ...voided, lifeEvent: 1 }))).rejects.toThrow(/inutilizada não tem/)
    await expect(recordSequenceLine(db, S, line({ ...voided, accessKey: accessKeyOf(1, 3138) }))).rejects.toThrow(/inutilizada não tem/)
    await expect(recordSequenceLine(db, S, line({ ...voided, terminal: 0 }))).rejects.toThrow(/inutilizada não tem/)
    await expect(recordSequenceLine(db, S, line({ invoiceId: null }))).rejects.toThrow(/sem nota ou sem vida/)
    await expect(recordSequenceLine(db, S, line({ lifeEvent: null }))).rejects.toThrow(/sem nota ou sem vida/)
    await expect(recordSequenceLine(db, S, line({ model: '57' }))).rejects.toThrow(/modelo "57"/)
    await expect(recordSequenceLine(db, S, line({ serie: 1000 }))).rejects.toThrow(/série 1000/)
    await expect(recordSequenceLine(db, S, line({ environment: 'X' as any }))).rejects.toThrow(/ambiente "X"/)
    await expect(recordSequenceLine(db, S, line({ number: 0 }))).rejects.toThrow(/número 0/)
    await expect(recordSequenceLine(db, S, line({ situation: 'P' as any }))).rejects.toThrow(/situação "P"/)
    await expect(recordSequenceLine(db, 'x`; DROP', line())).rejects.toThrow(/schema inválido/)
    expect(db.log).toEqual([])
  })
})

describe('recheckAuthorizedLines — releitura das autorizadas pela vida gravada na linha', () => {
  it('linha A cuja nota foi cancelada no fisco vira C; as demais ficam; não toca nota nem título', async () => {
    invoice55(10); invoice55(11)
    db.bills.push({ orderId: 10, parcel: 1, number: '10/10-1' })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 21, lastKind: 'A', recorded: true })]
    await sync(10); await sync(11)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'C', recorded: true, lastDh: '2026-12-06 10:00:00' })]
    db.log.length = 0
    expect(await recheckAuthorizedLines(db.pool(), S, axis(), 1, 1000)).toBe(1)
    expect(db.lines.map(l => [l.number, l.situation])).toEqual([[20, 'C'], [21, 'A']])
    // só a tabela de controle é escrita; a nota e o título não são nem lidos
    expect(db.writes()).toHaveLength(1)
    expect(db.log.some(t => /tb_invoice\b|vw_invoice_life|tb_financial_bills/.test(t))).toBe(false)
    expect(db.bills[0].number).toBe('10/20-1')
  })

  it('a nota segue autorizada: a voz é lida SEM transação e sem trava — nenhuma conexão aberta, nada gravado (ADV-05)', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    db.log.length = 0; db.opened = 0; db.released = 0
    expect(await recheckAuthorizedLines(db.pool(), S, axis(), 20, 20)).toBe(0)
    expect(db.log).toHaveLength(1)                            // só a lista das autorizadas
    expect(db.log[0]).not.toMatch(/FOR UPDATE/)
    expect([db.opened, db.released]).toEqual([0, 0])
  })

  it('o fisco cancelou: transação curta, a LINHA travada (FOR UPDATE) é o 1º comando, e a conexão volta ao pool', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'C', recorded: true })]
    db.log.length = 0; db.opened = 0; db.released = 0
    await recheckAuthorizedLines(db.pool(), S, axis(), 20, 20)
    const begin = db.log.indexOf('BEGIN')
    expect(begin).toBe(1)
    expect(db.log[begin + 1]).toMatch(/^SELECT situation, .*tb_invoice_sequence_control WHERE .* FOR UPDATE$/)
    expect(db.log[db.log.length - 1]).toBe('COMMIT')
    expect([db.opened, db.released]).toEqual([1, 1])
  })

  it('a linha mudou entre a lista e a trava (outra cópia já a cancelou, ou é de outra vida): nada é gravado', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'C', recorded: true })]
    const pool = db.pool()
    const getConnection = pool.getConnection
    pool.getConnection = async () => { db.lines[0].lifeEvent = 9; return getConnection() }      // muda logo antes da trava
    db.log.length = 0
    expect(await recheckAuthorizedLines(pool, S, axis(), 20, 20)).toBe(0)
    expect(db.writes()).toEqual([])
    expect(db.lines[0].situation).toBe('A')
    expect(db.log[db.log.length - 1]).toBe('COMMIT')
  })

  it('a nota já refaturada em OUTRA vida: a linha da vida antiga é relida pela vida gravada nela (life_event) e vira C', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 60, cnf: '10000018', lastKind: 'A', recorded: true })]
    await sync(10)
    // refaturada: vida 3, o número do cabeçalho zerado; na vida 1 o fisco registrou o cancelamento
    db.invoices.set(10, { id: 10, number: null, serie: '1', model: '55', lifeEvent: 3 })
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 60, cnf: '10000018', lastKind: 'C', recorded: true })]
    voices['10:3'] = [attempt({ invoiceId: 10, lifeEvent: 3, attempt: 2, number: 61, cnf: '10000019', lastKind: 'A', recorded: true })]
    voice.mockClear()
    expect(await recheckAuthorizedLines(db.pool(), S, axis(), 60, 60)).toBe(1)
    expect(voice.mock.calls.map(c => c.slice(1))).toEqual([[INST, 10, 1]])
    expect(db.lines).toEqual([expect.objectContaining({ number: 60, situation: 'C', lifeEvent: 1 })])
    expect(db.invoices.get(10)!.number).toBeNull()
    // e a cópia por nota da vida nova grava a linha dela, ao lado
    await sync(10)
    expect(db.lines.map(l => [l.number, l.situation, l.lifeEvent])).toEqual([[60, 'C', 1], [61, 'A', 3]])
    expect(db.invoices.get(10)!.number).toBe('61')
  })

  it('só olha as linhas A do eixo e do intervalo pedidos (C e D não são relidas; outro ambiente não entra)', async () => {
    invoice55(10); invoice55(11); invoice55(12)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 1, lastKind: 'D', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 2, environment: 'P', lastKind: 'A', recorded: true })]
    voices['12:1'] = [attempt({ invoiceId: 12, lifeEvent: 1, number: 500, lastKind: 'A', recorded: true })]
    await sync(10); await sync(11); await sync(12)
    voice.mockClear()
    expect(await recheckAuthorizedLines(db.pool(), S, axis('H'), 1, 100)).toBe(0)
    expect(voice).not.toHaveBeenCalled()
  })

  it('voz que não é do documento da linha (outro número) não muda nada', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 99, lastKind: 'C', recorded: true })]
    expect(await recheckAuthorizedLines(db.pool(), S, axis(), 20, 20)).toBe(0)
    expect(db.lines).toEqual([expect.objectContaining({ number: 20, situation: 'A' })])
  })

  it('voz ilegível: sobe o erro sem abrir transação (a consulta não responde — S12)', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    db.log.length = 0; db.opened = 0; db.released = 0
    const unavailable = Object.assign(new Error('fora'), { statusCode: 503, code: 'FISCAL_VOICE_UNAVAILABLE' })
    voice.mockRejectedValueOnce(unavailable)
    await expect(recheckAuthorizedLines(db.pool(), S, axis(), 20, 20)).rejects.toBe(unavailable)
    expect(db.writes()).toEqual([])
    expect([db.opened, db.released]).toEqual([0, 0])
  })

  it('erro ao gravar a passagem: desfaz a transação e devolve a conexão', async () => {
    invoice55(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    await sync(10)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'C', recorded: true })]
    const query = db.query
    db.query = (async (sql: string, params?: any[]) => {
      if (/^\s*INSERT INTO/.test(sql)) throw new Error('falha ao gravar')
      return query(sql, params)
    }) as any
    db.log.length = 0; db.opened = 0; db.released = 0
    await expect(recheckAuthorizedLines(db.pool(), S, axis(), 20, 20)).rejects.toThrow('falha ao gravar')
    expect(db.log[db.log.length - 1]).toBe('ROLLBACK')
    expect([db.opened, db.released]).toEqual([1, 1])
  })
})

describe('readSequence — um item por número do intervalo', () => {
  it('devolve a linha ou null (faltando), em ordem, só do eixo pedido', async () => {
    invoice55(10); invoice55(11); invoice55(12)
    voices['10:1'] = [attempt({ invoiceId: 10, lifeEvent: 1, number: 20, lastKind: 'A', recorded: true })]
    voices['11:1'] = [attempt({ invoiceId: 11, lifeEvent: 1, number: 22, lastKind: 'C', recorded: true })]
    voices['12:1'] = [attempt({ invoiceId: 12, lifeEvent: 1, number: 21, environment: 'P', lastKind: 'A', recorded: true })]
    await sync(10); await sync(11); await sync(12)
    const out = await readSequence(db, S, axis('H'), 19, 23)
    expect(out.map(i => [i.number, i.line?.situation ?? null, i.line?.invoiceId ?? null])).toEqual([
      [19, null, null], [20, 'A', 10], [21, null, null], [22, 'C', 11], [23, null, null],
    ])
  })

  it('intervalo inválido falha alto', async () => {
    await expect(readSequence(db, S, axis(), 0, 5)).rejects.toThrow(/intervalo inválido/)
    await expect(readSequence(db, S, axis(), 6, 5)).rejects.toThrow(/intervalo inválido/)
    await expect(readSequence(db, S, axis(), 1, 1_000_000_000)).rejects.toThrow(/intervalo inválido/)
  })
})

describe('setInvoiceNumberFromFisco — o número que o fisco registrou chega à nota', () => {
  it('grava sobre número VAZIO e diz que gravou; o mesmo número de novo é nada a fazer (false); diferente = 409; sem nota = 404', async () => {
    invoice55(10)
    expect(await setInvoiceNumberFromFisco(db as any, S, INST, 10, '3138')).toBe(true)
    expect(await setInvoiceNumberFromFisco(db as any, S, INST, 10, '3138')).toBe(false)
    expect(db.invoices.get(10)!.number).toBe('3138')
    await expect(setInvoiceNumberFromFisco(db as any, S, INST, 10, '3139')).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBER_CONFLICT' })
    expect(db.invoices.get(10)!.number).toBe('3138')
    await expect(setInvoiceNumberFromFisco(db as any, S, INST, 999, '1')).rejects.toMatchObject({ statusCode: 404, code: 'INVOICE_NOT_FOUND' })
    await expect(setInvoiceNumberFromFisco(db as any, S, INST, 10, '03138')).rejects.toThrow(/fora do domínio/)
  })
})
