/// <reference types="jest" />
/**
 * Banco Inter DUBLADO no transporte (COB.E7.P1): o adaptador verdadeiro monta a chamada, e aqui ela é respondida sem abrir
 * socket. Guarda as cobranças que aceitou, para o teste contar quantas ficaram vivas de cada boleto, e aplica o limite de
 * chamadas por minuto do banco (o token tem o dele, à parte). Nenhum endereço, credencial ou certificado é verdadeiro.
 */
import { transport, HttpsCall, HttpsResult } from '../shared/bank-channel/https-json'
import { resetInterCallMeters, resetInterTokenCache } from '../shared/bank-channel'

export interface FakeCharge { requestCode: string; reference: string; situacao: string; amount: number; environment: 'S' | 'P' }
export interface FakeCall { kind: 'token' | 'register' | 'find' | 'query' | 'cancel'; environment: 'S' | 'P'; at: number; reference: string | null }

const json = (status: number, body: unknown): HttpsResult => ({ status, headers: {}, text: JSON.stringify(body) })

export class FakeInterBank {
  charges: FakeCharge[] = []
  calls: FakeCall[] = []
  /** Chamadas de cobrança por minuto; a que passa disso ouve 429. */
  limit = Infinity
  /** Roda antes de o banco responder. Lançar = a rede caiu; devolver = é essa a resposta (e nada é registrado). */
  onCall: (c: FakeCall) => HttpsResult | void | Promise<HttpsResult | void> = () => {}
  /** Roda depois de o banco registrar e antes de ele responder. Lançar = registrou, e a resposta se perdeu. */
  onRegistered: (c: FakeCharge) => void | Promise<void> = () => {}
  private sequence = 0

  install(): void {
    this.charges = []
    this.calls = []
    this.limit = Infinity
    this.onCall = () => {}
    this.onRegistered = () => {}
    this.sequence = 0
    resetInterTokenCache()
    resetInterCallMeters()
    transport.request = call => this.answer(call)
  }

  of(kind: FakeCall['kind']): FakeCall[] { return this.calls.filter(c => c.kind === kind) }
  /** Cobranças deste boleto que ainda podem ser pagas no banco. */
  aliveOf(reference: string): FakeCharge[] {
    return this.charges.filter(c => c.reference === reference && !['CANCELADO', 'EXPIRADO', 'FALHA_EMISSAO'].includes(c.situacao))
  }

  private async answer(call: HttpsCall): Promise<HttpsResult> {
    const url = new URL(call.url)
    const environment = url.hostname.includes('sandbox') ? 'S' as const : 'P' as const
    const body = call.body && call.headers?.['Content-Type'] === 'application/json' ? JSON.parse(call.body) : null
    const path = url.pathname.replace('/cobranca/v3', '')
    const kind: FakeCall['kind'] = path.endsWith('/token') ? 'token'
      : call.method === 'POST' ? (path.endsWith('/cancelar') ? 'cancel' : 'register')
      : path === '/cobrancas' ? 'find' : 'query'
    const now = Date.now()
    const c: FakeCall = { kind, environment, at: now, reference: body?.seuNumero ?? url.searchParams.get('seuNumero') }
    const lastMinute = this.calls.filter(x => x.kind !== 'token' && x.environment === environment && x.at > now - 60_000).length
    this.calls.push(c)
    if (kind !== 'token' && lastMinute >= this.limit) return json(429, { title: 'Too Many Requests' })
    const forced = await this.onCall(c)
    if (forced) return forced

    if (kind === 'token') return json(200, { access_token: `token-${environment}`, expires_in: 3600 })
    if (kind === 'register') {
      const charge: FakeCharge = {
        requestCode: `uuid-${++this.sequence}`, reference: c.reference!, situacao: 'EM_PROCESSAMENTO', amount: body.valorNominal, environment,
      }
      this.charges.push(charge)
      await this.onRegistered(charge)
      return json(200, { codigoSolicitacao: charge.requestCode })
    }
    const code = decodeURIComponent(path.split('/')[2] ?? '')
    if (kind === 'cancel') {
      for (const x of this.charges) if (x.requestCode === code) x.situacao = 'CANCELADO'
      return { status: 202, headers: {}, text: '' }
    }
    const shown = (x: FakeCharge) => ({
      cobranca: {
        codigoSolicitacao: x.requestCode, seuNumero: x.reference, situacao: x.situacao, dataSituacao: '2026-12-30', valorNominal: x.amount,
        ...(x.situacao === 'RECEBIDO' ? { valorTotalRecebido: x.amount, origemRecebimento: 'PIX' } : {}),
      },
    })
    if (kind === 'find') {
      return json(200, { cobrancas: this.charges.filter(x => x.environment === environment && x.reference === c.reference).map(shown) })
    }
    const one = this.charges.find(x => x.requestCode === code)
    return one ? json(200, shown(one)) : json(404, { title: 'Cobrança não encontrada' })
  }
}
