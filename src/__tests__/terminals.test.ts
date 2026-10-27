/// <reference types="jest" />
// Módulo terminals + peça @shared/terminal (frente tb_terminal, onda 0 — prompt_frente_terminal.md §9, migration 074).
// Invariantes fixadas: o 0 é constante (409 em toda rota com id 0 — D-TM16); número cunhado SOB a trava da institution e
// contando excluídos (regra 7 + A-TM4); coerência kind × origem dos cadastros (D-TM9/D-TM10) pela regra pura; descrição
// repetida/2º L = 409 pelo NOME do índice (regra 10); pareado trava kind e exclusão (A-TM3/D-TM11); inativar L = ato
// (D-TM10 item 4); exclusão = soft delete; leitura interina da origem (chave viva = L, senão W) até a 072 da `merchandise`.
import pool from '../shared/db/connection'
import * as counters from '../shared/db/counters'
import {
  WEB_TERMINAL, WEB_TERMINAL_LABEL, isWebTerminal, assertNotWebTerminal, terminalKindVerdict, terminalDupToHttpError,
  sourceKindOfInstitution, resetSourceKindProbe, nextTerminalId, toTerminalRow, inactivateLocalServerTerminal,
} from '../shared/terminal'
import { terminalBodyDto, terminalUpdateDto } from '../modules/terminals/terminals.dto'
import { TERMINAL_SEARCH_CRITERIA } from '../modules/terminals/terminals.repository'
import {
  createTerminal, editTerminal, removeTerminal, fetchTerminal, fetchTerminalSearchCriteria,
} from '../modules/terminals/terminals.service'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn() },
}))

const mockQuery = (pool as any).query as jest.Mock
const mockGetConnection = (pool as any).getConnection as jest.Mock

function fakeConn() {
  const conn = {
    query: jest.fn(), beginTransaction: jest.fn(), commit: jest.fn(),
    rollback: jest.fn(), release: jest.fn(),
  }
  mockGetConnection.mockResolvedValue(conn)
  return conn
}

/** Respostas do banco na ORDEM das consultas do caminho (cada chamada = um array [rows]). */
function answers(conn: { query: jest.Mock }, ...rows: unknown[]) {
  for (const r of rows) conn.query.mockResolvedValueOnce(r)
}

const dup = (key: string) => Object.assign(new Error(`Duplicate entry 'x' for key '${key}'`), { code: 'ER_DUP_ENTRY', errno: 1062, sqlMessage: `Duplicate entry 'x' for key '${key}'` })
const scope = { schemaName: 'setes_acme', institutionId: 7 }
const sql = (conn: { query: jest.Mock }, i: number) => String(conn.query.mock.calls[i][0])

beforeEach(() => { jest.clearAllMocks(); resetSourceKindProbe(); counters.setLockWaitSupported(false) })

// ---------------------------------------------------------------------
// Peça — constantes e regra pura
// ---------------------------------------------------------------------

