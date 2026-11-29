/// <reference types="jest" />
// Peça @shared/product-kind (setes-api:PROD.E11.P1; ERP-DESKTOP-SINCRONIZADOR#8, D-PR79, D-PR80, A-PR11): o domínio do tipo do produto e
// o subconjunto FECHADO da mercadoria (P, M, C), com o predicado SQL gerado da mesma lista.
import {
  PRODUCT_KINDS, MERCHANDISE_PRODUCT_KINDS, isProductKind, isMerchandiseKind, merchandiseKindSql,
} from '../shared/product-kind'

describe('@shared/product-kind — domínio', () => {
  it('o produto tem quatro tipos: P, M, C e S', () => {
    expect([...PRODUCT_KINDS]).toEqual(['P', 'M', 'C', 'S'])
  })

  it('mercadoria é o produto sem o S (P, M e C)', () => {
    expect([...MERCHANDISE_PRODUCT_KINDS]).toEqual(PRODUCT_KINDS.filter(k => k !== 'S'))
    expect([...MERCHANDISE_PRODUCT_KINDS]).toEqual(['P', 'M', 'C'])
  })

  it('as listas são congeladas', () => {
    expect(Object.isFrozen(PRODUCT_KINDS)).toBe(true)
    expect(Object.isFrozen(MERCHANDISE_PRODUCT_KINDS)).toBe(true)
  })

  it('isProductKind aceita só as quatro letras maiúsculas', () => {
    for (const k of ['P', 'M', 'C', 'S']) expect(isProductKind(k)).toBe(true)
    for (const k of ['c', 'A', 'X', '', 'PM', null, undefined, 1]) expect(isProductKind(k)).toBe(false)
  })

  it('isMerchandiseKind aceita P, M e C e recusa o S', () => {
    for (const k of ['P', 'M', 'C']) expect(isMerchandiseKind(k)).toBe(true)
    for (const k of ['S', 'c', 'A', '', null]) expect(isMerchandiseKind(k)).toBe(false)
  })
})

describe('@shared/product-kind — predicado SQL', () => {
  it('sem apelido', () => {
    expect(merchandiseKindSql()).toBe("kind IN ('P', 'M', 'C')")
  })

  it('com apelido', () => {
    expect(merchandiseKindSql('p')).toBe("p.kind IN ('P', 'M', 'C')")
  })

  it('apelido que não é identificador é recusado', () => {
    expect(() => merchandiseKindSql("p; DROP TABLE x")).toThrow('apelido inválido')
    expect(() => merchandiseKindSql('1p')).toThrow('apelido inválido')
  })
})
