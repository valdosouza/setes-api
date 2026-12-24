/// <reference types="jest" />
// MENU.E3.P6 (PM-42, SETES-APP#40) — cerca: nenhum literal 'Super' decide no src (parecer §5 de
// Vault/projetos/setes-api/SUBJECT/MENU/parecer-menu-e3-p6-marca-tela-da-setes.md). A regra "tela só da Setes" é a marca `vendor_only`
// do catálogo central; o `group_default` é só o rótulo do arranjo. O papel 'super' (minúsculas, `src/shared/auth/roles.ts`) é outra coisa
// e não casa: a expressão tem a caixa exata.
import fs from 'fs'
import path from 'path'

const SRC = path.join(__dirname, '..')

function productionFiles(dir = SRC, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') productionFiles(full, out) }
    else if (e.name.endsWith('.ts')) out.push(full)
  }
  return out
}

/** As linhas de código: tira as de comentário (as que começam por //, *, /* ou --, depois do recuo). */
const codeLines = (text: string) => text.split(/\r?\n/).map((l, i) => ({ n: i + 1, l }))
  .filter(({ l }) => !/^\s*(\/\/|\*|\/\*|--)/.test(l))

describe('MENU.E3.P6: o nome "Super" não decide nada no src', () => {
  it("nenhuma linha de código fora de __tests__ tem o literal 'Super' (caixa exata)", () => {
    const hits: string[] = []
    for (const f of productionFiles()) {
      for (const { n, l } of codeLines(fs.readFileSync(f, 'utf8'))) {
        if (/['"]Super['"]/.test(l)) hits.push(`${path.relative(SRC, f).split(path.sep).join('/')}:${n}: ${l.trim()}`)
      }
    }
    expect(hits).toEqual([])
  })
})
