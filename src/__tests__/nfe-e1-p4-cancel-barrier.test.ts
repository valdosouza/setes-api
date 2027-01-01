/// <reference types="jest" />
// NFE.E1.P4.T1: o que a voz da NF-e (família `merchandise`) diz sobre cancelar a nota LOCALMENTE — por estado, pelos predicados do
// núcleo, olhando TODAS as tentativas da vida (§3.9 item 1 da onda da NF-e, D-NE270, D-E7, D-E11, SETES-API#11). Peça pura, com linhas
// REAIS da view passadas pelo mapa da família (`src/test-setup/fiscal-voice-rows.ts`). O plano inteiro está em invoice-cancel.test.ts.
import {
  merchandiseCancelBarrier, fiscalCancelBarriers, invoiceFiscalRecord, InvoiceFiscalReading,
} from '../shared/invoice/invoice-fiscal-effect'
import { fiscalStateOf, currentOf } from 'fiscal-api/reading'
import { merchandiseView, serviceView, unrecorded, RawMerchandiseRow } from '../test-setup/fiscal-voice-rows'

/** Tentativa da NF-e SEM registro do fisco (em voo, P, R, F): a chave existe (é nossa), o registro não. */
const pending = (over: Partial<RawMerchandiseRow> = {}) =>
  merchandiseView({ authorityRecorded: 'N', lastKind: null, lastCode: null, lastEvent: null, lastDh: null, lastEventAt: null, lastSource: null, ...over })
const reading = (merchandise: ReturnType<typeof merchandiseView>[], service: InvoiceFiscalReading['service'] = []): InvoiceFiscalReading =>
  ({ service, current: currentOf(service), merchandise, merchandiseCurrent: currentOf(merchandise) })

