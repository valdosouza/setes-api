/// <reference types="jest" />
// CERCAS da frente tb_terminal (onda 0 — prompt_frente_terminal.md §9/§10). Varrem src/ e falham se a regra voltar a ser
// quebrada — nenhuma depende de memória de quem codifica:
//  1. tb_terminal_holder tem produtor PRÓPRIO (o setes-sync — D-TM11): NENHUM INSERT/UPDATE/DELETE/REPLACE nela no setes-api;
//  2. tb_terminal só é ESCRITA pela peça @shared/terminal e pelo service do módulo terminals (um escritor por tabela);
//  3. a montagem: /api/terminals com adminGuard (D-TM14 — até a guarda por roteador da D-PV2), 'terminals' estrutural e na
//     lista de flags do onboarding;
//  4. DÍVIDA dos literais `terminal = 0` / `terminal: 0` (D-TM16 — a troca TOTAL pela peça executa DEPOIS dos merges de
//     `privilegios-crud` e `merchandise`): a contagem por arquivo está CONGELADA — só pode diminuir (forma (b) da Q-TM7 até a (a)).
import fs from 'fs'
import path from 'path'
import { STRUCTURAL_INTERFACE_KEYS } from '../modules/institutions/institutions.repository'
import { WEB_TERMINAL } from '../shared/terminal'

const SRC = path.resolve(__dirname, '..')
const SKIP_DIRS = new Set(['__tests__', 'test-setup'])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out) }
    else if (e.name.endsWith('.ts')) out.push(path.join(dir, e.name))
  }
  return out
}

/** Código sem comentários de linha nem linhas de bloco (CRLF-safe — lição da time-zone-fence). */
function codeLines(file: string): string[] {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .map(line => line.replace(/\/\/.*$/, ''))
    .map(line => (/^\s*\*/.test(line) || /^\s*\/\*/.test(line)) ? '' : line)
}

const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, '/')

