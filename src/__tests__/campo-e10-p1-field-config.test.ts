/// <reference types="jest" />
// CAMPO.E10.P1 — o lado API do motor de campos vira biblioteca (D-CF6, D-CF10; PM-17; ficha
// projetos/setes-api/SUBJECT/ENTIDADE_UNICA/ficha-campo-e10-p1-motor-de-campos-biblioteca.md).
//
// T2 — o salvar confere IGUAL antes e depois da extração: um ORÁCULO com a regra de hoje (cópia LITERAL de
// `src/shared/field-config/field-config.service.ts` no `main` bdb1186, linhas :38-53, :65-67, :77-83 e :109-131 — fora os nomes, só as
// duas LEITURAS do `assertClientRequired` viraram parâmetros: `findInterfaceIdByKeyCached` → `interfaceId` e `getResolvedFields` →
// `resolvedOf()`, e por isso o oráculo é síncrono) contra o adaptador `@shared/field-config`, numa grade de casos. A única diferença
// aceita é a S4 da ficha do fiscal-api:CAMPOS.E1.P1 (aceita pelo Valdo em 2026-12-02): membro HERDADO (de `Object.prototype` ou de outro
// protótipo) conta como AUSENTE — fica na tabela própria do fim, com o comportamento de hoje e o da biblioteca escritos lado a lado.
import * as repo from '../shared/field-config/field-config.repository'
import {
  getResolvedFields, invalidateFieldConfig, assertClientRequired, fieldNameToCamel,
} from '../shared/field-config/field-config.service'
import { HttpError } from '../shared/errors/http-error'
import { InstitutionPayload } from '../shared/types/express'
import * as barrel from '../shared/field-config'
import * as fieldsLib from 'fiscal-api/fields'
import fs from 'fs'
import path from 'path'

jest.mock('../shared/field-config/field-config.repository')
// T1: a biblioteca real, com espiões que repassam (a grade da T2 segue comparando o comportamento real)
jest.mock('fiscal-api/fields', () => {
  const actual = jest.requireActual('fiscal-api/fields')
  return { ...actual, resolveFields: jest.fn(actual.resolveFields), missingClientRequired: jest.fn(actual.missingClientRequired) }
})

const mockCatalog   = repo.listCatalogFields    as jest.Mock
const mockConfig    = repo.listFieldConfig      as jest.Mock
const mockFindByKey = repo.findInterfaceIdByKey as jest.Mock

const institution: InstitutionPayload = { institutionId: 7, userId: 1, role: 'admin', schemaName: 'setes_acme' }

// ── ORÁCULO: a regra de hoje, cópia literal (nomes com prefixo `oracle`, tipos locais, as duas leituras como parâmetro) ────────────────────────────────────
interface OCatalog { fieldName: string; tableName: string | null; kind: string; required: 'S' | 'N' }
interface OConfig { fieldName: string; fieldCaption: string | null; required: 'S' | 'N' | null; mask: string | null }
interface OResolved {
  fieldName: string; tableName: string | null; kind: string; requiredTech: 'S' | 'N'; required: 'S' | 'N'
  caption: string | null; mask: string | null; customized: 'S' | 'N'
}
interface OFieldError { field: string; message: string }

function oracleResolve(catalog: OCatalog[], config: OConfig[]): OResolved[] {          // service.ts :38-53
  const configByField = new Map(config.map(c => [c.fieldName, c]))

  const resolved: OResolved[] = catalog.map(cat => {
    const custom = configByField.get(cat.fieldName)
    return {
      fieldName:    cat.fieldName,
      tableName:    cat.tableName,
      kind:         cat.kind,
      requiredTech: cat.required,
      // técnico 'S' é inegociável; no resto vale o aperto do cliente
      required:     cat.required === 'S' ? 'S' : (custom?.required ?? 'N'),
      caption:      custom?.fieldCaption ?? null,
      mask:         custom?.mask ?? null,
      customized:   custom ? 'S' : 'N',
    }
  })
  return resolved
}

function oracleFieldNameToCamel(fieldName: string): string {                          // service.ts :65-67
  return fieldName.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
}

