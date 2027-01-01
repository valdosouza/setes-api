import type { CompetenceTerms, CompetenceTermsField } from './service-orders.interface'

/**
 * Mensagens da recusa do LOTE por condição de cobrança ausente (D13/D14/D23).
 *
 * Módulo próprio (sem dependência de banco) para as DUAS portas — a leitura
 * antecipada do service e a reconferência dentro da transação do repositório
 * (M1 do gate socrático da Rodada 5) — dizerem exatamente a mesma coisa, e para
 * os testes que mockam o repositório inteiro continuarem vendo o texto real.
 *
 * M2 do gate socrático + achado 1 do adversarial (Rodada 5, 2026-09-19): sob a
 * D23 "acerte o contrato" NÃO resolve o mês já injetado — o contrato editado só
 * governa meses futuros, e o fato congelado é imutável por decisão. Um contrato
 * editado entre dois meses NÃO faturados deixa fatos DIVERGENTES na mesma OS; a
 * saída real é informar a condição no lote, remover o item (D-A34 libera a
 * competência) ou cancelar a OS e rodar a cobrança de novo. A OS AVULSA (nenhum
 * fato) é outro beco: não há contrato a culpar — só o lote pode dizer.
 */
export const ORDER_NO_CONTRACT_DUE_DAY_MSG =
  'Competências desta ordem sem dia de vencimento único (contratos divergem ou foram editados entre os meses) — '
  + 'informe o vencimento do lote; editar o contrato só vale para meses futuros (para estes, remova o item ou cancele a OS e rode a cobrança de novo)'

export const ORDER_NO_CONTRACT_PAYMENT_TYPE_MSG =
  'Competências desta ordem sem forma de pagamento única combinada (contratos divergem, sem forma ou editados entre os meses) — '
  + 'informe a forma do lote; editar o contrato só vale para meses futuros (para estes, remova o item ou cancele a OS e rode a cobrança de novo)'

export const ORDER_STANDALONE_DUE_DAY_MSG =
  'Ordem avulsa, sem competência de contrato — informe o vencimento do lote (ou fature pela ordem, com as condições)'

export const ORDER_STANDALONE_PAYMENT_TYPE_MSG =
  'Ordem avulsa, sem competência de contrato — informe a forma de pagamento do lote (ou fature pela ordem, com as condições)'

/**
 * COB.E5.P2 (Q-R5.1): a ordem que o lote nem tentou, porque a trava da empresa estava presa. Texto próprio, para o
 * operador não achar que ESTA ordem deu erro — a que esbarrou na trava leva o da contenção de sempre. Sem "tente de
 * novo" no fim: a tela já o acrescenta a toda linha `retryable`.
 */
export const ORDER_NOT_ATTEMPTED_BUSY_MSG =
  'Ordem não tentada: o lote parou porque outra operação da empresa está em andamento'

/**
 * COB.E5.P3 (PM-82): a conexão caiu na resposta da gravação e não deu para confirmar depois (banco sem resposta, trava
 * ocupada ou leitura que falhou). A ordem PODE estar faturada —
 * por isso a linha não diz "falha" nem "tente de novo": quem confere é o operador. Repetir é seguro (a já faturada volta
 * ORDER_INVOICED). O código vive só na linha do relatório, como o INTERNAL_ERROR: não é recusa do catálogo de erros.
 */
export const ORDER_INVOICE_UNCONFIRMED = 'ORDER_INVOICE_UNCONFIRMED'
export const ORDER_INVOICE_UNCONFIRMED_MSG =
  'Não deu para confirmar se esta ordem foi faturada: a conexão com o banco caiu na hora de gravar. '
  + 'Confira a ordem; se ela ainda estiver aberta, fature de novo'

/**
 * COB.E5.P1 (Q-R5.3): uma competência da ordem recusada, no formato do `fields[]` — "07/2026 · contrato 51 · dia 5 ·
 * Dinheiro". O que falta é DITO ("sem dia", "sem forma combinada"): é justamente o que explica a recusa.
 */
export function competenceTermsField(t: CompetenceTerms): CompetenceTermsField {
  const [year, month] = t.competence.split('-')
  const day = t.paymentDay === null ? 'sem dia' : `dia ${t.paymentDay}`
  const paymentType = t.paymentTypeId === null
    ? 'sem forma combinada'
    : t.paymentTypeDescription ?? `forma ${t.paymentTypeId}`
  return {
    field: `competence.${t.competence}`,
    message: `${month}/${year} · contrato ${t.contractId} · ${day} · ${paymentType}`,
    ...t,
  }
}