describe('cerca 1 — tb_terminal_holder nunca é escrita pelo setes-api (D-TM11)', () => {
  it('nenhum INSERT/UPDATE/DELETE/REPLACE em tb_terminal_holder fora das migrations', () => {
    const hits: string[] = []
    for (const file of walk(SRC)) {
      if (rel(file).startsWith('migrations/')) continue
      const code = codeLines(file).join('\n')
      // escrita = verbo seguido (na mesma instrução) do nome da tabela
      for (const re of [/\bINSERT\s+(?:IGNORE\s+)?INTO\s+[`"']?[\w`".]*tb_terminal_holder\b/i,
                        /\bUPDATE\s+[`"']?[\w`".]*tb_terminal_holder\b/i,
                        /\bDELETE\s+FROM\s+[`"']?[\w`".]*tb_terminal_holder\b/i,
                        /\bREPLACE\s+INTO\s+[`"']?[\w`".]*tb_terminal_holder\b/i]) {
        if (re.test(code)) hits.push(`${rel(file)}: ${re.source.slice(2, 10)}… tb_terminal_holder`)
      }
    }
    expect(hits).toEqual([])
  })
})

describe('cerca 2 — tb_terminal tem UM escritor: a peça e o service do módulo', () => {
  it('INSERT/UPDATE em tb_terminal só em shared/terminal e modules/terminals/terminals.service', () => {
    const allowed = new Set(['shared/terminal/terminal.ts', 'modules/terminals/terminals.service.ts'])
    const hits: string[] = []
    for (const file of walk(SRC)) {
      if (rel(file).startsWith('migrations/')) continue
      const code = codeLines(file).join('\n')
      if (/\b(?:INSERT\s+(?:IGNORE\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+[`"']?[\w`".]*tb_terminal\b(?!_holder)/i.test(code)
          && !allowed.has(rel(file))) hits.push(rel(file))
    }
    expect(hits).toEqual([])
  })
  it('nenhum DELETE físico de tb_terminal (PADROES §3.1 — soft delete)', () => {
    for (const file of walk(SRC)) {
      if (rel(file).startsWith('migrations/')) continue
      expect({ file: rel(file), physical: /\bDELETE\s+FROM\s+[`"']?[\w`".]*tb_terminal\b/i.test(codeLines(file).join('\n')) })
        .toEqual({ file: rel(file), physical: false })
    }
  })
})

describe('cerca 3 — montagem e estrutura (D-TM14)', () => {
  it('/api/terminals montado com adminGuard no gateway (até o gatedModule da D-PV2)', () => {
    const router = fs.readFileSync(path.join(SRC, 'gateway', 'router.ts'), 'utf8')
    expect(router).toMatch(/router\.use\('\/terminals',\s*adminGuard,\s*terminalsRoutes\)/)
  })
  it("'terminals' é interface ESTRUTURAL e flag padrão do onboarding", () => {
    expect(STRUCTURAL_INTERFACE_KEYS).toContain('terminals')
    const repo = fs.readFileSync(path.join(SRC, 'modules', 'institutions', 'institutions.repository.ts'), 'utf8')
    const defaults = /const defaultModules = \[([\s\S]*?)\]/.exec(repo)![1]
    expect(defaults).toMatch(/'terminals'/)
  })
  it('o boot confere o schema da 074 (assertTerminalSchema em server.ts)', () => {
    const server = fs.readFileSync(path.join(SRC, 'server.ts'), 'utf8')
    expect(server).toMatch(/assertTerminalSchema\(\)/)
  })
  it('WEB_TERMINAL da peça É a constante do núcleo fiscal (uma definição — D-NE12/D-TM16)', () => {
    expect(WEB_TERMINAL).toBe(0)
  })
})

/**
 * CERCAS DO MERGE (gate socrático da onda 0, §10.8): três religações que NINGUÉM acusaria se esquecidas no rebase sobre a
 * `merchandise` — quebram aqui no instante em que o módulo irmão aparecer na árvore.
 */
describe('cerca 5 — religações obrigatórias quando a branch merchandise chegar ao main', () => {
  const catalogOwner = path.join(SRC, 'shared', 'catalog-owner')
  const pieceSrc = fs.readFileSync(path.join(SRC, 'shared', 'terminal', 'terminal.ts'), 'utf8')
  const typesSrc = fs.readFileSync(path.join(SRC, 'shared', 'terminal', 'terminal.types.ts'), 'utf8')
  const institutionsService = fs.readFileSync(path.join(SRC, 'modules', 'institutions', 'institutions.service.ts'), 'utf8')

  it('com @shared/catalog-owner presente, o leitor interino DELEGA a ele (um leitor da origem dos cadastros — D-TM10)', () => {
    if (!fs.existsSync(catalogOwner)) return   // antes do merge: o leitor interino é o único
    expect(pieceSrc).toMatch(/from '@shared\/catalog-owner'/)
    expect(pieceSrc).not.toMatch(/information_schema\.COLUMNS/)          // a sonda morre com a 072 no main
    expect(typesSrc).toMatch(/export \{ SOURCE_KINDS[^}]*\} from '@shared\/catalog-owner'/)   // alfabeto W/L/P: uma definição
  })
  it('com o ato "encerrar a transição" presente, ele INATIVA o servidor local pela peça (D-TM10 item 4)', () => {
    if (!/endLegacyTransitionTx/.test(institutionsService)) return   // antes do merge: o ato não existe
    expect(institutionsService).toMatch(/inactivateLocalServerTerminal\(/)
  })
})

/**
 * DÍVIDA CONGELADA (Q-TM7 forma (b) até a (a) — D-TM16): contagem de 2026-10-21 no `main` f53a618 + onda 0. Toda linha com
 * `terminal = 0` (filtro/INSERT) ou `terminal: 0` fora da peça. Arquivo que CAI da lista = conversão feita (atualize o número
 * para baixo); arquivo NOVO com literal = reprovado — código novo nasce pela peça (`WEB_TERMINAL`).
 */
export const TERMINAL_LITERAL_DEBT: Readonly<Record<string, number>> = {
  'modules/service-orders/service-orders.repository.ts': 20,
  'modules/billing/billing.repository.ts': 18,
  'shared/invoice/invoice-cancel.ts': 12,
  'modules/orders/orders.repository.ts': 12,
  'shared/financial-settlement/settlement-batch.ts': 11,
  'modules/order-returns/order-returns.repository.ts': 11,
  'shared/order-return/order-return.ts': 7,
  'shared/invoice/invoice.ts': 6,
  'modules/cashier/cashier.repository.ts': 5,
  'shared/financial-settlement/financial-settlement.ts': 5,
  'shared/check/check.ts': 8,
  'shared/service-order/service-order.ts': 4,
  'shared/order/order.ts': 3,
  'shared/order-installment/order-installment.ts': 3,
  'shared/title-charge/title-charge.ts': 2,
  'shared/invoice/invoice-cancel-waiver.ts': 2,
  'shared/financial-settlement/title-balance.ts': 1,
  'shared/commission/commission.ts': 2,
  'shared/bank-slip/bank-slip.ts': 2,
  'modules/settlements/settlements.repository.ts': 2,
  'shared/order-billing/order-billing.ts': 1,
  'modules/checks/checks.repository.ts': 1,
  'modules/billing/billing.interface-resolver.ts': 1,
  'modules/bank-slips/bank-slips.repository.ts': 1,
}   // 24 arquivos · 140 literais em CÓDIGO (146 ocorrências textuais, 6 em comentários)

export function countTerminalLiterals(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const file of walk(SRC)) {
    const r = rel(file)
    if (r.startsWith('migrations/') || r.startsWith('shared/terminal/')) continue
    let n = 0
    for (const line of codeLines(file)) {
      n += (line.match(/\bterminal\s*=\s*0\b/g) ?? []).length
      n += (line.match(/\bterminal:\s*0\b/g) ?? []).length
    }
    if (n > 0) counts[r] = n
  }
  return counts
}

describe('cerca 4 — dívida dos literais terminal = 0 só diminui (D-TM16, Q-TM7 (b))', () => {
  it('nenhum arquivo acima da contagem congelada e nenhum arquivo novo com literal', () => {
    const counts = countTerminalLiterals()
    const over = Object.entries(counts)
      .filter(([file, n]) => n > (TERMINAL_LITERAL_DEBT[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} > ${TERMINAL_LITERAL_DEBT[file] ?? 0}`)
    expect(over).toEqual([])
  })
  it('contagem congelada não está acima da realidade (arquivo convertido = atualizar a tabela)', () => {
    const counts = countTerminalLiterals()
    const stale = Object.entries(TERMINAL_LITERAL_DEBT)
      .filter(([file, n]) => (counts[file] ?? 0) < n)
      .map(([file, n]) => `${file}: congelado ${n}, real ${counts[file] ?? 0}`)
    expect(stale).toEqual([])
  })
})