function oracleValueAtPath(values: Record<string, unknown>, path: string): unknown {   // service.ts :77-83
  return path.split('.').reduce<unknown>(
    (acc, key) => (acc !== null && typeof acc === 'object'
      ? (acc as Record<string, unknown>)[key] : undefined),
    values)
}

function oracleAssert(                                                                // service.ts :109-131
  interfaceId: number | null,
  resolvedOf: () => OResolved[],
  values: Record<string, unknown>,
  payloadPaths: Readonly<Record<string, string>> = {},
  onlyFields?: readonly string[],
): void {
  if (interfaceId === null) return

  const fields = resolvedOf()
  const missing: OFieldError[] = []
  for (const field of fields) {
    if (field.requiredTech === 'S' || field.required !== 'S') continue
    if (onlyFields && !onlyFields.includes(field.fieldName)) continue
    const path = payloadPaths[field.fieldName] ?? oracleFieldNameToCamel(field.fieldName)
    const value = oracleValueAtPath(values, path)
    if (value === undefined || value === null || String(value).trim() === '') {
      missing.push({
        field:   path,
        message: 'Campo obrigatório (configuração do cliente)',
      })
    }
  }
  if (missing.length > 0) {
    throw new HttpError(400, 'Campos obrigatórios não preenchidos', missing,
      'REQUIRED_FIELDS')
  }
}

// ── comparação ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Outcome = 'ok' | { status: number; message: string; fields: unknown; code: string | undefined } | { thrown: string }

async function outcome(run: () => Promise<void> | void): Promise<Outcome> {
  try { await run(); return 'ok' } catch (e) {
    if (e instanceof HttpError) return { status: e.statusCode, message: e.message, fields: e.fields, code: e.code }
    return { thrown: (e as Error).name }
  }
}

// cada caso numa tela PRÓPRIA (chave e id distintos): o cache da chave não tem invalidação e o TTL é lido no import (service.ts :14, :69-76)
let screenSeq = 0
const idByKey = new Map<string, number | null>()
const screenById = new Map<number, { catalog: OCatalog[]; config: OConfig[] }>()
function newScreen(catalog: OCatalog[], config: OConfig[], hasCatalog = true): { key: string; id: number | null } {
  screenSeq += 1
  const key = `campo-e10-p1-tela-${screenSeq}`
  const id = hasCatalog ? 9000 + screenSeq : null
  idByKey.set(key, id)
  if (id !== null) {
    screenById.set(id, { catalog, config })
    invalidateFieldConfig(institution.institutionId, id)
  }
  return { key, id }
}

function setAtPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const steps = path.split('.')
  let at = target
  for (const step of steps.slice(0, -1)) {
    if (at[step] === null || typeof at[step] !== 'object') at[step] = {}
    at = at[step] as Record<string, unknown>
  }
  at[steps[steps.length - 1]] = value
}

// ── a grade ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const CATALOG: OCatalog[] = [
  { fieldName: 'id',                    tableName: 'tb_x',        kind: 'Integer', required: 'S' },   // técnico: só o DTO confere
  { fieldName: 'name',                  tableName: 'tb_x',        kind: 'String',  required: 'N' },
  { fieldName: 'aliq_iss',              tableName: 'tb_x',        kind: 'Float',   required: 'N' },
  { fieldName: 'tb_financial_plans_id', tableName: 'tb_x',        kind: 'Integer', required: 'N' },
  { fieldName: 'classification_code',   tableName: 'tb_x_ibscbs', kind: 'String',  required: 'N' },
  { fieldName: 'note',                  tableName: 'tb_x',        kind: 'String',  required: 'N' },   // não apertado
]
const ADJUST: OConfig[] = [
  { fieldName: 'id',                    fieldCaption: null,  required: 'N',  mask: null },
  { fieldName: 'name',                  fieldCaption: null,  required: 'S',  mask: null },
  { fieldName: 'aliq_iss',              fieldCaption: null,  required: 'S',  mask: '#,##' },
  { fieldName: 'tb_financial_plans_id', fieldCaption: null,  required: 'S',  mask: null },
  { fieldName: 'classification_code',   fieldCaption: 'cClassTrib', required: 'S', mask: null },
  { fieldName: 'note',                  fieldCaption: 'Obs', required: null, mask: null },
]
const PATHS: ReadonlyArray<Readonly<Record<string, string>>> = [
  {},
  { tb_financial_plans_id: 'financialPlansId' },
  { classification_code: 'ibscbs.classificationCode' },
  { tb_financial_plans_id: 'financialPlansId', classification_code: 'ibscbs.classificationCode', name: 'name' },
  { name: '' },                                              // caminho '' é caminho (lê a chave ''), não "sem caminho": `??`, não `||`
]
const SAMPLES: readonly unknown[] = [undefined, null, '', '  ', '\t\n', 0, false, NaN, {}, [], 'x', ' a ', 1, -1, true]
const ONLY: ReadonlyArray<readonly string[] | undefined> = [
  undefined, [], ['name'], ['aliq_iss', 'classification_code'], ['id', 'note'], ['tb_financial_plans_id', 'name', 'aliq_iss'],
]

