/**
 * COB.E7.P1 (PM-62; molde do COB.E5.P3): a resposta da gravação se perdeu e não deu para saber se o boleto ficou emitido.
 * Não é recusa (o boleto pode existir) nem contenção (repetir sozinho seria emitir às cegas): não é `HttpError` e não leva
 * o `code` do driver, para nenhum tratamento de espera de trava ou de deadlock a confundir com o que ele sabe refazer.
 *
 * Módulo próprio, sem banco, porque há testes que trocam o repositório inteiro por `jest.mock`.
 */
export class BankSlipIssueUnknownError extends Error {
  constructor(
    slipId: number,
    /** O erro original, o do COMMIT. */
    public readonly cause: unknown,
    /** O que impediu a confirmação. */
    public readonly confirmError: unknown,
  ) {
    super(`Não deu para confirmar se o boleto ${slipId} foi emitido: ${describe(cause)}; na confirmação, ${describe(confirmError)}`)
    this.name = 'BankSlipIssueUnknownError'
  }
}

/** O registro de erros da emissão individual guarda só a mensagem e a pilha: as duas causas vão por código. */
function describe(err: unknown): string {
  return String((err as any)?.code ?? (err as any)?.message ?? err)
}