describe('NFE.E1.P4.T1 — barreira da NF-e ao cancelamento local, por estado', () => {
  it('as linhas do teste produzem os oito estados COM tentativa do vocabulário — o nono, `none`, é a nota sem tentativa (a tabela abaixo testa o que diz)', () => {
    expect([
      fiscalStateOf(pending()), fiscalStateOf(pending({ lastKind: 'P' })), fiscalStateOf(merchandiseView()),
      fiscalStateOf(merchandiseView({ lastKind: 'D', lastCode: '110' })), fiscalStateOf(pending({ lastKind: 'R', lastCode: '225' })),
      fiscalStateOf(pending({ lastKind: 'F' })), fiscalStateOf(merchandiseView({ lastKind: 'C', lastCode: '135' })),
      fiscalStateOf(merchandiseView({ lastKind: 'K' })),
    ]).toEqual(['in_flight', 'processing', 'authorized', 'denied', 'rejected', 'failed', 'cancelled', 'cancel_in_flight'])
  })

  it('nunca transmitida → não barra (nota sem voz, lista vazia ou não lida)', () => {
    expect(merchandiseCancelBarrier([])).toEqual({ kind: 'none' })
    expect(merchandiseCancelBarrier(undefined)).toEqual({ kind: 'none' })
  })

  it('rejeitada → não barra (o fisco descartou; nada gravado lá)', () => {
    expect(merchandiseCancelBarrier([pending({ lastKind: 'R', lastCode: '225' })])).toEqual({ kind: 'none' })
  })

  // SETES-API#11 (CANC.E6.P1): o mesmo resultado nos dois ambientes
  describe.each(['H', 'P'] as const)('ambiente %s', environment => {
    it('autorizada → barra `authorized` (cancele a NF-e no fisco primeiro), e a nota tem registro fiscal', () => {
      const list = [merchandiseView({ attempt: 3, environment })]
      expect(merchandiseCancelBarrier(list)).toEqual({ kind: 'authorized', attempt: 3 })
      expect(invoiceFiscalRecord(reading(list))).toBe(true)
    })

    it('cancelada no fisco → não barra (é o caminho do efeito: o app cancelou a NF-e e agora manda o C local), e a nota FICA', () => {
      const list = [merchandiseView({ lastKind: 'C', lastCode: '135', environment })]
      expect(merchandiseCancelBarrier(list)).toEqual({ kind: 'none' })
      expect(invoiceFiscalRecord(reading(list))).toBe(true)
    })

    it('D-E7 — denegada (só nota antiga; a denegação do 55 acabou): não vai ao fisco, não barra — e a nota FICA pelo registro fiscal', () => {
      const denied = [merchandiseView({ lastKind: 'D', lastCode: '110', environment })]
      expect(merchandiseCancelBarrier(denied)).toEqual({ kind: 'none' })
      expect(invoiceFiscalRecord(reading(denied))).toBe(true)
    })

    it('registrada com última voz de REJEIÇÃO (o fisco recusou o cancelamento) → `authorized`; de FALHA → `unanswered`; e a nota fica', () => {
      const refused = [merchandiseView({ attempt: 2, lastKind: 'R', lastCode: '501', environment })]
      expect(merchandiseCancelBarrier(refused)).toEqual({ kind: 'authorized', attempt: 2 })
      expect(invoiceFiscalRecord(reading(refused))).toBe(true)
      expect(merchandiseCancelBarrier([merchandiseView({ attempt: 4, lastKind: 'F', environment })])).toEqual({ kind: 'unanswered', attempt: 4 })
    })

    it('nunca registrada (rejeitada) → não barra e a nota não tem registro fiscal', () => {
      const rejected = [pending({ lastKind: 'R', lastCode: '225', environment })]
      expect(merchandiseCancelBarrier(rejected)).toEqual({ kind: 'none' })
      expect(invoiceFiscalRecord(reading(rejected))).toBe(false)
    })

    it('conjugada com UM ramo só autorizado: barra pelo ramo autorizado, seja o da NF-e ou o da NFS-e', () => {
      const mCancelled = merchandiseView({ lastKind: 'C', lastCode: '135', environment })
      const sCancelled = serviceView({ lastKind: 'C', lastCode: '101101', environment })
      const branches = (x: InvoiceFiscalReading) => fiscalCancelBarriers(x).map(b => [b.branch, b.barrier.kind])
      expect(branches(reading([merchandiseView({ environment })], [sCancelled]))).toEqual([['merchandise', 'authorized']])
      expect(branches(reading([mCancelled], [serviceView({ environment })]))).toEqual([['service', 'authorized']])
      expect(branches(reading([mCancelled], [sCancelled]))).toEqual([])
      expect(invoiceFiscalRecord(reading([pending({ lastKind: 'R', lastCode: '225', environment })], [sCancelled]))).toBe(true)
    })
  })

  it('em voo e em processamento → barra `in-flight`; cancelamento sem resposta → `cancel-in-flight` (inclusive em homologação)', () => {
    expect(merchandiseCancelBarrier([pending({ attempt: 2 })])).toEqual({ kind: 'in-flight', attempt: 2 })
    expect(merchandiseCancelBarrier([pending({ lastKind: 'P' })])).toEqual({ kind: 'in-flight', attempt: 1 })
    expect(merchandiseCancelBarrier([merchandiseView({ lastKind: 'K' })])).toEqual({ kind: 'cancel-in-flight', attempt: 1 })
    expect(merchandiseCancelBarrier([merchandiseView({ lastKind: 'K', environment: 'H' })])).toEqual({ kind: 'cancel-in-flight', attempt: 1 })
  })

  it('D-NE270 — sem resposta conclusiva (`failed`) BARRA com `unanswered`, em produção e em homologação', () => {
    expect(merchandiseCancelBarrier([pending({ lastKind: 'F' })])).toEqual({ kind: 'unanswered', attempt: 1 })
    expect(merchandiseCancelBarrier([pending({ lastKind: 'F', environment: 'H' })])).toEqual({ kind: 'unanswered', attempt: 1 })
  })

  it('D-NE270 — olha TODAS as tentativas: a 1ª sem resposta + a 2ª REJEITADA continua barrando (a 1ª pode estar autorizada — RF-NFE-17)', () => {
    const list = [pending({ attempt: 1, lastKind: 'F' }), pending({ attempt: 2, lastKind: 'R', lastCode: '225' })]
    expect(fiscalStateOf(currentOf(list))).toBe('rejected')                       // a vigente é a última: sozinha, liberaria
    expect(merchandiseCancelBarrier(list)).toEqual({ kind: 'unanswered', attempt: 1 })
    // duas sem resposta: aponta a mais recente
    expect(merchandiseCancelBarrier([pending({ attempt: 1, lastKind: 'F' }), pending({ attempt: 2, lastKind: 'F' })]))
      .toEqual({ kind: 'unanswered', attempt: 2 })
  })

  it('a tentativa REGISTRADA pelo fisco resolve as anteriores sem resposta: F depois autorizada → `authorized`; F depois cancelada no fisco → libera', () => {
    expect(merchandiseCancelBarrier([pending({ attempt: 1, lastKind: 'F' }), merchandiseView({ attempt: 2 })]))
      .toEqual({ kind: 'authorized', attempt: 2 })
    expect(merchandiseCancelBarrier([pending({ attempt: 1, lastKind: 'F' }), merchandiseView({ attempt: 2, lastKind: 'C', lastCode: '135' })]))
      .toEqual({ kind: 'none' })
  })

  it('tentativa VIVA em qualquer posição barra antes de tudo: rejeitada + nova em voo → `in-flight` na nova', () => {
    expect(merchandiseCancelBarrier([pending({ attempt: 1, lastKind: 'R', lastCode: '225' }), pending({ attempt: 2 })]))
      .toEqual({ kind: 'in-flight', attempt: 2 })
  })
})