describe('@shared/terminal — constante e regra pura', () => {
  it('WEB_TERMINAL é o 0 do núcleo fiscal, com rótulo "Internet" (D-TM16); o 0 nunca é registro', () => {
    expect(WEB_TERMINAL).toBe(0)
    expect(WEB_TERMINAL_LABEL).toBe('Internet')
    expect(isWebTerminal(0)).toBe(true)
    expect(isWebTerminal(1)).toBe(false)
    expect(() => assertNotWebTerminal(0)).toThrow(expect.objectContaining({ statusCode: 409, code: 'TERMINAL_WEB_RESERVED' }))
    expect(() => assertNotWebTerminal(3)).not.toThrow()
  })

  it('terminalKindVerdict: W não registra; P só PDV; L admite UM servidor local ativo + PDVs (D-TM9/D-TM10)', () => {
    expect(terminalKindVerdict('W', 'P', false)).toEqual({ allowed: false, reason: 'web-institution' })
    expect(terminalKindVerdict('W', 'L', false)).toEqual({ allowed: false, reason: 'web-institution' })
    expect(terminalKindVerdict('P', 'P', false)).toEqual({ allowed: true })
    expect(terminalKindVerdict('P', 'L', false)).toEqual({ allowed: false, reason: 'pdv-only' })
    expect(terminalKindVerdict('L', 'P', true)).toEqual({ allowed: true })
    expect(terminalKindVerdict('L', 'L', false)).toEqual({ allowed: true })
    expect(terminalKindVerdict('L', 'L', true)).toEqual({ allowed: false, reason: 'local-server-taken' })
  })

  it('ER_DUP_ENTRY vira 409 tipado pelo NOME do índice (regra 10) — e só dos índices desta peça', () => {
    expect(terminalDupToHttpError(dup('uq_terminal_live_description'))).toMatchObject({ statusCode: 409, code: 'TERMINAL_DESCRIPTION_TAKEN', fields: [{ field: 'description' }] })
    expect(terminalDupToHttpError(dup('uq_terminal_local_server'))).toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED' })
    expect(terminalDupToHttpError(dup('tb_terminal.uq_terminal_local_server'))).toMatchObject({ code: 'TERMINAL_KIND_NOT_ALLOWED' })   // forma do MySQL 8
    expect(terminalDupToHttpError(dup('PRIMARY'))).toBeNull()
    expect(terminalDupToHttpError(new Error('x'))).toBeNull()
  })

  it('toTerminalRow: o (h.x IS NOT NULL) do driver vira boolean', () => {
    expect(toTerminalRow({ id: '2', description: 'Caixa', kind: 'P', active: 'S', paired: 1, pairedAt: '2026-10-21 10:00:00' }))
      .toEqual({ id: 2, description: 'Caixa', kind: 'P', active: 'S', paired: true, pairedAt: '2026-10-21 10:00:00' })
    expect(toTerminalRow({ id: 3, description: 'x', kind: 'L', active: 'N', paired: 0, pairedAt: null }).paired).toBe(false)
  })
})

describe('@shared/terminal — origem dos cadastros (interina até a 072)', () => {
  it('sem a coluna source_kind: chave do sincronizador viva = L, sem chave = W (regra do backfill da 072)', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ n: 0 }]])        // sonda da coluna (uma vez por processo)
      .mockResolvedValueOnce([[{ hasKey: 1 }]])
      .mockResolvedValueOnce([[{ hasKey: 0 }]])
    expect(await sourceKindOfInstitution(pool as any, 7)).toBe('L')
    expect(await sourceKindOfInstitution(pool as any, 8)).toBe('W')
    expect(mockQuery).toHaveBeenCalledTimes(3)
    expect(String(mockQuery.mock.calls[1][0])).toContain("deleted = 'N'")   // ativa OU pausada: a pausa não muda o dono (D-PR48)
    expect(String(mockQuery.mock.calls[1][0])).not.toContain("active = 'S'")
  })

  it('com a coluna (branch merchandise mergeada): lê o fato declarado; valor ilegível = 409 (nunca presume)', async () => {
    mockQuery
      .mockResolvedValueOnce([[{ n: 1 }]])
      .mockResolvedValueOnce([[{ sourceKind: 'P' }]])
      .mockResolvedValueOnce([[{ sourceKind: 'x' }]])
    expect(await sourceKindOfInstitution(pool as any, 7)).toBe('P')
    await expect(sourceKindOfInstitution(pool as any, 7)).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('@shared/terminal — cunhagem', () => {
  it('nextTerminalId: trava da institution PRIMEIRO (regra 7) e MAX+1 FOR UPDATE pelo prefixo da PK, sem filtrar deleted (A-TM4)', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ nextId: 4 }]])
    expect(await nextTerminalId(conn as any, 'setes_acme', 7)).toBe(4)
    expect(sql(conn, 0)).toMatch(/setes_central\.tb_institution WHERE id = \? FOR UPDATE/)
    expect(sql(conn, 1)).toMatch(/COALESCE\(MAX\(id\), 0\) \+ 1/)
    expect(sql(conn, 1)).toMatch(/WHERE tb_institution_id = \? FOR UPDATE/)
    expect(sql(conn, 1)).not.toMatch(/deleted/)
  })

  it('inactivateLocalServerTerminal: a ÚNICA porta que inativa o L (para o ato "encerrar a transição")', async () => {
    const conn = { query: jest.fn().mockResolvedValueOnce([{ affectedRows: 1 }]) }
    expect(await inactivateLocalServerTerminal(conn, 'setes_acme', 7)).toBe(1)
    expect(sql(conn, 0)).toMatch(/SET active = 'N'/)
    expect(sql(conn, 0)).toMatch(/kind = 'L' AND active = 'S' AND deleted = 'N'/)
  })
})

