/**
 * O NÚMERO da nota tirado da CHAVE de acesso de 44 posições (D-NE283, NFE.E1.P6): a leitura publicada da NF-e
 * (`vw_invoice_merchandise_transmission`) não tem coluna de modelo, série nem número — eles saem da chave, que é do emissor desde a
 * reserva da tentativa. Composição da chave (RF-NFE-53): cUF(2) + AAMM(4) + CNPJ(14) + mod(2) + série(3) + nNF(9) + tpEmis(1) +
 * cNF(8) + cDV(1); contadas de 1, o modelo fica nas posições 21-22, a série nas 23-25 e o número nas 26-34. Série e número vão na
 * chave com zeros à esquerda e saem daqui como inteiros (RF-NFE-44).
 *
 * Peça PURA (sem banco, sem import). A chave NÃO é validada como 44 dígitos: com o CNPJ alfanumérico as posições 7 a 20 trazem
 * letras (RF-NFE-33). Só o trecho lido (21 a 34) tem de ser numérico. O DV não é conferido aqui (a chave já foi aceita pelo fisco
 * quando este leitor é chamado). O ambiente NÃO está na chave: vem da coluna `environment` da leitura publicada.
 *
 * A recusa da chave nula ou de tamanho errado mora AQUI DENTRO — quem chama não testa a chave antes (a cerca (d) da F2a proíbe usar
 * a chave como condição: ela é identidade, nunca sinal de registro).
 */

export interface AccessKeyNumber {
  /** Modelo do documento, como está na chave ('55', '65'). */
  model: string
  /** Série, de 0 a 999. */
  serie: number
  /** Número da nota (nNF), de 1 a 999.999.999. */
  number: number
}

export const ACCESS_KEY_LENGTH = 44

/** Lança quando a chave não permite ler o número: nula, tamanho diferente de 44, ou trecho 21-34 não numérico, ou número zero. */
export function numberOfAccessKey(key: string | null | undefined): AccessKeyNumber {
  if (typeof key !== 'string' || key.length !== ACCESS_KEY_LENGTH) {
    throw new Error(`chave de acesso sem as ${ACCESS_KEY_LENGTH} posições (${key == null ? 'nula' : `${key.length} posições`}) — o número da nota não pode ser lido`)
  }
  const part = key.slice(20, 34)
  if (!/^\d{14}$/.test(part)) {
    throw new Error('chave de acesso com modelo, série ou número não numéricos (posições 21 a 34)')
  }
  const number = Number(part.slice(5))
  if (number < 1) throw new Error('chave de acesso com número de nota zero (posições 26 a 34)')
  return { model: part.slice(0, 2), serie: Number(part.slice(2, 5)), number }
}
