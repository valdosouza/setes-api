/// <reference types="jest" />
// CERCA do NFE.E1.P9 (D-NE307; ADV-02 do NFE.E1.P6, PM-37): o número que o fisco registrou vai para a tabela de controle de
// sequência ANTES de a vida da nota acabar. A peça da nota declara as portas OBRIGATÓRIAS (o compilador cobra que alguém as passe);
// esta cerca cobra QUEM: todo `cancelInvoice(` de produção passa `syncInvoiceSequence` e todo `issueInvoice(` de produção passa
// `beforeNewLife: recordEndedLifeSequenceLine` — nunca um "não faz nada" que cale a cópia. Análise por AST (comentário não conta).
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const ROOT = path.join(__dirname, '..', '..')
const SRC = path.join(ROOT, 'src')
const rel = (f: string) => path.relative(ROOT, f).replace(/\\/g, '/')

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? (d.name === 'node_modules' || d.name === '__tests__' || d.name === 'test-setup' ? [] : walk(path.join(dir, d.name)))
      : /\.ts$/.test(d.name) ? [path.join(dir, d.name)] : [])
}
const FILES = walk(SRC)
const sourceOf = (f: string) => ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

/** As chamadas de produção a `nome(...)` — direta ou por acesso (`x.nome(...)`) —, com o arquivo, a linha e a fonte. */
function callsOf(name: string): Array<{ where: string; call: ts.CallExpression; sf: ts.SourceFile }> {
  const out: Array<{ where: string; call: ts.CallExpression; sf: ts.SourceFile }> = []
  for (const f of FILES) {
    const sf = sourceOf(f)
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        const e = n.expression
        const callee = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null
        if (callee === name) out.push({ where: `${rel(f)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, call: n, sf })
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return out
}

/** O arquivo importa `name` da peça da sequência, pelo próprio nome (sem apelido)? */
function importsFromSequence(sf: ts.SourceFile, name: string): boolean {
  let found = false
  sf.forEachChild(n => {
    if (!ts.isImportDeclaration(n) || !ts.isStringLiteral(n.moduleSpecifier) || n.moduleSpecifier.text !== '@shared/invoice-sequence-control') return
    const nb = n.importClause?.namedBindings
    if (nb && ts.isNamedImports(nb) && nb.elements.some(e => e.name.text === name && !e.propertyName)) found = true
  })
  return found
}

/** Algum nó do arquivo DECLARA `name` (função, variável, parâmetro, classe) — uma "cópia" local que sombrearia a da peça? */
function declaresLocally(sf: ts.SourceFile, name: string): boolean {
  let found = false
  const visit = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isClassDeclaration(n))
      && n.name && ts.isIdentifier(n.name) && n.name.text === name) found = true
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/**
 * Todo lugar de produção que dá OUTRO NOME a `name` — uma chamada por outro nome escaparia da cerca: importação ou reexportação com
 * apelido (`{ name as x }`), atribuição (`const f = name`) e desestruturação com apelido (`const { name: f } = …`).
 */
function aliasedImportsOf(name: string): string[] {
  const out: string[] = []
  for (const f of FILES) {
    const visit = (n: ts.Node): void => {
      if ((ts.isImportSpecifier(n) || ts.isExportSpecifier(n)) && n.propertyName && n.propertyName.text === name && n.name.text !== name) {
        out.push(`${rel(f)} (apelido)`)
      }
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.initializer) && n.initializer.text === name) {
        out.push(`${rel(f)} (atribuição)`)
      }
      if (ts.isBindingElement(n) && n.propertyName && ts.isIdentifier(n.propertyName) && n.propertyName.text === name
        && ts.isIdentifier(n.name) && n.name.text !== name) {
        out.push(`${rel(f)} (desestruturação)`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sourceOf(f))
  }
  return out
}

describe('NFE.E1.P9 — as portas da vida que acaba são preenchidas com a cópia, em toda chamada de produção', () => {
  it('todo cancelInvoice( passa syncInvoiceSequence como porta beforeLifeEnds (6º argumento)', () => {
    const calls = callsOf('cancelInvoice')
    expect(calls.map(c => c.where.split(':')[0])).toEqual(['src/modules/billing/billing.service.ts'])
    for (const { where, call, sf } of calls) {
      const port = call.arguments[5]
      expect([where, port && ts.isIdentifier(port) ? port.text : port?.getText()]).toEqual([where, 'syncInvoiceSequence'])
      // a da peça, não uma homônima local (gate socrático B2)
      expect([where, importsFromSequence(sf, 'syncInvoiceSequence'), declaresLocally(sf, 'syncInvoiceSequence')]).toEqual([where, true, false])
    }
  })

  it('todo issueInvoice( passa beforeNewLife: recordEndedLifeSequenceLine (venda e OS)', () => {
    const calls = callsOf('issueInvoice')
    expect(calls.map(c => c.where.split(':')[0]).sort()).toEqual([
      'src/modules/billing/billing.repository.ts', 'src/modules/service-orders/service-orders.repository.ts',
    ])
    for (const { where, call } of calls) {
      const input = call.arguments[4]
      expect([where, !!input && ts.isObjectLiteralExpression(input)]).toEqual([where, true])
      const prop = (input as ts.ObjectLiteralExpression).properties
        .find(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'beforeNewLife') as ts.PropertyAssignment | undefined
      expect([where, prop && ts.isIdentifier(prop.initializer) ? prop.initializer.text : prop?.getText()])
        .toEqual([where, 'recordEndedLifeSequenceLine'])
      expect([where, importsFromSequence(call.getSourceFile(), 'recordEndedLifeSequenceLine'), declaresLocally(call.getSourceFile(), 'recordEndedLifeSequenceLine')])
        .toEqual([where, true, false])
    }
  })

  it('ninguém chama a nota por outro nome: nenhum apelido, reexportação com apelido, atribuição ou desestruturação de cancelInvoice, issueInvoice ou das cópias', () => {
    for (const name of ['cancelInvoice', 'issueInvoice', 'syncInvoiceSequence', 'recordEndedLifeSequenceLine']) {
      expect([name, aliasedImportsOf(name)]).toEqual([name, []])
    }
  })

  it('as portas são OBRIGATÓRIAS na peça da nota (sem `?`) e do tipo InvoiceLifeSequencePort', () => {
    const cancel = sourceOf(path.join(SRC, 'shared', 'invoice', 'invoice-cancel.ts'))
    let param: ts.ParameterDeclaration | undefined
    cancel.forEachChild(n => {
      if (ts.isFunctionDeclaration(n) && n.name?.text === 'cancelInvoice') param = n.parameters.find(p => p.name.getText() === 'beforeLifeEnds')
    })
    expect(param).toBeDefined()
    expect(param!.questionToken).toBeUndefined()
    expect(param!.type?.getText()).toBe('InvoiceLifeSequencePort')

    const invoice = sourceOf(path.join(SRC, 'shared', 'invoice', 'invoice.ts'))
    let field: ts.PropertySignature | undefined
    invoice.forEachChild(n => {
      if (ts.isInterfaceDeclaration(n) && n.name.text === 'IssueInvoiceInput') {
        field = n.members.find(m => ts.isPropertySignature(m) && m.name.getText() === 'beforeNewLife') as ts.PropertySignature | undefined
      }
    })
    expect(field).toBeDefined()
    expect(field!.questionToken).toBeUndefined()
    expect(field!.type?.getText()).toBe('InvoiceLifeSequencePort')
  })

  it('a peça da nota não importa a da sequência (a porta existe para não criar o ciclo)', () => {
    const invoiceDir = path.join(SRC, 'shared', 'invoice')
    for (const f of fs.readdirSync(invoiceDir).filter(n => n.endsWith('.ts'))) {
      const specifiers: string[] = []
      sourceOf(path.join(invoiceDir, f)).forEachChild(n => {
        if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
          specifiers.push(n.moduleSpecifier.text)
        }
      })
      expect([f, specifiers.filter(m => /invoice-sequence-control/.test(m))]).toEqual([f, []])
    }
  })
})