// ---------------------------------------------------------------------
// DTO e critérios
// ---------------------------------------------------------------------

describe('terminals dto / critérios', () => {
  it('description 1..50, kind L|P (W não é escolha — D-TM16), active default S; id ignorado', () => {
    const r = terminalBodyDto.safeParse({ description: '  Caixa 1 ', kind: 'P', id: 99 })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data).toEqual({ description: 'Caixa 1', kind: 'P', active: 'S' })
    expect(terminalBodyDto.safeParse({ description: 'x', kind: 'W' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: '', kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 'a'.repeat(51), kind: 'P' }).success).toBe(false)
    expect(terminalBodyDto.safeParse({ description: 'x', kind: 'L', active: 'X' }).success).toBe(false)
  })

  it('PUT exige active (ADV-TM-01); descrição só de largura zero é recusada e a largura zero no meio é removida (ADV-TM-03)', () => {
    expect(terminalUpdateDto.safeParse({ description: 'x', kind: 'P' }).success).toBe(false)
    expect(terminalUpdateDto.safeParse({ description: 'x', kind: 'P', active: 'N' }).success).toBe(true)
    expect(terminalBodyDto.safeParse({ description: '​‌', kind: 'P' }).success).toBe(false)
    const r = terminalBodyDto.safeParse({ description: 'Caixa​ 1', kind: 'P' })
    expect(r.success && r.data.description).toBe('Caixa 1')
  })

  it('critérios: descrição (D-BA21), kind por opções L/P, ativo e pareado (bool pelo LEFT JOIN 1:1 da base)', async () => {
    const keys = TERMINAL_SEARCH_CRITERIA.map(c => c.key)
    expect(keys).toEqual(['description', 'kind', 'active', 'paired'])
    expect(TERMINAL_SEARCH_CRITERIA.find(c => c.key === 'kind')!.options).toEqual(['L', 'P'])
    const pub = await fetchTerminalSearchCriteria()
    expect(pub.every(c => !('expr' in c))).toBe(true)
  })
})

// ---------------------------------------------------------------------
// Service — criação
// ---------------------------------------------------------------------

