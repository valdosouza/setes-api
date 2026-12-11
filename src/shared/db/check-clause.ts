/**
 * A FORMA de um corpo de CHECK, para comparar o que o motor guarda (`information_schema.CHECK_CONSTRAINTS.CHECK_CLAUSE`) com o que a
 * migration escreveu (setes-api:CNPJ.E4.P2 — D-CJ4/D-CJ36).
 *
 * O MariaDB devolve o corpo com outra cara — palavras em minúsculas, crases, espaços trocados (`CHAR_LENGTH(x) IN (44, 50)` volta como
 * `char_length(\`x\`) in (44,50)`) —, mas os LITERAIS entre aspas voltam como foram escritos. Por isso: fora dos literais, tira crase e
 * espaço e passa a minúsculas; DENTRO deles, nada muda. Passar o literal a minúsculas (como a `normalizeCheckClause` da
 * `@shared/ibscbs-assessment`, que serve ao domínio '1','2','3') transformaria `[0-9A-Z]` em `[0-9a-z]` e a comparação aceitaria o defeito
 * que o CHECK binário existe para recusar. Dentro do literal, o MariaDB reimprime a aspa como `\'` e a barra como `\\` (provado no 10.4 em
 * 2026-12-11; a aspa dobrada `''` do DDL volta como `\'`): a barra leva o caractere seguinte junto, para o literal não fechar antes da hora. Conhecimento negativo: comparar em SQL não serve — o `CHECK_CLAUSE` do `information_schema` é
 * `utf8_general_ci` (provado no 10.4 em 2026-12-11) e iguala `A-Z` a `a-z`.
 */
export function checkClauseForm(clause: string): string {
  let out = ''
  let i = 0
  while (i < clause.length) {
    if (clause[i] === "'") {
      // literal: até a aspa que fecha ('' é aspa escapada dentro dele)
      let j = i + 1
      while (j < clause.length) {
        if (clause[j] === '\\') { j += 2; continue }
        if (clause[j] === "'" && clause[j + 1] === "'") { j += 2; continue }
        if (clause[j] === "'") break
        j++
      }
      out += clause.slice(i, j + 1)
      i = j + 1
    } else {
      const ch = clause[i]
      if (ch !== '`' && !/\s/.test(ch)) out += ch.toLowerCase()
      i++
    }
  }
  return out
}
