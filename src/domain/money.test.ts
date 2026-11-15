import { describe, expect, it } from 'vitest'
import { parseMoneyCents } from './money'

describe('parseMoneyCents', () => {
  it('parses decimal and Brazilian thousands separators exactly', () => {
    expect(parseMoneyCents('1234.50')).toBe(123450)
    expect(parseMoneyCents('1.234,50')).toBe(123450)
    expect(parseMoneyCents('0.29')).toBe(29)
  })

  it('rejects malformed, over-precise, and unsafe inputs', () => {
    expect(parseMoneyCents('1.005')).toBeNull()
    expect(parseMoneyCents('1,2,3')).toBeNull()
    expect(parseMoneyCents('texto')).toBeNull()
    expect(parseMoneyCents('999999999999999999999999')).toBeNull()
  })

  it('keeps negative document amounts only when explicitly allowed', () => {
    expect(parseMoneyCents('-18.75')).toBeNull()
    expect(parseMoneyCents('-18.75', { allowNegative: true })).toBe(-1875)
  })
})