describe('NFE.E1.P4.T1 — nota conjugada: os dois ramos compõem (D-E11, D-NE22)', () => {
  it('NF-e autorizada + NFS-e nunca transmitida → UMA barreira, do ramo de mercadoria; a nota tem registro fiscal', () => {
    const r = reading([merchandiseView()])
    expect(fiscalCancelBarriers(r)).toEqual([{ branch: 'merchandise', barrier: { kind: 'authorized', attempt: 1 } }])
    expect(invoiceFiscalRecord(r)).toBe(true)
  })

  it('as duas autorizadas em produção → DUAS barreiras, serviço PRIMEIRO (o app de hoje lê o primeiro bloco fiscal)', () => {
    const r = reading([merchandiseView({ attempt: 2 })], [serviceView()])
    expect(fiscalCancelBarriers(r).map(b => [b.branch, b.barrier.kind])).toEqual([['service', 'authorized'], ['merchandise', 'authorized']])
  })

  it('NF-e cancelada no fisco + NFS-e ainda autorizada → só o serviço barra (o C local espera o outro ramo)', () => {
    const r = reading([merchandiseView({ lastKind: 'C', lastCode: '135' })], [serviceView()])
    expect(fiscalCancelBarriers(r).map(b => b.branch)).toEqual(['service'])
    expect(invoiceFiscalRecord(r)).toBe(true)
  })

  // gate adversarial do CANC.E6.P1: a empresa trocou de ambiente no meio — nenhuma barreira pode ignorar o que está no outro ambiente
  it.each([['H', 'P'], ['P', 'H']] as const)('ambientes misturados (%s e %s): a NF-e sem resposta ou em voo num ambiente barra, mesmo com a vigente recusada no outro', (one, other) => {
    const refused = pending({ attempt: 2, lastKind: 'R', lastCode: '225', environment: other })
    expect(merchandiseCancelBarrier([pending({ attempt: 1, lastKind: 'F', environment: one }), refused])).toEqual({ kind: 'unanswered', attempt: 1 })
    expect(merchandiseCancelBarrier([pending({ attempt: 1, environment: one }), refused])).toEqual({ kind: 'in-flight', attempt: 1 })
  })
  it.each([['H', 'P'], ['P', 'H']] as const)('conjugada com a NFS-e em %s e a NF-e em %s: barra pelo ramo autorizado, e a nota fica', (s, m) => {
    const serviceCancelled = reading([merchandiseView({ environment: m })], [serviceView({ lastKind: 'C', lastCode: '101101', environment: s })])
    expect(fiscalCancelBarriers(serviceCancelled).map(b => [b.branch, b.barrier.kind])).toEqual([['merchandise', 'authorized']])
    const merchandiseCancelled = reading([merchandiseView({ lastKind: 'C', lastCode: '135', environment: m })], [serviceView({ environment: s })])
    expect(fiscalCancelBarriers(merchandiseCancelled).map(b => [b.branch, b.barrier.kind])).toEqual([['service', 'authorized']])
    expect([serviceCancelled, merchandiseCancelled].map(invoiceFiscalRecord)).toEqual([true, true])
  })

  it('NFS-e nunca transmitida + NF-e sem resposta → barra pela NF-e (`unanswered`)', () => {
    expect(fiscalCancelBarriers(reading([pending({ lastKind: 'F' })]))).toEqual([{ branch: 'merchandise', barrier: { kind: 'unanswered', attempt: 1 } }])
  })

  it('nenhum ramo barra → lista vazia: as duas canceladas no fisco, ou as duas nunca transmitidas, ou rejeitadas', () => {
    expect(fiscalCancelBarriers(reading([merchandiseView({ lastKind: 'C', lastCode: '135' })], [serviceView({ lastKind: 'C', lastCode: '101101' })]))).toEqual([])
    expect(fiscalCancelBarriers(reading([]))).toEqual([])
    expect(fiscalCancelBarriers(reading([pending({ lastKind: 'R', lastCode: '225' })], [unrecorded({ lastKind: 'R' })]))).toEqual([])
  })

  it('nota SÓ de serviço (a voz da NF-e nem é lida): as barreiras são as de sempre, sem ramo de mercadoria', () => {
    const service = [serviceView()]
    const r: InvoiceFiscalReading = { service, current: currentOf(service) }
    expect(fiscalCancelBarriers(r).map(b => [b.branch, b.barrier.kind])).toEqual([['service', 'authorized']])
    expect(fiscalCancelBarriers({ service: [], current: null })).toEqual([])
    expect(invoiceFiscalRecord({ service: [], current: null })).toBe(false)
  })
})