describe('createTerminal', () => {
  it('P em institution L: trava → MAX+1 → origem → INSERT puro; devolve o número cunhado', async () => {
    const conn = fakeConn()
    answers(conn,
      [[{ id: 7 }]],            // lockInstitutionCounters
      [[{ nextId: 3 }]],        // MAX+1
      [[{ n: 0 }]],             // sonda da coluna source_kind
      [[{ hasKey: 1 }]],        // chave viva → L
      [{ affectedRows: 1 }],    // INSERT
    )
    expect(await createTerminal({ description: 'Caixa 1', kind: 'P', active: 'S' }, scope)).toBe(3)
    expect(sql(conn, 4)).toMatch(/INSERT INTO `setes_acme`\.tb_terminal/)
    expect(sql(conn, 4)).not.toMatch(/ON DUPLICATE KEY/)   // regra 10: INSERT puro
    expect(conn.commit).toHaveBeenCalled()
  })

  it('institution W (sem chave) não registra terminal — 409 TERMINAL_KIND_NOT_ALLOWED, nada gravado', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ nextId: 1 }]], [[{ n: 0 }]], [[{ hasKey: 0 }]])
    await expect(createTerminal({ description: 'Caixa 1', kind: 'P', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED', fields: [{ field: 'kind' }] })
    expect(conn.query).toHaveBeenCalledTimes(4)
    expect(conn.rollback).toHaveBeenCalled()
  })

  it('2º servidor local em institution L: pré-conferência (depois da trava) recusa; e se a corrida passar, o UNIQUE vira o MESMO 409', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ nextId: 2 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [[{ 1: 1 }]])   // já há L ativo
    await expect(createTerminal({ description: 'Servidor 2', kind: 'L', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED' })

    const conn2 = fakeConn()
    answers(conn2, [[{ id: 7 }]], [[{ nextId: 2 }]], [[{ hasKey: 1 }]], [[]])
    conn2.query.mockRejectedValueOnce(dup('uq_terminal_local_server'))
    await expect(createTerminal({ description: 'Servidor 2', kind: 'L', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED' })
    expect(conn2.rollback).toHaveBeenCalled()
  })

  it('descrição viva repetida: o UNIQUE recusa e sobe 409 TERMINAL_DESCRIPTION_TAKEN ancorado no campo (A-TM2)', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ nextId: 5 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]])
    conn.query.mockRejectedValueOnce(dup('uq_terminal_live_description'))
    await expect(createTerminal({ description: 'Caixa 1', kind: 'P', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_DESCRIPTION_TAKEN', fields: [{ field: 'description' }] })
  })

  it('L INATIVO nasce livre (não é "o L"): veredito da origem SEM consultar outro L; em origem P ainda é recusado', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ nextId: 2 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    expect(await createTerminal({ description: 'Servidor antigo', kind: 'L', active: 'N' }, scope)).toBe(2)
    expect(conn.query).toHaveBeenCalledTimes(5)   // sem a pergunta "já há outro L?"

    const conn2 = fakeConn()
    answers(conn2, [[{ id: 7 }]], [[{ nextId: 1 }]], [[{ sourceKind: 'P' }]])   // sonda em cache: a coluna existe (branch merchandise)
    resetSourceKindProbe(); mockQuery.mockResolvedValueOnce([[{ n: 1 }]])
    conn2.query.mockReset(); answers(conn2, [[{ id: 7 }]], [[{ nextId: 1 }]], [[{ n: 1 }]], [[{ sourceKind: 'P' }]])
    await expect(createTerminal({ description: 'Servidor', kind: 'L', active: 'N' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED' })
  })

  it('deadlock (1213) reexecuta a transação inteira (regra 4)', async () => {
    const conn = fakeConn()
    conn.query.mockRejectedValueOnce(Object.assign(new Error('dl'), { code: 'ER_LOCK_DEADLOCK' }))
    answers(conn, [[{ id: 7 }]], [[{ nextId: 1 }]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [{ affectedRows: 1 }])
    expect(await createTerminal({ description: 'Caixa 1', kind: 'P', active: 'S' }, scope)).toBe(1)
    expect(conn.rollback).toHaveBeenCalledTimes(1)
    expect(conn.commit).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------
// Service — alteração e exclusão
// ---------------------------------------------------------------------

describe('editTerminal', () => {
  it('trava institution → linha FOR UPDATE; descrição muda sem conferir origem; 404 sem vazar', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ kind: 'P', active: 'S' }]], [[]], [{ affectedRows: 1 }])
    await editTerminal(2, { description: 'Caixa 2', kind: 'P', active: 'S' }, scope)
    expect(sql(conn, 0)).toMatch(/tb_institution WHERE id = \? FOR UPDATE/)
    expect(sql(conn, 1)).toMatch(/FROM `setes_acme`\.tb_terminal[\s\S]*FOR UPDATE/)
    expect(sql(conn, 2)).toMatch(/tb_terminal_holder/)   // o pareamento decide as três saídas — lido depois da trava da linha
    expect(sql(conn, 3)).toMatch(/UPDATE `setes_acme`\.tb_terminal SET description = \?, kind = \?, active = \?/)
    expect(conn.commit).toHaveBeenCalled()

    const conn2 = fakeConn()
    answers(conn2, [[{ id: 7 }]], [[]])
    await expect(editTerminal(9, { description: 'x', kind: 'P', active: 'S' }, scope)).rejects.toMatchObject({ statusCode: 404 })
    expect(conn2.rollback).toHaveBeenCalled()
  })

  it('kind não muda em terminal PAREADO (A-TM3) — 409 TERMINAL_PAIRED; sem vínculo muda (com a origem conferida)', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ kind: 'P', active: 'S' }]], [[{ 1: 1 }]])   // holder vivo
    await expect(editTerminal(2, { description: 'x', kind: 'L', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_PAIRED', fields: [{ field: 'kind' }] })

    const conn2 = fakeConn()
    answers(conn2, [[{ id: 7 }]], [[{ kind: 'P', active: 'S' }]], [[]], [[{ n: 0 }]], [[{ hasKey: 1 }]], [[]], [{ affectedRows: 1 }])
    await editTerminal(2, { description: 'Servidor', kind: 'L', active: 'S' }, scope)
    expect(sql(conn2, 5)).toMatch(/kind = \? AND active = 'S' AND deleted = 'N' AND \(\? IS NULL OR id <> \?\)/)   // outro L, exceto eu
    expect(conn2.commit).toHaveBeenCalled()
  })

  it('inativar o servidor local PAREADO é o ato, não o cadastro — 409 TERMINAL_LOCAL_SERVER_ACT_REQUIRED; NÃO pareado é livre (A-TM6)', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ kind: 'L', active: 'S' }]], [[{ 1: 1 }]])   // pareado
    await expect(editTerminal(1, { description: 'Servidor', kind: 'L', active: 'N' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_LOCAL_SERVER_ACT_REQUIRED', fields: [{ field: 'active' }] })
    expect(conn.rollback).toHaveBeenCalled()

    const conn2 = fakeConn()
    answers(conn2, [[{ id: 7 }]], [[{ kind: 'L', active: 'S' }]], [[]], [{ affectedRows: 1 }])   // não pareado: sem veredito (não vira L ativo)
    await editTerminal(1, { description: 'Servidor', kind: 'L', active: 'N' }, scope)
    expect(conn2.query).toHaveBeenCalledTimes(4)
    expect(conn2.commit).toHaveBeenCalled()
  })

  it('reativar um L (inativado pelo ato) passa pela regra da origem: institution já W/P → 409', async () => {
    const conn = fakeConn()
    answers(conn, [[{ id: 7 }]], [[{ kind: 'L', active: 'N' }]], [[]], [[{ n: 0 }]], [[{ hasKey: 0 }]])
    await expect(editTerminal(1, { description: 'Servidor', kind: 'L', active: 'S' }, scope))
      .rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_KIND_NOT_ALLOWED' })
  })

  it('o 0 (web) em PUT/DELETE/GET = 409 TERMINAL_WEB_RESERVED sem tocar o banco (D-TM16)', async () => {
    await expect(editTerminal(0, { description: 'Web', kind: 'P', active: 'S' }, scope)).rejects.toMatchObject({ code: 'TERMINAL_WEB_RESERVED' })
    await expect(removeTerminal(0, scope)).rejects.toMatchObject({ code: 'TERMINAL_WEB_RESERVED' })
    await expect(fetchTerminal(0, scope)).rejects.toMatchObject({ code: 'TERMINAL_WEB_RESERVED' })
    expect(mockGetConnection).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
  })
})

describe('removeTerminal', () => {
  it('soft delete sob a trava da linha; pareado = 409 TERMINAL_PAIRED (base nova = terminal novo); 404 sem vazar', async () => {
    const conn = fakeConn()
    answers(conn, [[{ kind: 'P', active: 'S' }]], [[]], [{ affectedRows: 1 }])
    await removeTerminal(4, scope)
    expect(sql(conn, 2)).toMatch(/SET deleted = 'S'/)
    expect(sql(conn, 2)).not.toMatch(/DELETE FROM/)

    const conn2 = fakeConn()
    answers(conn2, [[{ kind: 'P', active: 'S' }]], [[{ 1: 1 }]])
    await expect(removeTerminal(4, scope)).rejects.toMatchObject({ statusCode: 409, code: 'TERMINAL_PAIRED' })

    const conn3 = fakeConn()
    answers(conn3, [[]])
    await expect(removeTerminal(44, scope)).rejects.toMatchObject({ statusCode: 404 })
  })
})
