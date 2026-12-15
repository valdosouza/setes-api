/// <reference types="jest" />
// D-AU29 (setes-api:AUTH.E7.P2 — antes D-PV25/D-PV65): o par (interface × CONFIGURAR) é DERIVADO ("config ou campo vivo ⇒ CONFIGURAR",
// `vw_interface_privilege` da auth-api) — salvar ou excluir config NÃO escreve no registro (dono: auth-api, D-AU27). A regra "a última
// config leva o par" vira consequência: a exclusão diz se a interface ficou sem config nem campo vivo.
jest.mock('../shared/db/connection', () => ({ __esModule: true, default: { query: jest.fn(), getConnection: jest.fn() } }))

import fs from 'fs'
import path from 'path'
import pool from '../shared/db/connection'
import { upsertInterfaceConfig, softDeleteInterfaceConfig } from '../modules/interfaces/interfaces.repository'
import { requiredPairsOf } from '../shared/auth/privilege-catalog'

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const q = pool.query as jest.Mock

const INPUT = { description: 'Itens por página', kind: 'Options', options: '10=10;25=25', defaultContent: '25', scope: 'U' } as any

beforeEach(() => { q.mockReset(); (pool.getConnection as jest.Mock).mockReset() })

describe('upsertInterfaceConfig — só a config; nada no registro (D-AU29)', () => {
  it('UM comando, na tb_interface_has_config; nenhum em tb_interface_has_privilege nem tb_privilege', async () => {
    q.mockResolvedValue([{ affectedRows: 1 }, []])
    await upsertInterfaceConfig(7, 'page_size', INPUT)
    expect(q).toHaveBeenCalledTimes(1)
    expect(norm(q.mock.calls[0][0])).toMatch(/^INSERT INTO setes_central\.tb_interface_has_config/)
    expect(q.mock.calls[0][1]).toEqual([7, 'page_size', INPUT.description, INPUT.kind, INPUT.options, INPUT.defaultContent, INPUT.scope])
    expect(pool.getConnection).not.toHaveBeenCalled()
  })
})

describe('softDeleteInterfaceConfig — exclui a config e diz se o CONFIGURAR derivado deixou de existir (D-AU29)', () => {
  it('última config sem campo vivo → derivedConfigureGone true; nenhum comando no registro', async () => {
    q.mockResolvedValueOnce([{ affectedRows: 1 }, []]).mockResolvedValueOnce([[{ has: 0 }], []])
    expect(await softDeleteInterfaceConfig(7, 'page_size')).toEqual({ derivedConfigureGone: true })
    expect(norm(q.mock.calls[0][0])).toMatch(/^UPDATE setes_central\.tb_interface_has_config SET deleted = 'S'/)
    expect(q.mock.calls.some(c => /tb_interface_has_privilege/.test(c[0]))).toBe(false)
  })

  it('sobra config ou campo → derivedConfigureGone false', async () => {
    q.mockResolvedValueOnce([{ affectedRows: 1 }, []]).mockResolvedValueOnce([[{ has: 1 }], []])
    expect(await softDeleteInterfaceConfig(7, 'a')).toEqual({ derivedConfigureGone: false })
  })
})

describe('o script de campos não grava o par (D-AU29)', () => {
  it('scripts/gerar-interface-fields.ts não cita tb_interface_has_privilege', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../scripts/gerar-interface-fields.ts'), 'utf8')
    expect(src).not.toMatch(/tb_interface_has_privilege/)
    expect(src).not.toMatch(/PRIVILEGE_CONFIGURAR/)
  })
})

describe('a exclusão mantém o CONFIGURAR exigido pelo código (requiredPairsOf)', () => {
  it('a decisão de manter usa a peça do catálogo: a regra (Configurações Gerais) segura o par; o da engrenagem é derivado e sai com a config', () => {
    const configure = (k: string) => requiredPairsOf(k, { screen: false, configurable: false }).some(r => r.privilege === 'CONFIGURAR')
    // countries: a engrenagem da fábrica pergunta o CONFIGURAR, mas o par é DERIVADO na declaração (D-AU39 — a engrenagem só aparece com
    // config): sem a última config, sai (retiredConfigure true); billing não tem consumidor
    expect([configure('general-configs'), configure('countries'), configure('billing')]).toEqual([true, false, false])
  })
})
