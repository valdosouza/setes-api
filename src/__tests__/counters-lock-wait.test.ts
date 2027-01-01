/// <reference types="jest" />
// Q-A23 (re-prova adversarial final do cancelamento, Valdo 2026-09-10 "sim"): o lock
// da institution espera no máximo N s (FOR UPDATE WAIT n, MariaDB ≥ 10.3) — 1 detentor
// lento não prende mais o pool inteiro por innodb_lock_wait_timeout (50 s).
import pool from '../shared/db/connection'
import {
  lockInstitutionCounters, detectLockWaitSupport, setLockWaitSupported, isLockWaitSupported,
  INSTITUTION_LOCK_WAIT_SECONDS,
} from '../shared/db/counters'
import { isInstitutionLockTimeout } from '../shared/db/contention'

jest.mock('../shared/db/connection', () => ({
  __esModule: true,
  default: { query: jest.fn(), getConnection: jest.fn(), on: jest.fn() },
}))
jest.mock('../shared/logger/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }))
const mockQuery = (pool as any).query as jest.Mock

beforeEach(() => { jest.clearAllMocks(); setLockWaitSupported(false) })

describe('lockInstitutionCounters — WAIT n', () => {
  it('com suporte: SELECT … FOR UPDATE WAIT <n> na linha da institution', async () => {
    setLockWaitSupported(true)
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await lockInstitutionCounters(conn as any, 1)
    expect(conn.query).toHaveBeenCalledWith(
      `SELECT id FROM setes_central.tb_institution WHERE id = ? FOR UPDATE WAIT ${INSTITUTION_LOCK_WAIT_SECONDS}`, [1])
  })
  it('sem suporte: FOR UPDATE puro (timeout global do servidor)', async () => {
    const conn = { query: jest.fn().mockResolvedValue([{}]) }
    await lockInstitutionCounters(conn as any, 1)
    expect(conn.query).toHaveBeenCalledWith('SELECT id FROM setes_central.tb_institution WHERE id = ? FOR UPDATE', [1])
  })
  // COB.E5.P2: quem percorre uma lista precisa saber que a espera estourada foi a DESTA trava
  it('a espera que estoura sai MARCADA, e é o MESMO erro do driver (o `code` não muda)', async () => {
    for (const waitSupported of [true, false]) {               // com WAIT 10 (produção) e no timeout global do servidor
      setLockWaitSupported(waitSupported)
      const err = Object.assign(new Error('Lock wait timeout exceeded'), { code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 })
      const conn = { query: jest.fn().mockRejectedValue(err) }
      await expect(lockInstitutionCounters(conn as any, 1)).rejects.toBe(err)
      expect(isInstitutionLockTimeout(err)).toBe(true)
      expect(err).toMatchObject({ code: 'ER_LOCK_WAIT_TIMEOUT', errno: 1205 })
    }
  })
  it('deadlock e falha técnica na mesma trava passam SEM marca', async () => {
    for (const code of ['ER_LOCK_DEADLOCK', 'ECONNRESET']) {
      const err = Object.assign(new Error(code), { code })
      const conn = { query: jest.fn().mockRejectedValue(err) }
      await expect(lockInstitutionCounters(conn as any, 1)).rejects.toBe(err)
      expect(isInstitutionLockTimeout(err)).toBe(false)
    }
  })
  it('detecta MariaDB ≥ 10.3 (10.4.20 sim; 10.2 não; MySQL 8 não)', async () => {
    mockQuery.mockResolvedValueOnce([[{ v: '10.4.20-MariaDB' }]])
    expect(await detectLockWaitSupport()).toBe(true)
    expect(isLockWaitSupported()).toBe(true)
    mockQuery.mockResolvedValueOnce([[{ v: '10.2.9-MariaDB' }]])
    expect(await detectLockWaitSupport()).toBe(false)
    mockQuery.mockResolvedValueOnce([[{ v: '8.0.36' }]])
    expect(await detectLockWaitSupport()).toBe(false)
    expect(isLockWaitSupported()).toBe(false)
  })
})