function payloadsFor(paths: Readonly<Record<string, string>>): Array<{ label: string; values: Record<string, unknown> }> {
  const pathOf = (f: string): string => paths[f] ?? oracleFieldNameToCamel(f)
  const out: Array<{ label: string; values: Record<string, unknown> }> = [{ label: 'payload vazio', values: {} }]
  for (const v of SAMPLES) {
    const values: Record<string, unknown> = {}
    for (const c of CATALOG) setAtPath(values, pathOf(c.fieldName), v)
    out.push({ label: `todos = ${String(JSON.stringify(v))}`, values })
  }
  // só o nome preenchido; degrau do caminho ausente, nulo, texto e objeto vazio
  out.push({ label: 'só o nome', values: { name: 'Fulano' } })
  out.push({ label: 'degrau nulo', values: { name: 'a', aliqIss: 1, financialPlansId: 2, tbFinancialPlansId: 2, ibscbs: null } })
  out.push({ label: 'degrau texto', values: { name: 'a', aliqIss: 1, financialPlansId: 2, tbFinancialPlansId: 2, ibscbs: 'texto' } })
  out.push({ label: 'degrau vazio', values: { name: 'a', aliqIss: 1, financialPlansId: 2, tbFinancialPlansId: 2, ibscbs: {} } })
  return out
}

beforeEach(() => {
  mockCatalog.mockReset()
  mockConfig.mockReset()
  mockFindByKey.mockReset()
  mockFindByKey.mockImplementation(async (k: string) => idByKey.get(k) ?? null)
  mockCatalog.mockImplementation(async (iid: number) => screenById.get(iid)?.catalog ?? [])
  mockConfig.mockImplementation(async (_s: string, _inst: number, iid: number) => screenById.get(iid)?.config ?? [])
})

describe('CAMPO.E10.P1 · T2 — getResolvedFields responde igual ao oráculo (catálogo × ajuste do cliente)', () => {
  const cases: Array<{ name: string; catalog: OCatalog[]; config: OConfig[] }> = [
    { name: 'catálogo vazio', catalog: [], config: [] },
    { name: 'catálogo sem ajuste', catalog: CATALOG, config: [] },
    { name: 'a grade inteira (técnico S com ajuste N, ajuste null, legenda e máscara)', catalog: CATALOG, config: ADJUST },
    { name: 'ajuste fora do catálogo não entra', catalog: CATALOG.slice(0, 2),
      config: [{ fieldName: 'fantasma', fieldCaption: 'X', required: 'S', mask: '#' }, ...ADJUST] },
    { name: 'ajuste repetido do mesmo campo: vale o último', catalog: CATALOG,
      config: [{ fieldName: 'name', fieldCaption: 'A', required: 'S', mask: null }, { fieldName: 'name', fieldCaption: 'B', required: 'N', mask: '##' }] },
    { name: 'técnico S com ajuste de legenda e required null', catalog: CATALOG,
      config: [{ fieldName: 'id', fieldCaption: 'Código', required: null, mask: '###' }] },
    { name: 'a ordem é a do catálogo', catalog: [...CATALOG].reverse(), config: [...ADJUST].reverse() },
    { name: "legenda e máscara '' ficam '' (`??`, não `||`)", catalog: CATALOG,
      config: [{ fieldName: 'name', fieldCaption: '', required: 'S', mask: '' }, { fieldName: 'note', fieldCaption: '', required: null, mask: '' }] },
  ]
  it.each(cases)('$name', async ({ catalog, config }) => {
    const { id } = newScreen(catalog, config)
    const got = await getResolvedFields(institution.schemaName, institution.institutionId, id as number)
    expect(got).toEqual(oracleResolve(catalog, config))
  })
})

