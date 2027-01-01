/**
 * COB.E5.P3 (PM-82, Valdo 2027-01-01): a conexão caiu na resposta do COMMIT e não deu para saber se a ordem ficou faturada.
 * Não é recusa (a ordem pode estar faturada) nem contenção (repetir sozinho seria faturar às cegas): não é `HttpError` e
 * não leva o `code` do driver, para nenhum tratamento de lock wait ou de deadlock a confundir com o que ele sabe refazer.
 *
 * Módulo próprio, sem banco, porque há testes que trocam o repositório inteiro por `jest.mock`.
 */
export class InvoiceOutcomeUnknownError extends Error {
  constructor(
    orderId: number,
    /** O erro original, o do COMMIT. */
    public readonly cause: unknown,
    /** O que impediu a confirmação. */
    public readonly confirmError: unknown,
  ) {
    super(`Não deu para confirmar se a OS ${orderId} foi faturada: ${describe(cause)}; na confirmação, ${describe(confirmError)}`)
    this.name = 'InvoiceOutcomeUnknownError'
  }
}

/** O registro de erros do faturamento individual guarda só a mensagem e a pilha: as duas causas vão por código. */
function describe(err: unknown): string {
  return String((err as any)?.code ?? (err as any)?.message ?? err)
}