describe('CAMPO.E10.P1 · T2 — assertClientRequired responde igual ao oráculo (a grade do salvar)', () => {
  it('caminhos × valores × onlyFields: o mesmo desfecho (ok, ou 400 com a mesma mensagem, `fields[]` e código)', async () => {
    let compared = 0
    let refusedCount = 0
    for (const paths of PATHS) {
      for (const { label, values } of payloadsFor(paths)) {
        for (const only of ONLY) {
          const { key, id } = newScreen(CATALOG, ADJUST)
          const got = await outcome(() => assertClientRequired(institution, key, values, paths, only))
          const want = await outcome(() => oracleAssert(id, () => oracleResolve(CATALOG, ADJUST), values, paths, only))
          expect({ paths, label, only, got }).toEqual({ paths, label, only, got: want })
          compared += 1
          if (want !== 'ok' && 'status' in want && want.status === 400) refusedCount += 1
        }
      }
    }
    expect(compared).toBe(PATHS.length * (SAMPLES.length + 5) * ONLY.length)
    expect(refusedCount).toBeGreaterThan(0)                    // a grade exercita a recusa, não só o "ok"
    expect(refusedCount).toBeLessThan(compared)                // e o aceite
  })

  it('tela sem catálogo: nada a conferir, e o catálogo nem é lido', async () => {
    const { key, id } = newScreen(CATALOG, ADJUST, false)
    expect(await outcome(() => assertClientRequired(institution, key, {}))).toBe('ok')
    expect(await outcome(() => oracleAssert(id, () => oracleResolve(CATALOG, ADJUST), {}))).toBe('ok')
    expect(mockCatalog).not.toHaveBeenCalled()
  })

  it('fieldNameToCamel responde igual ao oráculo', () => {
    for (const f of ['tb_country_id', 'name', 'aliq_iss', 'a_1b', 'x__y', '_lead', 'trail_', 'ABC_def', 'a_b_c', 'tb_x_ibscbs', ''])
      expect([f, fieldNameToCamel(f)]).toEqual([f, oracleFieldNameToCamel(f)])
  })
})

// ── S4 (aceita em 2026-12-02): membro HERDADO conta como ausente ─────────────────────────────────────────────────────────────────────
// Hoje: `value_of` → `valueOf` acha a função herdada e conta como PREENCHIDO; `payloadPaths['constructor']` devolve a função `Object` e o
// `split` quebra (TypeError); um payload cujo valor vem de PROTÓTIPO (objeto criado sobre outro, getter de classe) conta como preenchido.
// Na biblioteca: só propriedade PRÓPRIA, em `payloadPaths` e em cada degrau do caminho — o herdado é AUSENTE (400 com o campo). Nenhum
// catálogo real tem nome herdado de `Object.prototype` (S-D da ficha) e todo chamador real passa a saída do Zod (só propriedades
// próprias). O ADAPTADOR responde como `S4_SERVICE` diz; o oráculo segue a regra de hoje.
const S4_SERVICE = 'library' as 'today' | 'library'   // mudança 3: a biblioteca (era 'today' na mudança 2)
const REQUIRED_400 = (field: string): Outcome => ({
  status: 400, message: 'Campos obrigatórios não preenchidos', code: 'REQUIRED_FIELDS',
  fields: [{ field, message: 'Campo obrigatório (configuração do cliente)' }],
})
class WithGetter { get name(): string { return 'x' } }
const S4_CASES: Array<{ name: string; column: string; values?: () => Record<string, unknown>; today: Outcome; library: Outcome }> = [
  { name: 'coluna value_of (valueOf herdado)',  column: 'value_of',    today: 'ok', library: REQUIRED_400('valueOf') },
  { name: 'coluna to_string (toString herdado)', column: 'to_string',   today: 'ok', library: REQUIRED_400('toString') },
  { name: 'coluna constructor (payloadPaths herdado)', column: 'constructor', today: { thrown: 'TypeError' }, library: REQUIRED_400('constructor') },
  { name: 'payload sobre outro protótipo (name herdado)', column: 'name', values: () => Object.create({ name: 'x' }) as Record<string, unknown>,
    today: 'ok', library: REQUIRED_400('name') },
  { name: 'payload com getter de classe (name herdado)', column: 'name',
    values: () => new WithGetter() as unknown as Record<string, unknown>, today: 'ok', library: REQUIRED_400('name') },
]

describe(`CAMPO.E10.P1 · S4 — membro herdado conta como ausente (o adaptador responde como "${S4_SERVICE}")`, () => {
  it.each(S4_CASES)('$name', async ({ column, values, today, library }) => {
    const catalog: OCatalog[] = [{ fieldName: column, tableName: 'tb_x', kind: 'String', required: 'N' }]
    const config: OConfig[] = [{ fieldName: column, fieldCaption: null, required: 'S', mask: null }]
    const { key, id } = newScreen(catalog, config)
    expect(await outcome(() => oracleAssert(id, () => oracleResolve(catalog, config), values?.() ?? {}))).toEqual(today)
    expect(await outcome(() => assertClientRequired(institution, key, values?.() ?? {}))).toEqual(S4_SERVICE === 'today' ? today : library)
  })
})

// ── T1 — o adaptador DELEGA à biblioteca `fiscal-api/fields` (mudança 3 da ficha) ───────────────────────────────────────────────────────
describe('CAMPO.E10.P1 · T1 — `@shared/field-config` é adaptador fino sobre `fiscal-api/fields`', () => {
  const servicePath = path.join(__dirname, '..', 'shared', 'field-config', 'field-config.service.ts')
  const typesPath = path.join(__dirname, '..', 'shared', 'field-config', 'field-config.types.ts')

  it('(a) o fonte importa a regra da biblioteca e não guarda cópia dela (nem dos tipos)', () => {
    const src = fs.readFileSync(servicePath, 'utf8')
    expect(src).toContain("import { resolveFields, missingClientRequired } from 'fiscal-api/fields'")
    expect(src).toContain("export { fieldNameToCamel } from 'fiscal-api/fields'")
    for (const copy of ['configByField', 'function valueAtPath', 'String(value).trim()', '.replace(/_([a-z0-9])/g', "'Campo obrigatório (configuração do cliente)'"])
      expect([copy, src.includes(copy)]).toEqual([copy, false])
    const types = fs.readFileSync(typesPath, 'utf8')
    expect(types).toContain("export type { CatalogFieldRow, FieldConfigRow, ResolvedField } from 'fiscal-api/fields'")
    expect(types).not.toMatch(/\binterface\s+\w+/)
  })

  it('(b) getResolvedFields chama resolveFields com as linhas lidas; assertClientRequired chama missingClientRequired com os quatro argumentos', async () => {
    const resolveSpy = fieldsLib.resolveFields as jest.Mock
    const missingSpy = fieldsLib.missingClientRequired as jest.Mock
    resolveSpy.mockClear()
    missingSpy.mockClear()
    const { key } = newScreen(CATALOG, ADJUST)
    const values = { name: 'Fulano', ibscbs: {} }
    const paths = { classification_code: 'ibscbs.classificationCode' }
    const only = ['name', 'classification_code']
    const got = await outcome(() => assertClientRequired(institution, key, values, paths, only))
    expect(resolveSpy).toHaveBeenCalledTimes(1)
    expect(resolveSpy).toHaveBeenCalledWith(CATALOG, ADJUST)
    expect(missingSpy).toHaveBeenCalledTimes(1)
    expect(missingSpy).toHaveBeenCalledWith(resolveSpy.mock.results[0].value, values, paths, only)
    expect(got).toEqual(REQUIRED_400('ibscbs.classificationCode'))
  })

  it('(c) fieldNameToCamel do barrel é a função da biblioteca; a mensagem por campo é CLIENT_REQUIRED_MESSAGE', () => {
    expect(barrel.fieldNameToCamel).toBe(fieldsLib.fieldNameToCamel)
    expect(fieldsLib.CLIENT_REQUIRED_MESSAGE).toBe('Campo obrigatório (configuração do cliente)')
  })
})
